//! Is the user on a call right now?
//!
//! Decides one thing: whether a question run may be offered full screen
//! (`board.hold_when_busy`). Asked once per run, when its first question is
//! shown, never polled. The answer stays in this process; which app is in
//! front or listening is not stored, logged or sent to the agent.
//!
//! A call shows up in two ways, and neither needs a permission:
//!
//! 1. A calling app or a browser has the microphone open. macOS 14.2+ says
//!    which process does. A browser doesn't say which page it is, so a voice
//!    message recorded in a tab counts too, and a call joined without a
//!    microphone doesn't.
//! 2. An app made for calls is the frontmost one, even with no call yet.
//!
//! Dictation and recording apps are deliberately not counted: some keep the
//! microphone open all day. Before macOS 14.2 only "someone has the
//! microphone" is known, and that is taken as a call.
//!
//! Being wrong is cheap either way: the questions still come, in the small
//! panel, and its header button still opens the full screen.

/// Apps made for calls: having one in front is enough. Bundle ids, matched
/// with their helpers (see [`belongs_to`]).
const CALL_APPS: &[&str] = &[
    "us.zoom.xos",
    "com.microsoft.teams",
    "com.microsoft.teams2",
    "com.apple.FaceTime",
    "com.cisco.webexmeetingsapp",
    "com.webex.meetingmanager",
    "Cisco-Systems.Spark",
    "com.logmein.GoToMeeting",
    "com.skype.skype",
];

/// Apps that also do calls: only counted while they have the microphone.
const APPS_WITH_CALLS: &[&str] = &[
    // The processes that hold the microphone for FaceTime and Safari.
    "com.apple.avconferenced",
    "com.apple.WebKit",
    // Chat
    "com.tinyspeck.slackmacgap",
    "com.hnc.Discord",
    "net.whatsapp.WhatsApp",
    "ru.keepcoder.Telegram",
    "org.telegram.desktop",
    "org.whispersystems.signal-desktop",
    // Browsers
    "com.apple.Safari",
    "com.google.Chrome",
    "org.chromium.Chromium",
    "org.mozilla.firefox",
    "org.mozilla.plugincontainer",
    "com.microsoft.edgemac",
    "com.brave.Browser",
    "com.vivaldi.Vivaldi",
    "com.operasoftware.Opera",
    "company.thebrowser.Browser",
    "company.thebrowser.dia",
];

/// `bundle` is `app` itself or one of its helpers, such as
/// `com.google.Chrome.helper`. Case differs between macOS APIs.
fn belongs_to(bundle: &str, app: &str) -> bool {
    let (bundle, app) = (bundle.to_ascii_lowercase(), app.to_ascii_lowercase());
    bundle.strip_prefix(&app).is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
}

fn any_of(bundle: &str, apps: &[&str]) -> bool {
    apps.iter().any(|app| belongs_to(bundle, app))
}

/// Who has the microphone open.
#[derive(Debug, Clone, PartialEq)]
enum Microphone {
    /// Bundle ids of the processes recording now.
    Used(Vec<String>),
    /// macOS can't say who (before 14.2), only whether it is open.
    Unnamed(bool),
}

fn is_call(front: Option<&str>, microphone: &Microphone) -> bool {
    front.is_some_and(|b| any_of(b, CALL_APPS))
        || match microphone {
            Microphone::Used(by) => by.iter().any(|b| any_of(b, CALL_APPS) || any_of(b, APPS_WITH_CALLS)),
            Microphone::Unnamed(open) => *open,
        }
}

/// Is a call running, or an app made for calls in front?
#[cfg(target_os = "macos")]
pub fn on_call() -> bool {
    is_call(mac::frontmost_app().as_deref(), &mac::microphone())
}

/// Non-macOS: no detection, never hold anything back on that account.
#[cfg(not(target_os = "macos"))]
pub fn on_call() -> bool {
    is_call(None, &Microphone::Unnamed(false))
}

#[cfg(target_os = "macos")]
mod mac {
    use super::Microphone;
    use core_foundation::base::TCFType;
    use core_foundation::string::{CFString, CFStringRef};
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr::null;

