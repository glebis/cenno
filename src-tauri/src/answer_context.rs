//! Answer context: a few low-sensitivity readings saved beside each answer.
//!
//! Off by default; the tray's "Save context with answers" turns it on. The
//! readings stay in `cenno.db` — they are never part of a tool result, so the
//! asking agent does not see them. None of them asks for a macOS permission.
//!
//! "Minutes since a break" is the one reading that needs history, so while the
//! feature is on a thread looks at the time since the last input every
//! [`POLL_INTERVAL`]. Only the start of the current stretch of work is kept, in
//! memory. While the feature is off the thread is parked.

use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, TimeDelta, Utc};
use parking_lot::{Condvar, Mutex};
use serde::{Deserialize, Serialize};

use crate::capture_guard::is_denied_bundle;
use crate::config::CaptureConfig;

/// This long without input counts as a break.
const BREAK_S: i64 = 5 * 60;
const POLL_INTERVAL: Duration = Duration::from_secs(30);

/// What is saved with an answer. Every field is optional: a reading that could
/// not be taken is left out rather than guessed.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AnswerContext {
    /// Absent until cenno has seen a break since the feature was turned on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minutes_since_break: Option<i64>,
    /// Bundle id of the app in front. Absent for denied apps and cenno itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub front_app: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on_battery: Option<bool>,
}

impl AnswerContext {
    fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// Where readings come from. Injectable so tests never touch the real system.
pub trait SignalReader: Send + Sync {
    /// Seconds since the last keyboard, mouse or trackpad input.
    fn idle_seconds(&self) -> Option<f64>;
    fn front_app(&self) -> Option<String>;
    fn on_battery(&self) -> Option<bool>;
}

/// Finds breaks in a series of idle readings.
#[derive(Debug, Default)]
struct BreakTracker {
    last_input: Option<DateTime<Utc>>,
    /// When the current stretch of work began. None until a break was seen.
    working_since: Option<DateTime<Utc>>,
}

impl BreakTracker {
    /// Comparing the times of consecutive inputs, instead of testing for a
    /// high idle reading, also catches a Mac that slept: no reading is taken
    /// during sleep, and the key press that wakes it resets the idle time.
    fn observe(&mut self, now: DateTime<Utc>, idle_s: f64) {
        let input = now - TimeDelta::milliseconds((idle_s.max(0.0) * 1000.0) as i64);
        if let Some(previous) = self.last_input {
            if input - previous >= TimeDelta::seconds(BREAK_S) {
                self.working_since = Some(input);
            }
        }
        self.last_input = Some(input);
    }

    fn minutes_since_break(&self, now: DateTime<Utc>) -> Option<i64> {
        // max(0): the clock can be set back between readings.
        self.working_since.map(|since| (now - since).num_minutes().max(0))
    }
}

#[derive(Default)]
struct Inner {
    enabled: bool,
    tracker: BreakTracker,
}

struct Shared {
    inner: Mutex<Inner>,
    enabled_changed: Condvar,
    reader: Box<dyn SignalReader>,
    policy: CaptureConfig,
}

/// Shared on/off state and break tracking. Cheap to clone.
#[derive(Clone)]
pub struct AnswerContextState(Arc<Shared>);

impl AnswerContextState {
    /// `policy` supplies the app denylist shared with screen context.
    pub fn new(enabled: bool, reader: impl SignalReader + 'static, policy: CaptureConfig) -> Self {
        Self(Arc::new(Shared {
            inner: Mutex::new(Inner { enabled, ..Default::default() }),
            enabled_changed: Condvar::new(),
            reader: Box::new(reader),
            policy,
        }))
    }

    pub fn is_enabled(&self) -> bool {
        self.0.inner.lock().enabled
    }

    /// Either way the tracker starts over: activity from before the switch was
    /// turned on, or while it was off, must not show up in a later answer.
    pub fn set_enabled(&self, enabled: bool) {
        *self.0.inner.lock() = Inner { enabled, ..Default::default() };
        self.0.enabled_changed.notify_all();
    }

    /// Take the readings for an answer given right now. None when off.
    pub fn sample(&self) -> Option<AnswerContext> {
        self.sample_at(Utc::now())
    }

