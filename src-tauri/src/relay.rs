//! Mac side of the iCloud companion relay.
//!
//! Publishes a prompt to the user's private `iCloud.app.cenno` CloudKit
//! database so the iPhone/iPad/Watch companion can show it, and brings an
//! answer given there back into the [`PromptRegistry`](crate::registry), which
//! unparks the waiting agent call.
//!
//! One prompt's CloudKit work is a single ordered Swift task (see
//! `CennoRelay.swift`): save → poll for an answer → blank the record → delete
//! it. Everything here is non-blocking, and CloudKit errors are non-fatal.

use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::sync::OnceLock;

use serde::Deserialize;

use crate::protocol::{AskRequest, Via};
use crate::routing::Routed;

type AnswerCallback = extern "C" fn(*const c_char, *const c_char);

#[cfg(target_os = "macos")]
extern "C" {
    fn cenno_relay_available() -> bool;
    fn cenno_relay_set_answer_callback(callback: AnswerCallback);
    fn cenno_relay_publish(
        record_name: *const c_char,
        payload_json: *const c_char,
        targets: *const c_char,
        grace_secs: i64,
        timeout_secs: i64,
    );
    fn cenno_relay_finish(record_name: *const c_char, state: *const c_char);
    fn cenno_relay_sweep_expired();
}

/// Receives `(prompt_id, answer, via)` for each answer given on a companion.
type AnswerHandler = Box<dyn Fn(&str, String, Via) + Send + Sync>;
static HANDLER: OnceLock<AnswerHandler> = OnceLock::new();