    /// CoreAudio's `AudioObjectPropertyAddress`.
    #[repr(C)]
    struct Address {
        selector: u32,
        scope: u32,
        element: u32,
    }

    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioObjectGetPropertyDataSize(
            object: u32,
            address: *const Address,
            qualifier_size: u32,
            qualifier: *const c_void,
            size: *mut u32,
        ) -> i32;
        fn AudioObjectGetPropertyData(
            object: u32,
            address: *const Address,
            qualifier_size: u32,
            qualifier: *const c_void,
            size: *mut u32,
            data: *mut c_void,
        ) -> i32;
    }

    // Names and values from CoreAudio/AudioHardware.h.
    const SYSTEM_OBJECT: u32 = 1;
    const PROCESS_OBJECT_LIST: u32 = u32::from_be_bytes(*b"prs#");
    const PROCESS_BUNDLE_ID: u32 = u32::from_be_bytes(*b"pbid");
    const PROCESS_IS_RUNNING_INPUT: u32 = u32::from_be_bytes(*b"piri");
    const DEFAULT_INPUT_DEVICE: u32 = u32::from_be_bytes(*b"dIn ");
    const DEVICE_IS_RUNNING_SOMEWHERE: u32 = u32::from_be_bytes(*b"gone");

    fn address(selector: u32) -> Address {
        Address { selector, scope: u32::from_be_bytes(*b"glob"), element: 0 }
    }

    fn read_u32(object: u32, selector: u32) -> Option<u32> {
        let mut value = 0u32;
        let mut size = size_of::<u32>() as u32;
        // SAFETY: `value` has room for the `size` bytes CoreAudio may write.
        let status = unsafe {
            AudioObjectGetPropertyData(object, &address(selector), 0, null(), &mut size, (&raw mut value).cast())
        };
        (status == 0).then_some(value)
    }

    fn bundle_id(process: u32) -> Option<String> {
        let mut value: CFStringRef = null();
        let mut size = size_of::<CFStringRef>() as u32;
        // SAFETY: the property is one CFStringRef, which the caller releases;
        // `wrap_under_create_rule` does that.
        unsafe {
            let status = AudioObjectGetPropertyData(
                process,
                &address(PROCESS_BUNDLE_ID),
                0,
                null(),
                &mut size,
                (&raw mut value).cast(),
            );
            (status == 0 && !value.is_null()).then(|| CFString::wrap_under_create_rule(value).to_string())
        }
    }

    /// Every process known to CoreAudio; None before macOS 14.2.
    fn processes() -> Option<Vec<u32>> {
        let address = address(PROCESS_OBJECT_LIST);
        let mut size = 0u32;
        // SAFETY: the list is read into a buffer of the size just asked for,
        // and cut to what was written.
        unsafe {
            if AudioObjectGetPropertyDataSize(SYSTEM_OBJECT, &address, 0, null(), &mut size) != 0 {
                return None;
            }
            let mut ids = vec![0u32; size as usize / size_of::<u32>()];
            let status =
                AudioObjectGetPropertyData(SYSTEM_OBJECT, &address, 0, null(), &mut size, ids.as_mut_ptr().cast());
            if status != 0 {
                return None;
            }
            ids.truncate(size as usize / size_of::<u32>());
            Some(ids)
        }
    }

    pub fn microphone() -> Microphone {
        match processes() {
            Some(ids) => Microphone::Used(
                ids.into_iter()
                    .filter(|&p| read_u32(p, PROCESS_IS_RUNNING_INPUT).is_some_and(|on| on != 0))
                    .filter_map(bundle_id)
                    .collect(),
            ),
            None => Microphone::Unnamed(
                read_u32(SYSTEM_OBJECT, DEFAULT_INPUT_DEVICE)
                    .and_then(|device| read_u32(device, DEVICE_IS_RUNNING_SOMEWHERE))
                    .is_some_and(|on| on != 0),
            ),
        }
    }

    pub fn frontmost_app() -> Option<String> {
        use objc2_app_kit::NSWorkspace;
        objc2::rc::autoreleasepool(|_| {
            let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
            Some(app.bundleIdentifier()?.to_string())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn used(by: &[&str]) -> Microphone {
        Microphone::Used(by.iter().map(|s| s.to_string()).collect())
    }

    #[test]
    fn a_calling_app_or_browser_on_the_microphone_is_a_call() {
        for app in [
            "us.zoom.xos",
            "com.google.Chrome.helper",
            "com.apple.WebKit.GPU",
            "com.apple.avconferenced",
            "com.microsoft.teams2.modulehost",
            "com.tinyspeck.slackmacgap.helper",
        ] {
            assert!(is_call(None, &used(&[app])), "{app}");
        }
    }

    #[test]
    fn dictation_and_other_recorders_are_not_a_call() {
        let dictating = used(&["com.electron.wispr-flow", "app.cenno", "com.apple.QuickTimePlayerX"]);
        assert!(!is_call(Some("com.google.Chrome"), &dictating));
        assert!(!is_call(None, &used(&[])));
        // Only whole parts of a bundle id count.
        assert!(!is_call(None, &used(&["com.google.ChromeRemoteDesktop"])));
    }

    #[test]
    fn an_app_made_for_calls_in_front_is_enough() {
        assert!(is_call(Some("us.zoom.xos"), &used(&[])));
        assert!(is_call(Some("com.apple.facetime"), &used(&[])));
        assert!(!is_call(Some("com.google.Chrome"), &used(&[])));
        assert!(!is_call(Some("com.tinyspeck.slackmacgap"), &used(&[])));
    }

    #[test]
    fn without_names_an_open_microphone_counts() {
        assert!(is_call(None, &Microphone::Unnamed(true)));
        assert!(!is_call(None, &Microphone::Unnamed(false)));
    }
}