    fn sample_at(&self, now: DateTime<Utc>) -> Option<AnswerContext> {
        if !self.is_enabled() {
            return None;
        }
        self.observe_at(now);
        let front_app = self.0.reader.front_app().filter(|bundle| {
            bundle != crate::mcp::APP_IDENTIFIER && !is_denied_bundle(bundle, &self.0.policy)
        });
        let on_battery = self.0.reader.on_battery();

        let inner = self.0.inner.lock();
        // Turned off while the readings were being taken.
        if !inner.enabled {
            return None;
        }
        let context = AnswerContext {
            minutes_since_break: inner.tracker.minutes_since_break(now),
            front_app,
            on_battery,
        };
        (!context.is_empty()).then_some(context)
    }

    fn observe_at(&self, now: DateTime<Utc>) {
        let Some(idle_s) = self.0.reader.idle_seconds() else { return };
        let mut inner = self.0.inner.lock();
        if inner.enabled {
            inner.tracker.observe(now, idle_s);
        }
    }

    /// Start the thread that watches for breaks. Call once, at app setup.
    pub fn start_break_watcher(&self) -> std::io::Result<()> {
        let state = self.clone();
        std::thread::Builder::new()
            .name("answer-context".into())
            .spawn(move || loop {
                {
                    let mut inner = state.0.inner.lock();
                    while !inner.enabled {
                        state.0.enabled_changed.wait(&mut inner);
                    }
                }
                state.observe_at(Utc::now());
                std::thread::sleep(POLL_INTERVAL);
            })
            .map(|_| ())
    }
}

/// Readings from macOS. On other platforms every reading is absent.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemSignals;

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::CStr;
    use std::os::raw::c_char;

    use tauri_nspanel::objc::{
        class, msg_send, rc::autoreleasepool, runtime::Object, sel, sel_impl,
    };

    /// `kCGEventSourceStateHIDSystemState`: hardware input only, so events
    /// synthesized by other apps do not count as the user being active.
    const HID_SYSTEM_STATE: i32 = 1;
    /// `kCGAnyInputEventType`
    const ANY_INPUT_EVENT: u32 = !0;
    /// `kIOPSTimeRemainingUnlimited`: running on external power.
    const TIME_REMAINING_UNLIMITED: f64 = -2.0;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
    }

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPSGetTimeRemainingEstimate() -> f64;
    }

    pub fn idle_seconds() -> f64 {
        unsafe { CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, ANY_INPUT_EVENT) }
    }

    pub fn on_battery() -> bool {
        unsafe { IOPSGetTimeRemainingEstimate() != TIME_REMAINING_UNLIMITED }
    }

    pub fn front_app() -> Option<String> {
        // Called from worker threads, which have no autorelease pool.
        autoreleasepool(|| unsafe {
            let workspace: *mut Object = msg_send![class!(NSWorkspace), sharedWorkspace];
            // Messages to nil return nil, so one check at the end is enough.
            let app: *mut Object = msg_send![workspace, frontmostApplication];
            let bundle_id: *mut Object = msg_send![app, bundleIdentifier];
            let utf8: *const c_char = msg_send![bundle_id, UTF8String];
            if utf8.is_null() {
                return None;
            }
            Some(CStr::from_ptr(utf8).to_string_lossy().into_owned())
        })
    }
}

#[cfg(target_os = "macos")]
impl SignalReader for SystemSignals {
    fn idle_seconds(&self) -> Option<f64> {
        Some(macos::idle_seconds())
    }
    fn front_app(&self) -> Option<String> {
        macos::front_app()
    }
    fn on_battery(&self) -> Option<bool> {
        Some(macos::on_battery())
    }
}

#[cfg(not(target_os = "macos"))]
impl SignalReader for SystemSignals {
    fn idle_seconds(&self) -> Option<f64> {
        None
    }
    fn front_app(&self) -> Option<String> {
        None
    }
    fn on_battery(&self) -> Option<bool> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake {
        idle_s: Arc<Mutex<f64>>,
        front_app: &'static str,
    }

    impl SignalReader for Fake {
        fn idle_seconds(&self) -> Option<f64> {
            Some(*self.idle_s.lock())
        }
        fn front_app(&self) -> Option<String> {
            Some(self.front_app.into())
        }
        fn on_battery(&self) -> Option<bool> {
            Some(true)
        }
    }