/// Whether this build is signed for the cenno iCloud container. Local and
/// ad-hoc builds are not, and every relay call is then a no-op.
pub fn available() -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { cenno_relay_available() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Install the handler for companion answers. Call once, at startup.
pub fn on_answer(handler: impl Fn(&str, String, Via) + Send + Sync + 'static) {
    if HANDLER.set(Box::new(handler)).is_err() {
        eprintln!("cenno relay: answer handler already installed");
        return;
    }
    #[cfg(target_os = "macos")]
    unsafe {
        cenno_relay_set_answer_callback(answer_callback);
    }
}

/// Publish a newly registered prompt. No-op when `routed` has no targets.
pub fn publish(prompt_id: &str, req: &AskRequest, routed: &Routed, timeout_secs: u64) {
    if routed.targets.is_empty() {
        return;
    }
    let (Ok(name), Ok(payload), Ok(targets)) = (
        CString::new(record_name(prompt_id)),
        CString::new(companion_payload(req)),
        CString::new(routed.targets.as_str()),
    ) else {
        return;
    };
    let grace = i64::try_from(routed.grace_s).unwrap_or(i64::MAX);
    let timeout = i64::try_from(timeout_secs).unwrap_or(i64::MAX);
    #[cfg(target_os = "macos")]
    unsafe {
        cenno_relay_publish(name.as_ptr(), payload.as_ptr(), targets.as_ptr(), grace, timeout);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (name, payload, targets, grace, timeout);
}

/// The prompt settled (on any device, or by timing out): withdraw it from the
/// companions and delete its record. The answer itself is never uploaded.
pub fn finish(prompt_id: &str, answered: bool) {
    let Ok(name) = CString::new(record_name(prompt_id)) else { return };
    let state = if answered { c"answered" } else { c"timed_out" };
    #[cfg(target_os = "macos")]
    unsafe {
        cenno_relay_finish(name.as_ptr(), state.as_ptr());
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (name, state);
}

/// Delete records whose prompt has expired: leftovers from a crash or a quit
/// before cleanup finished.
pub fn sweep_expired() {
    #[cfg(target_os = "macos")]
    unsafe {
        cenno_relay_sweep_expired();
    }
}

/// Registry ids (`p_0`, `p_1`, …) restart at every launch, so on their own they
/// would collide with an earlier launch's record, or another Mac's. A
/// per-launch prefix keeps record names unique, and lets [`prompt_id_of`]
/// refuse answers to prompts this process did not ask.
fn session_prefix() -> &'static str {
    static PREFIX: OnceLock<String> = OnceLock::new();
    PREFIX.get_or_init(|| {
        use std::hash::{BuildHasher, Hasher};
        // RandomState is seeded from OS randomness; this needs uniqueness only.
        let random = std::collections::hash_map::RandomState::new().build_hasher().finish();
        let millis = chrono::Utc::now().timestamp_millis();
        format!("m{millis:x}-{random:016x}-")
    })
}

fn record_name(prompt_id: &str) -> String {
    format!("{}{prompt_id}", session_prefix())
}

fn prompt_id_of(record_name: &str) -> Option<&str> {
    record_name.strip_prefix(session_prefix())
}

/// The fields the companion's `PromptPayload` decodes, and nothing else: no
/// agent name, source session, spoken summary, or local file paths.
const COMPANION_FIELDS: [&str; 9] = [
    "title", "body_md", "input", "choices", "flow", "timeout_s", "urgency", "progress", "a2ui",
];

fn companion_payload(req: &AskRequest) -> String {
    let mut value = serde_json::to_value(req).unwrap_or_default();
    if let Some(map) = value.as_object_mut() {
        map.retain(|key, _| COMPANION_FIELDS.contains(&key.as_str()));
    }
    value.to_string()
}

/// The answer JSON a companion writes (`PromptAnswer` in PromptRecord.swift).
#[derive(Deserialize)]
struct CompanionAnswer {
    answer: String,
    #[serde(default)]
    via: String,
}

fn parse_answer(json: &str) -> Option<(String, Via)> {
    let parsed: CompanionAnswer = serde_json::from_str(json).ok()?;
    Some((parsed.answer, Via::from_panel(&parsed.via)))
}

extern "C" fn answer_callback(record_name: *const c_char, answer_json: *const c_char) {
    if record_name.is_null() || answer_json.is_null() {
        return;
    }
    let name = unsafe { CStr::from_ptr(record_name) }.to_string_lossy();
    let json = unsafe { CStr::from_ptr(answer_json) }.to_string_lossy();
    let Some(prompt_id) = prompt_id_of(&name) else { return };
    let Some((answer, via)) = parse_answer(&json) else {
        eprintln!("cenno relay: unreadable companion answer for {prompt_id}");
        return;
    };
    if let Some(handler) = HANDLER.get() {
        handler(prompt_id, answer, via);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_names_round_trip_and_reject_other_sessions() {
        let name = record_name("p_7");
        assert_ne!(name, "p_7");
        assert_eq!(prompt_id_of(&name), Some("p_7"));
        assert_eq!(prompt_id_of("p_7"), None);
        assert_eq!(prompt_id_of("m1-0000000000000000-p_7"), None);
    }

    #[test]
    fn companion_payload_carries_only_what_the_companion_renders() {
        let mut req: AskRequest = serde_json::from_value(serde_json::json!({
            "title": "How focused?", "body_md": "Be honest", "input": {"kind": "choice"},
            "choices": ["Calm", "Tense"], "say": "spoken", "device_hint": "phone",
            "source_session": {"provider": "codex", "id": "0198d3a4-7c1e-7abc-8def-0123456789ab"},
        }))
        .unwrap();
        req.agent = Some("claude-code".into());
        req.audio_uri = Some("data:audio/mpeg;base64,AAAA".into());
        req.audio_path = Some("/Users/me/clip.mp3".into());

        let sent: serde_json::Value = serde_json::from_str(&companion_payload(&req)).unwrap();
        let sent = sent.as_object().unwrap();
        assert_eq!(sent["title"], "How focused?");
        assert_eq!(sent["choices"], serde_json::json!(["Calm", "Tense"]));
        for key in sent.keys() {
            assert!(COMPANION_FIELDS.contains(&key.as_str()), "{key} must not be sent");
        }
    }

    #[test]
    fn companion_answers_parse_like_panel_answers() {
        let (answer, via) =
            parse_answer(r#"{"answer":"Calm","via":"choice","elapsed_s":3.5,"device":"iphone"}"#)
                .unwrap();
        assert_eq!(answer, "Calm");
        assert!(matches!(via, Via::Choice));
        // The Watch reports `scale`, which the panel's vocabulary files as text.
        assert!(matches!(parse_answer(r#"{"answer":"4","via":"scale"}"#), Some((_, Via::Text))));
        assert!(parse_answer("not json").is_none());
        assert!(parse_answer(r#"{"via":"text"}"#).is_none());
    }
}