    fn state(enabled: bool, front_app: &'static str) -> (AnswerContextState, Arc<Mutex<f64>>) {
        let idle_s = Arc::new(Mutex::new(0.0));
        let reader = Fake { idle_s: idle_s.clone(), front_app };
        let policy = CaptureConfig {
            denylist_bundles: vec!["com.example.Diary".into()],
            ..Default::default()
        };
        (AnswerContextState::new(enabled, reader, policy), idle_s)
    }

    fn at(minute: i64) -> DateTime<Utc> {
        DateTime::from_timestamp(1_800_000_000, 0).unwrap() + TimeDelta::minutes(minute)
    }

    #[test]
    fn no_break_seen_yet_is_unknown_not_zero() {
        let mut t = BreakTracker::default();
        t.observe(at(0), 0.0);
        t.observe(at(4), 0.0);
        assert_eq!(t.minutes_since_break(at(4)), None);
    }

    #[test]
    fn work_is_counted_from_the_first_input_after_a_break() {
        let mut t = BreakTracker::default();
        t.observe(at(0), 0.0);
        t.observe(at(3), 180.0); // away, last input still at minute 0
        t.observe(at(6), 360.0);
        assert_eq!(t.minutes_since_break(at(6)), None, "still away");
        t.observe(at(7), 60.0); // came back at minute 6
        assert_eq!(t.minutes_since_break(at(7)), Some(1));
        t.observe(at(10), 0.0); // a short pause does not reset it
        assert_eq!(t.minutes_since_break(at(16)), Some(10));
    }

    #[test]
    fn sleep_counts_as_a_break() {
        let mut t = BreakTracker::default();
        t.observe(at(0), 0.0);
        // Nothing observed for an hour; the wake-up key press reset idle.
        t.observe(at(60), 0.0);
        assert_eq!(t.minutes_since_break(at(62)), Some(2));
    }

    #[test]
    fn clock_set_back_never_goes_negative() {
        let mut t = BreakTracker::default();
        t.observe(at(0), 0.0);
        t.observe(at(60), 0.0);
        assert_eq!(t.minutes_since_break(at(30)), Some(0));
    }

    #[test]
    fn off_saves_nothing() {
        let (s, _) = state(false, "com.apple.dt.Xcode");
        assert_eq!(s.sample_at(at(0)), None);
    }

    #[test]
    fn on_returns_the_readings() {
        let (s, idle_s) = state(true, "com.apple.dt.Xcode");
        s.observe_at(at(0));
        s.observe_at(at(10));
        *idle_s.lock() = 5.0;
        assert_eq!(
            s.sample_at(at(12)),
            Some(AnswerContext {
                minutes_since_break: Some(2),
                front_app: Some("com.apple.dt.Xcode".into()),
                on_battery: Some(true),
            })
        );
    }

    #[test]
    fn denied_apps_and_cenno_itself_are_left_out() {
        for bundle in ["com.example.Diary", "com.apple.keychainaccess", "app.cenno"] {
            let (s, _) = state(true, bundle);
            let context = s.sample_at(at(0)).unwrap();
            assert_eq!(context.front_app, None, "{bundle} must not be saved");
            assert_eq!(context.on_battery, Some(true));
        }
    }

    #[test]
    fn switching_off_and_on_forgets_earlier_activity() {
        let (s, _) = state(true, "com.apple.dt.Xcode");
        s.observe_at(at(0));
        s.observe_at(at(10));
        s.set_enabled(false);
        assert_eq!(s.sample_at(at(11)), None);
        s.set_enabled(true);
        assert_eq!(s.sample_at(at(12)).unwrap().minutes_since_break, None);
    }

    #[test]
    fn absent_readings_are_omitted_from_the_json() {
        let context = AnswerContext { on_battery: Some(false), ..Default::default() };
        assert_eq!(serde_json::to_string(&context).unwrap(), r#"{"on_battery":false}"#);
    }

    /// The real macOS calls: they must link, not crash off the main thread, and
    /// return plausible values. No value is asserted that depends on the user.
    #[cfg(target_os = "macos")]
    #[test]
    fn system_signals_can_be_read_from_a_worker_thread() {
        std::thread::spawn(|| {
            assert!(SystemSignals.idle_seconds().unwrap() >= 0.0);
            assert!(SystemSignals.on_battery().is_some());
            if let Some(bundle) = SystemSignals.front_app() {
                assert!(!bundle.is_empty());
            }
        })
        .join()
        .unwrap();
    }
}
