pub mod a2ui_guard;
pub mod audio;
pub mod bridge;
pub mod call;
pub mod capture_guard;
pub mod cli;
pub mod config;
pub mod db;
pub mod generation;
pub mod image;
pub mod interview;
pub mod mcp;
pub mod protocol;
pub mod registry;
pub mod relay;
pub mod routing;
pub mod screen_context;
pub mod secret;
pub mod secret_formats;
pub mod supertonic;
pub mod suppress;
pub mod tray;
pub mod tts;
pub mod updater;
pub mod voice;

use tauri::{Emitter, Manager};

use crate::interview::{Interviews, Route};
use crate::protocol::{AskRequest, InputKind, SecretReceipt, SeqMeta, Via};
use crate::registry::PromptRegistry;
use crate::suppress::SuppressionState;

/// Payload of the `prompt` event emitted to the webview when an agent asks.
/// Also returned by the `pending_prompts` command (same wire shape) so the
/// webview can replay prompts it missed.
#[derive(Clone, serde::Serialize)]
struct PromptEvent {
    id: String,
    request: AskRequest,
    /// Seconds left before the Rust side times this prompt out. Fresh
    /// prompts carry the full timeout_s; prompts replayed via
    /// pending_prompts carry only what remains of their budget. The webview
    /// arms its auto-hide timer from this so a stale prompt never lingers
    /// past the moment the agent already received TimedOut.
    remaining_s: u64,
    /// Set only for prompts of an `ask_sequence` run; tells the
    /// frontend to swap content (not hide) between steps and to hide only
    /// after `last`. Absent for plain `ask_user` prompts —
    /// `skip_serializing_if` keeps the single-ask wire shape byte-identical.
    #[serde(skip_serializing_if = "Option::is_none")]
    seq: Option<SeqMeta>,
}

/// Reopen only an original session associated with a registered prompt.
#[tauri::command]
fn open_source_session(
    app: tauri::AppHandle,
    state: tauri::State<PromptRegistry>,
    id: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = state.request(&id)
        .and_then(|request| request.source_session)
        .ok_or("This prompt has no source session.")?
        .url();
    app.opener().open_url(url, None::<&str>)
        .map_err(|_| "Couldn’t open the original session.".into())
}

/// Cold-start race recovery: the agent's first ask can arrive (and emit the
/// `prompt` event) before the webview has mounted its listener. The webview
/// calls this right after registering `listen("prompt")` to pull anything
/// still answerable. Ordered by queue policy (urgency, then arrival).
#[tauri::command]
fn pending_prompts(
    app: tauri::AppHandle,
    state: tauri::State<PromptRegistry>,
    interviews: tauri::State<Interviews>,
) -> Vec<PromptEvent> {
    panel_queue(&state, &interviews)
        .into_iter()
        .map(|(id, request, remaining_s)| PromptEvent {
            seq: note_busy(&app, interviews.seq(&id)),
            id,
            request,
            remaining_s,
        })
        .collect()
}

/// Pending prompts the small panel may show: none while an interview has the
/// screen, so nothing pops up over it.
fn panel_queue(registry: &PromptRegistry, interviews: &Interviews) -> Vec<(String, AskRequest, u64)> {
    let mut queue = registry.pending();
    queue.retain(|(id, _, _)| interviews.route(id) == Route::Panel);
    queue
}

/// Clamp a webview-reported content height to the allowed panel band.
/// Non-finite input (NaN/∞ — nothing sane measures to that) falls back to
/// the band minimum instead of poisoning the clamp.
fn clamp_panel_height(height: f64, geo: &crate::config::PanelGeometry) -> f64 {
    if !height.is_finite() {
        return geo.min_height;
    }
    height.clamp(geo.min_height, geo.max_height)
}

/// Content-driven panel height: the webview measures the rendered prompt
/// (see src/panelResize.ts) and asks for a window that fits it. Width is fixed
/// by config (`~/.cenno/config.json` panel.width, else 420). Works on the
/// swizzled NSPanel too — setClass doesn't change how tao applies frame sizes,
/// and the nspanel conversion installed autoresizing masks so the webview
/// follows the new frame.
///
/// The window-state plugin persists POSITION only (see the builder below),
/// so this resize never fights a restored size.
#[tauri::command]
fn resize_panel(
    window: tauri::WebviewWindow,
    geo: tauri::State<crate::config::PanelGeometry>,
    height: f64,
) {
    let height = clamp_panel_height(height, &geo);
    if let Err(e) = window.set_size(tauri::LogicalSize::new(geo.width, height)) {
        eprintln!("cenno: resize_panel({height}) failed: {e}");
    }
}

/// Expose the resolved config to the webview (panel geometry, prompt defaults,
/// custom widget templates) so the frontend can apply defaults and register
/// declarative widgets.
#[tauri::command]
fn get_user_config(config: tauri::State<crate::config::Config>) -> crate::config::Config {
    config.inner().clone()
}

/// Raw `~/.cenno/tokens.json` (DTCG) for the webview to flatten into
/// `--cenno-*` CSS variables, or null when absent/malformed.
#[tauri::command]
fn get_user_tokens() -> Option<serde_json::Value> {
    crate::config::user_tokens()
}

/// Fresh read of `~/.cenno/config.json` from disk (unlike `get_user_config`,
/// which returns the startup snapshot). The settings window uses this so it
/// always reflects what's actually on disk, including its own last save.
#[tauri::command]
fn read_config_file() -> crate::config::Config {
    crate::config::Config::load()
}

/// Persist the whole config back to `~/.cenno/config.json`. The settings
/// window round-trips the full Config (read → edit → save) so nothing else in
/// the file is lost. `tts_speak` reads config fresh per call, so Voice/TTS
/// changes take effect on the very next spoken prompt — no restart needed.
/// Invalid per-agent color entries are dropped before writing so the file the
/// app later re-reads stays clean.
#[tauri::command]
fn save_config_file(
    mut config: crate::config::Config,
    routing: tauri::State<crate::routing::SharedRouting>,
) -> Result<(), String> {
    config.sanitize();
    config.save()?;
    // Device routing applies from the next prompt on. Turning it on or off is
    // also a good moment to clear anything an earlier run left in iCloud.
    let enabled = config.routing.enabled;
    if routing.set(config.routing).enabled != enabled {
        crate::relay::sweep_expired();
    }
    Ok(())
}

/// Whether this build is signed for iCloud, so the settings window can say why
/// the companion switch is unavailable instead of offering a dead control.
#[tauri::command]
fn icloud_available() -> bool {
    crate::relay::available()
}

/// Distinct agent names seen in the history DB, for the settings window's
/// per-agent color list. Empty when history is unavailable.
#[tauri::command]
fn list_agents(app: tauri::AppHandle) -> Vec<String> {
    use tauri::Manager as _;
    app.try_state::<crate::db::Db>()
        .and_then(|db| db.distinct_agents().ok())
        .unwrap_or_default()
}

/// Current launch-at-login state (OS truth via the autostart plugin).
#[tauri::command]
fn get_launch_at_login(app: tauri::AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt as _;
    app.autolaunch().is_enabled().unwrap_or(false)
}

/// Enable/disable launch at login from the settings window (mirrors the tray
/// checkbox). The autostart plugin persists the LaunchAgent plist itself.
#[tauri::command]
fn set_launch_at_login(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt as _;
    let autolaunch = app.autolaunch();
    let res = if enabled {
        autolaunch.enable()
    } else {
        autolaunch.disable()
    };
    res.map_err(|e| format!("{e}"))
}

/// Show/hide the Dock icon. `false` → Accessory (menu-bar only, no Dock tile);
/// `true` → Regular. Applies immediately; not yet persisted across restarts
/// (cenno already runs Dock-less in `--tray` login launches).
#[tauri::command]
fn set_dock_visible(app: tauri::AppHandle, visible: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let policy = if visible {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };
        app.set_activation_policy(policy)
            .map_err(|e| format!("{e}"))?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, visible);
    Ok(())
}

/// Apply the configured panel width and default position at startup. Width is
/// set here (it is not persisted — resize_panel re-applies it per prompt);
/// position is the configured default (the window-state plugin then remembers
/// any manual move). No-ops cleanly if the window or monitor lookup fails.
fn apply_panel_layout(
    handle: &tauri::AppHandle,
    geo: &crate::config::PanelGeometry,
    position: Option<&crate::config::PanelPosition>,
) {
    use crate::config::{Anchor, PanelPosition};
    use tauri::Manager as _;

    let Some(win) = handle.get_webview_window("main") else {
        return;
    };
    let _ = win.set_size(tauri::LogicalSize::new(geo.width, geo.min_height));

    let Some(position) = position else {
        return;
    };
    let target = match position {
        PanelPosition::Coords { x, y } => Some((*x, *y)),
        PanelPosition::Anchored { anchor, margin } => {
            win.current_monitor().ok().flatten().map(|m| {
                let scale = m.scale_factor();
                let mp = m.position().to_logical::<f64>(scale);
                let ms = m.size().to_logical::<f64>(scale);
                let (w, h, mg) = (geo.width, geo.min_height, *margin);
                match anchor {
                    Anchor::TopLeft => (mp.x + mg, mp.y + mg),
                    Anchor::TopRight => (mp.x + ms.width - w - mg, mp.y + mg),
                    Anchor::BottomLeft => (mp.x + mg, mp.y + ms.height - h - mg),
                    Anchor::BottomRight => (mp.x + ms.width - w - mg, mp.y + ms.height - h - mg),
                    Anchor::Center => (mp.x + (ms.width - w) / 2.0, mp.y + (ms.height - h) / 2.0),
                }
            })
        }
    };
    if let Some((x, y)) = target {
        let _ = win.set_position(tauri::LogicalPosition::new(x, y));
    }
}

#[tauri::command]
fn answer_prompt(
    state: tauri::State<PromptRegistry>,
    id: String,
    answer: String,
    via: String,
    muted: Option<bool>,
) -> bool {
    state.resolve(&id, answer, Via::from_panel(&via), muted)
}

/// Store a credential captured by a `kind: "secret"` panel.
///
/// This is the ONLY path from the webview to secret storage, and it is
/// deliberately unable to answer a normal prompt: it refuses any id whose
/// request is not `InputKind::Secret`, so a compromised or buggy panel cannot
/// route an ordinary answer through the secret sink (or vice versa).
///
/// The value is encrypted BEFORE the parked `ask()` is resolved, so the parked
/// future — and everything downstream of it (the MCP tool result, the DB row,
/// the CloudKit record) — only ever sees a [`SecretReceipt`].
///
/// Returns the receipt, or a message to show the user on failure (a missing
/// `sops` binary, an unreadable age key). The prompt stays pending on error, so
/// the user can fix things and retry rather than losing what they typed.
#[tauri::command]
fn store_secret(
    state: tauri::State<PromptRegistry>,
    id: String,
    value: String,
    cfg: tauri::State<'_, crate::config::Config>,
) -> Result<SecretReceipt, String> {
    let request = state
        .request(&id)
        .ok_or_else(|| format!("prompt {id} is no longer pending"))?;
    if request.input.kind != InputKind::Secret {
        return Err(format!("prompt {id} is not a secret prompt"));
    }
    let name = request
        .input
        .secret_name
        .as_deref()
        .ok_or("secret prompt is missing input.secret_name")?;

    let stored = crate::secret::store(
        &cfg.secrets,
        name,
        &value,
        request.input.secret_format.as_deref(),
        request.input.secret_label.as_deref(),
    )?;
    let path = crate::secret::secrets_dir(&cfg.secrets)?
        .join(format!("{name}.sops.json"));

    let receipt = SecretReceipt {
        stored: true,
        name: stored.name,
        backend: "sops".to_string(),
        format: stored.format,
        hint: crate::secret::hint(&value),
        path: path.display().to_string(),
    };
    // Only resolve once the bytes are on disk and fsynced — a receipt must never
    // describe a secret that failed to land.
    if !state.resolve_secret(&id, receipt.clone()) {
        return Err(format!("prompt {id} already resolved"));
    }
    Ok(receipt)
}

/// The built-in format catalogue, for the panel's live validation caption.
///
/// Read-only and non-sensitive: these are regex source strings and hints, not
/// secrets. The webview compiles them itself so validation never round-trips
/// through Rust on every keystroke.
#[tauri::command]
fn secret_formats() -> Vec<SecretFormatInfo> {
    crate::secret_formats::FORMATS
        .iter()
        .map(|f| SecretFormatInfo {
            id: f.id,
            label: f.label,
            pattern: f.pattern,
            hint: f.hint,
        })
        .collect()
}

/// One row of the format catalogue (see [`secret_formats`]).
#[derive(serde::Serialize)]
struct SecretFormatInfo {
    id: &'static str,
    label: &'static str,
    pattern: &'static str,
    hint: &'static str,
}

/// User dismissed the panel (clicked ✕): end the parked `ask()` as a
/// no-answer (TimedOut), the same wire shape the agent already handles on
/// timeout — no protocol change. Returns false if the prompt already
/// resolved/timed out (unknown or already-consumed id).
#[tauri::command]
fn dismiss_prompt(state: tauri::State<PromptRegistry>, id: String) -> bool {
    state.dismiss(&id)
}

/// The webview reports a prompt as first DISPLAYED, which starts its timeout
/// (see PromptRegistry::ask). A prompt waiting in the display queue has no
/// clock running until it actually reaches the screen, so it can't be lost to
/// a timeout it never had a chance to answer. Idempotent.
#[tauri::command]
fn mark_shown(state: tauri::State<PromptRegistry>, id: String) {
    state.mark_shown(&id);
}

/// Keep-alive from the panel while the user is editing a field (or just stopped):
/// floor the prompt's deadline at `now + secs` so it never expires mid-typing and
/// gets a think-window after. Only extends (never shortens the agent budget) — see
/// PromptRegistry::keepalive. Called on focus/input (long floor) and blur (short
/// floor) so typed answers are never lost to a timeout.
#[tauri::command]
fn keepalive(state: tauri::State<PromptRegistry>, id: String, secs: u64) {
    state.keepalive(&id, secs);
}

/// Audio attached to `id` started or stopped playing, so the countdown should
/// suspend or resume. The webview calls this on every real playback transition
/// (never on renders) and on unmount; the registry ignores unknown/expired ids.
/// Returns whether the state actually changed.
#[tauri::command]
fn mark_audio_playing(state: tauri::State<PromptRegistry>, id: String, playing: bool) -> bool {
    state.set_audio_playing(&id, playing)
}

/// Startup decision for launch-at-login: `(enabled, persist_default)`.
/// Pure — the actual plugin call is glue (see `reconcile_launch_at_login`).
///
/// Absent setting → ON and write the default back so the settings row exists
/// from first launch on (mirror of the hide_in_fullscreen seeding pattern).
/// Present → honor it verbatim ("true" → ON, anything else → OFF).
fn launch_at_login_decision(stored: Option<&str>) -> (bool, bool) {
    match stored {
        Some(v) => (v == "true", false),
        None => (true, true),
    }
}

/// Reconcile the persisted `launch_at_login` setting with the OS autostart
/// registration at startup, and return the resulting enabled state (used to
/// seed the tray checkbox).
///
/// `apply` performs the actual OS-level enable/disable (the autostart plugin
/// in production, a probe in tests). Calling it unconditionally on every
/// startup is idempotent and self-heals an entry the user removed (or an
/// enable that never happened because the DB write raced a crash).
pub fn reconcile_launch_at_login(
    db: Option<&crate::db::Db>,
    apply: impl FnOnce(bool) -> Result<(), String>,
) -> bool {
    let stored = db.and_then(|db| {
        db.get_setting(crate::tray::SETTING_LAUNCH_AT_LOGIN)
            .ok()
            .flatten()
    });
    let (enabled, persist_default) = launch_at_login_decision(stored.as_deref());
    if persist_default {
        if let Some(db) = db {
            if let Err(e) = db.set_setting(crate::tray::SETTING_LAUNCH_AT_LOGIN, "true") {
                eprintln!("cenno: failed to seed launch_at_login: {e}");
            }
        }
    }
    if let Err(e) = apply(enabled) {
        let verb = if enabled { "enable" } else { "disable" };
        eprintln!("cenno: failed to {verb} launch at login: {e}");
    }
    enabled
}

/// The display-gating decision for an arriving (or replaying) prompt, plus
/// the persistence side-effect the lazy pause-expiry implies: when
/// `check()` reports it just cleared an expired pause, the stored
/// "pause_until" setting is cleared too so a restart doesn't resurrect it.
///
/// Public (not pub(crate)) so the socket-level integration test can exercise
/// the exact decision the notify closure uses.
pub fn should_display(
    suppress: &SuppressionState,
    db: Option<&crate::db::Db>,
    fullscreen_check: impl Fn() -> bool,
) -> bool {
    let check = suppress.check(fullscreen_check);
    if check.pause_cleared {
        if let Some(db) = db {
            if let Err(e) = db.set_setting(crate::tray::SETTING_PAUSE_UNTIL, "") {
                eprintln!("cenno: failed to clear persisted pause: {e}");
            }
        }
    }
    !check.suppress
}

/// The display target for the fullscreen check: where would the panel
/// appear right now? Resolved at CHECK time (not startup) so a panel the
/// user dragged to another monitor is honored.
///
/// Preferred: the panel window's current monitor, as a logical-points rect —
/// the same top-left-origin global space as `CGDisplay::bounds()`, which is
/// what `fullscreen_on_display` compares against. Fallback: the panel's own
/// frame (an ordered-out NSPanel can report no screen); the detector maps
/// its center to a display. Returns None when even the window lookup fails —
/// the detector then falls back to cursor position, then the main display.
fn panel_display_target(handle: &tauri::AppHandle) -> Option<crate::suppress::Rect> {
    let win = handle.get_webview_window("main")?;
    if let Ok(Some(mon)) = win.current_monitor() {
        let scale = mon.scale_factor();
        let pos = mon.position().to_logical::<f64>(scale);
        let size = mon.size().to_logical::<f64>(scale);
        return Some(crate::suppress::Rect {
            x: pos.x,
            y: pos.y,
            w: size.width,
            h: size.height,
        });
    }
    let scale = win.scale_factor().ok()?;
    let pos = win.outer_position().ok()?.to_logical::<f64>(scale);
    let size = win.outer_size().ok()?.to_logical::<f64>(scale);
    Some(crate::suppress::Rect {
        x: pos.x,
        y: pos.y,
        w: size.width,
        h: size.height,
    })
}

/// The production fullscreen check: scoped to the display the panel lives
/// on. Built fresh per call so every suppression decision re-resolves the
/// panel's display.
fn fullscreen_on_panel_display(handle: &tauri::AppHandle) -> bool {
    crate::suppress::fullscreen_on_display(panel_display_target(handle))
}

/// Mark a run whose first question is about to be shown while the user is on a
/// call or in a full-screen app. The panel then doesn't offer the full screen,
/// unless Settings says otherwise (`board.hold_when_busy`).
///
/// A full-screen app normally keeps the prompt from being shown at all; it
/// matters here when quiet mode is off or the user asked to see the prompt.
fn note_busy(handle: &tauri::AppHandle, seq: Option<SeqMeta>) -> Option<SeqMeta> {
    seq.map(|mut s| {
        s.busy = s.index == 0 && (crate::call::on_call() || fullscreen_on_panel_display(handle));
        s
    })
}

/// Front of the queue to replay. `pending()` is already ordered by the queue
/// policy (urgency High→Normal→Low, then arrival), so replay simply takes the
/// first entry — the same prompt the frontend's `advanceOrHide` would surface.
/// Generic over the request payload so the test needs no AskRequest fixture.
fn pick_replay<T>(pending: Vec<(String, T, u64)>) -> Option<(String, T, u64)> {
    pending.into_iter().next()
}

/// Re-show the front-of-queue still-answerable prompt after suppression lifts
/// (tray "Resume now", fullscreen checkbox toggled off, pause-expiry timer).
/// "Front" = the queue policy (urgency, then arrival) via `pick_replay`.
///
/// Re-checks suppression first: "Resume now" clicked while another app is
/// fullscreen (with hide-in-fullscreen on) must stay quiet — the pending
/// prompt then reappears on the next trigger or the next prompt arrival.
/// Replays via the same PromptEvent path as fresh prompts; remaining_s
/// carries what's left of the budget so the webview's auto-hide stays honest.
/// Parse a user-configured shortcut combo (e.g. "Cmd+Shift+C") into a
/// `Shortcut`. Empty/whitespace → None (nothing to register); an unparseable
/// combo → None (caller logs and skips). Never panics — the combo comes from
/// untrusted `~/.cenno/config.json`.
#[cfg(desktop)]
pub(crate) fn parse_reopen_shortcut(combo: &str) -> Option<tauri_plugin_global_shortcut::Shortcut> {
    let combo = combo.trim();
    if combo.is_empty() {
        return None;
    }
    combo.parse().ok()
}

/// Register the reopen-pending global shortcut (fail-soft). A missing combo
/// registers nothing; an invalid one or a registration error logs and is
/// ignored — a hotkey collision or denied Accessibility permission must never
/// block startup.
#[cfg(desktop)]
fn register_reopen_shortcut(handle: &tauri::AppHandle, combo: Option<&str>) {
    match apply_reopen_shortcut(handle, combo) {
        Ok(Some(combo)) => eprintln!("cenno: reopen shortcut registered ({combo})"),
        Ok(None) => {}
        Err(e) => eprintln!("cenno: {e}"),
    }
}

/// (Re)bind the reopen-pending hotkey: drop whatever is registered, then
/// register `combo` if it is non-empty. cenno owns exactly one global
/// shortcut, so `unregister_all` is the simplest correct "replace". Returns
/// the registered combo (None when cleared) or a human-readable error.
#[cfg(desktop)]
fn apply_reopen_shortcut(
    handle: &tauri::AppHandle,
    combo: Option<&str>,
) -> Result<Option<String>, String> {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
    let gs = handle.global_shortcut();
    let _ = gs.unregister_all();
    let combo = combo.map(str::trim).unwrap_or("");
    if combo.is_empty() {
        return Ok(None);
    }
    let shortcut = parse_reopen_shortcut(combo)
        .ok_or_else(|| format!("invalid reopen shortcut {combo:?}"))?;
    gs.on_shortcut(shortcut, move |app, _shortcut, event| {
        // Fire on press only — release would double-trigger. Explicit
        // user gesture → force past suppression (see replay_pending).
        if event.state == ShortcutState::Pressed {
            replay_pending(app, true);
        }
    })
    .map_err(|e| format!("couldn't register reopen shortcut {combo:?}: {e}"))?;
    Ok(Some(combo.to_string()))
}

/// Live-apply the reopen shortcut from the settings window. `None`/empty
/// unbinds it — the recorder calls that while capturing so the current hotkey
/// doesn't swallow the keystroke being recorded. Persisting the combo is the
/// caller's job (`save_config_file`); this only touches the live binding.
#[tauri::command]
fn set_reopen_shortcut(app: tauri::AppHandle, combo: Option<String>) -> Result<(), String> {
    #[cfg(desktop)]
    {
        apply_reopen_shortcut(&app, combo.as_deref()).map(|_| ())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, combo);
        Ok(())
    }
}

/// Re-emit and re-show the front-of-queue pending prompt, if any.
///
/// `force` distinguishes the two kinds of caller:
/// - Automatic replays (pause expiry, fullscreen quiet mode turned off,
///   "Resume now") pass `false`: they re-check suppression, so e.g. a
///   fullscreen app still keeps things quiet after a pause expires.
/// - Explicit user gestures (the tray's "Show pending prompt", the reopen
///   global shortcut) pass `true`: the user asking to SEE the prompt IS the
///   override — honoring the suppression that hid it would make the gesture
///   a permanent no-op (cenno-74i). Forcing does not end a pause; it shows
///   this one prompt and leaves the suppression state untouched.
pub(crate) fn replay_pending(handle: &tauri::AppHandle, force: bool) {
    let suppress = handle.state::<SuppressionState>();
    if !force && suppress.should_suppress(|| fullscreen_on_panel_display(handle)) {
        eprintln!("cenno: replay skipped — still suppressed");
        return;
    }
    let registry = handle.state::<PromptRegistry>();
    let interviews = handle.state::<Interviews>();
    if let Some((id, request, remaining_s)) = pick_replay(panel_queue(&registry, &interviews)) {
        eprintln!("cenno: replaying pending prompt {id} ({remaining_s}s left)");
        let payload = PromptEvent {
            seq: note_busy(handle, interviews.seq(&id)),
            id,
            request,
            remaining_s,
        };
        if let Err(e) = handle.emit("prompt", payload) {
            eprintln!("cenno: failed to emit replayed prompt: {e}");
        }
        schedule_panel_show(handle);
    }
}

/// Arm a one-shot timer that fires at `until` and, if THIS pause is still the
/// active one (generation unchanged — no re-pause/resume happened meanwhile),
/// clears it, persists the clear, and replays any pending prompt.
///
/// Called when a pause is set via the tray and when a persisted pause is
/// restored at startup. A stale timer (generation moved) is a no-op.
pub(crate) fn arm_pause_expiry_timer(
    handle: &tauri::AppHandle,
    db: Option<crate::db::Db>,
    until: chrono::DateTime<chrono::Utc>,
) {
    let suppress = handle.state::<SuppressionState>().inner().clone();
    let generation = suppress.pause_generation();
    let handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        let wait = (until - chrono::Utc::now()).to_std().unwrap_or_default();
        tokio::time::sleep(wait).await;
        if suppress.pause_generation() != generation {
            return; // re-paused or resumed meanwhile — not our pause anymore
        }
        suppress.resume(); // clears the (just-expired) pause, bumps generation
        if let Some(db) = &db {
            if let Err(e) = db.set_setting(crate::tray::SETTING_PAUSE_UNTIL, "") {
                eprintln!("cenno: failed to clear persisted pause: {e}");
            }
        }
        eprintln!("cenno: pause expired — replaying pending prompts if any");
        replay_pending(&handle, false);
    });
}

/// macOS: swizzle the (hidden) main window into a non-activating NSPanel.
///
/// This is the product's core trick: the panel can be ordered on-screen —
/// and even take key window status when the user clicks into it — WITHOUT
/// activating the app, so the user's frontmost app never loses focus.
///
/// First-click answers: while the panel is not key, AppKit would normally
/// swallow the first mouse-down (it only makes the window key); the user's
/// first click on a chip then does nothing — the answer needed a SECOND
/// click. `acceptFirstMouse: true` in tauri.conf.json fixes that: wry's
/// WryWebView subclass overrides `acceptsFirstMouse:` from an ivar captured
/// at webview creation, so the same click that keys the panel also reaches
/// the button. The override lives on the webview VIEW, not the window, so
/// the `object_setClass` panel swap below cannot undo it.
#[cfg(target_os = "macos")]
#[allow(deprecated)] // tauri-nspanel v2 re-exports the deprecated `cocoa` crate; its own code does the same.
fn convert_to_panel(app: &tauri::App) -> tauri::Result<()> {
    use tauri_nspanel::cocoa::appkit::NSWindowCollectionBehavior;
    use tauri_nspanel::WebviewWindowExt as _;

    // NSWindowStyleMask.nonactivatingPanel (1 << 7). Replaces tao's
    // Titled|Resizable|Miniaturizable|Closable mask; we intentionally drop
    // resize/miniaturize — the USER can't resize the panel (resize_panel
    // sets the frame programmatically, which needs no style-mask bit).
    // Key-window eligibility comes from RawNSPanel's canBecomeKeyWindow
    // override, not the mask.
    const STYLE_MASK_NONACTIVATING_PANEL: i32 = 1 << 7;
    // Titled (1 << 0) + FullSizeContentView (1 << 15): a titled window gets
    // the system's own rounded corners and shadow — whatever radius the
    // running macOS uses (larger on Tahoe than Sonoma) — instead of the
    // square edges of a borderless window. The title bar is made invisible
    // below, and full-size content lets the webview run under it, so the
    // panel looks exactly as before, just with native corners.
    // The window must ALREADY be titled when it is created (tauri.conf.json:
    // decorations + titleBarStyle "Overlay"): flipping borderless → titled
    // here, after the panel class swap, raises an AppKit exception that
    // aborts the app inside applicationDidFinishLaunching.
    const STYLE_MASK_TITLED: i32 = 1 << 0;
    const STYLE_MASK_FULL_SIZE_CONTENT_VIEW: i32 = 1 << 15;
    // NSWindowTitleHidden.
    const TITLE_VISIBILITY_HIDDEN: i64 = 1;
    // NSFloatingWindowLevel — above normal windows, below the menu bar.
    // (Replaces the alwaysOnTop window-level from tauri.conf.json.)
    const FLOATING_WINDOW_LEVEL: i32 = 3;

    let window = app
        .get_webview_window("main")
        .expect("main window declared in tauri.conf.json");
    let panel = window.to_panel()?;
    panel.set_style_mask(
        STYLE_MASK_NONACTIVATING_PANEL | STYLE_MASK_TITLED | STYLE_MASK_FULL_SIZE_CONTENT_VIEW,
    );
    {
        use tauri_nspanel::cocoa::base::{id, nil, NO, YES};
        use tauri_nspanel::objc::{msg_send, sel, sel_impl};
        let ns: &tauri_nspanel::raw_nspanel::RawNSPanel = &panel;
        unsafe {
            let _: () = msg_send![ns, setTitlebarAppearsTransparent: YES];
            let _: () = msg_send![ns, setTitleVisibility: TITLE_VISIBILITY_HIDDEN];
            // Titled → AppKit adds traffic lights; the panel must not show
            // them (close/minimize/zoom = NSWindowButton 0/1/2).
            for kind in 0u64..=2 {
                let button: id = msg_send![ns, standardWindowButton: kind];
                if button != nil {
                    let _: () = msg_send![button, setHidden: YES];
                }
            }
            // The title-bar strip must not become a drag handle over the
            // panel's own controls; dragging stays opt-in via the webview.
            let _: () = msg_send![ns, setMovableByWindowBackground: NO];
        }
    }
    panel.set_level(FLOATING_WINDOW_LEVEL);
    // Follow the user to whatever Space/fullscreen app they're in.
    panel.set_collection_behaviour(
        NSWindowCollectionBehavior::NSWindowCollectionBehaviorCanJoinAllSpaces
            | NSWindowCollectionBehavior::NSWindowCollectionBehaviorFullScreenAuxiliary,
    );
    Ok(())
}

/// Bring the prompt UI on screen when an agent asks.
///
/// macOS: order the panel front WITHOUT making it key — keyboard focus stays
/// with the user's current app until they click into the panel (which the
/// nonactivating style permits without app activation). Deliberately NOT
/// `panel.show()`: that calls makeKeyWindow and would grab keystrokes.
fn show_prompt_window(handle: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        use tauri_nspanel::ManagerExt as _;
        let h = handle.clone();
        // AppKit ordering calls must run on the main thread; the notify
        // callback fires on the socket server's tokio runtime.
        // Counterpart: after answering, the webview hides itself via
        // window.hide() (= orderOut:) — pairs correctly with
        // order_front_regardless(), no key/activation state to undo.
        let queued = handle.run_on_main_thread(move || match h.get_webview_panel("main") {
            Ok(panel) => panel.order_front_regardless(),
            // {e:?}: tauri_nspanel::Error has no Display impl.
            Err(e) => eprintln!("cenno: main window was not converted to a panel: {e:?}"),
        });
        if let Err(e) = queued {
            eprintln!("cenno: failed to dispatch panel show: {e}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(win) = handle.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// How long a prompt may hold the panel off-screen waiting for the webview's
/// `panel_ready`. Long enough for Supertonic to synthesize a short summary,
/// short enough that a wedged webview or slow synthesis never leaves the user
/// waiting on an invisible question.
const PANEL_SHOW_FALLBACK_MS: u64 = 2500;

/// Gate for the deferred panel show: `panel_ready` (or a newer schedule)
/// stales an armed fallback so it stands down.
static SHOW_GATE: crate::generation::Generation = crate::generation::Generation::new();

/// Bring the prompt UI on screen once the webview says it's ready — or after
/// a fallback deadline, whichever comes first.
///
/// Ordering the panel front the instant a prompt arrives put it on screen
/// seconds before voice-out finished synthesizing the spoken version; users
/// answered (and the panel hid) before the audio ever played. So the show is
/// now a handshake: emit the prompt, keep the panel hidden, and let the
/// webview call `panel_ready` when it has decided speak-or-silent (and, when
/// speaking, once playback has started). The deadline covers a dead or wedged
/// webview — a prompt must never stay invisible for want of a signal.
fn schedule_panel_show(handle: &tauri::AppHandle) {
    let token = SHOW_GATE.begin();
    let handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(PANEL_SHOW_FALLBACK_MS)).await;
        if !SHOW_GATE.is_current(token) {
            return; // webview signalled ready (or a newer prompt owns the show)
        }
        // Resolved before ever being shown (answered from the companion,
        // dismissed, timed out): nothing to show — a late order-front would
        // put up an empty panel.
        let registry = handle.state::<PromptRegistry>();
        if registry.pending().is_empty() {
            return;
        }
        eprintln!("cenno: no panel_ready within {PANEL_SHOW_FALLBACK_MS}ms — showing panel anyway");
        show_prompt_window(&handle);
    });
}

/// The webview's half of the deferred-show handshake (see
/// `schedule_panel_show`): the prompt is rendered and any voice-out has
/// started, so the panel may appear now.
#[tauri::command]
fn panel_ready(app: tauri::AppHandle) {
    SHOW_GATE.invalidate();
    show_prompt_window(&app);
}

/// How long the interview window may stay invisible before the question goes
/// back to the panel.
const INTERVIEW_START_MS: u64 = 5000;

/// Take the run that prompt `id` belongs to full screen. Only ever called from
/// the user's click in the panel. The window stays hidden until its first
/// question is drawn (`interview_ready`), so nothing flashes.
#[tauri::command]
fn interview_open(
    app: tauri::AppHandle,
    registry: tauri::State<PromptRegistry>,
    interviews: tauri::State<Interviews>,
    id: String,
) -> Result<(), String> {
    if !registry.pending().iter().any(|(open, _, _)| *open == id) {
        return Err("this question is no longer open".into());
    }
    interviews.open(&id)?;
    #[cfg(target_os = "macos")]
    front_app::remember();
    // The user is on their way: don't let the question expire meanwhile.
    registry.mark_shown(&id);
    registry.keepalive(&id, 60);
    if let Err(e) = build_interview_window(&app) {
        interviews.close();
        return Err(format!("couldn't open the full-screen window: {e}"));
    }
    let interviews = interviews.inner().clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(INTERVIEW_START_MS)).await;
        if interviews.is_stuck() {
            eprintln!("cenno: interview window never became ready — back to the panel");
            close_interview_window(&app);
        }
    });
    Ok(())
}

fn build_interview_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let monitor = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .or(app.primary_monitor()?);
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        interview::LABEL,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("cenno")
    .decorations(false)
    .resizable(false)
    .skip_taskbar(true)
    .accept_first_mouse(true)
    .background_color(tauri::window::Color(0x14, 0x15, 0x17, 0xff))
    .visible(false);
    if let Some(m) = &monitor {
        let scale = m.scale_factor();
        let (at, size) = (m.position().to_logical::<f64>(scale), m.size().to_logical::<f64>(scale));
        builder = builder.position(at.x, at.y).inner_size(size.width, size.height);
    }
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    cover_menu_bar(&window)?;
    if let Some(m) = &monitor {
        window.set_position(*m.position())?;
        window.set_size(*m.size())?;
    }
    Ok(())
}

/// A plain borderless window over the whole display instead of a native
/// full-screen Space: no sliding animation, and leaving is instant.
#[cfg(target_os = "macos")]
#[allow(deprecated)]
fn cover_menu_bar(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use tauri_nspanel::cocoa::base::{id, NO};
    use tauri_nspanel::objc::{msg_send, sel, sel_impl};
    // One above NSStatusWindowLevel's menu bar (24), below alerts and menus.
    const LEVEL: i64 = 25;
    // NSWindowCollectionBehavior MoveToActiveSpace | FullScreenAuxiliary: opens
    // where the user is, also beside a full-screen app.
    const BEHAVIOUR: u64 = (1 << 1) | (1 << 8);
    let ns = window.ns_window()? as id;
    unsafe {
        let _: () = msg_send![ns, setLevel: LEVEL];
        let _: () = msg_send![ns, setCollectionBehavior: BEHAVIOUR];
        let _: () = msg_send![ns, setHasShadow: NO];
        let _: () = msg_send![ns, setMovable: NO];
    }
    Ok(())
}

/// The app that was in front when the interview opened, so the keyboard can go
/// back there. Unlike the panel, the interview window has to activate cenno.
#[cfg(target_os = "macos")]
#[allow(deprecated)]
mod front_app {
    use std::sync::atomic::{AtomicI32, Ordering};
    use tauri_nspanel::cocoa::base::{id, nil};
    use tauri_nspanel::objc::{class, msg_send, sel, sel_impl};

    static PID: AtomicI32 = AtomicI32::new(0);

    pub fn remember() {
        let pid: i32 = unsafe {
            let workspace: id = msg_send![class!(NSWorkspace), sharedWorkspace];
            let front: id = msg_send![workspace, frontmostApplication];
            if front == nil { 0 } else { msg_send![front, processIdentifier] }
        };
        PID.store(pid, Ordering::Relaxed);
    }

    pub fn restore() {
        // NSApplicationActivateIgnoringOtherApps.
        const IGNORING_OTHER_APPS: u64 = 1 << 1;
        let pid = PID.swap(0, Ordering::Relaxed);
        if pid <= 0 || pid == std::process::id() as i32 {
            return;
        }
        unsafe {
            let app: id = msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: pid];
            if app != nil {
                let _: tauri_nspanel::cocoa::base::BOOL = msg_send![app, activateWithOptions: IGNORING_OTHER_APPS];
            }
        }
    }
}

/// The question on the board; null when the run has nothing open.
#[tauri::command]
fn interview_current(
    registry: tauri::State<PromptRegistry>,
    interviews: tauri::State<Interviews>,
) -> Option<PromptEvent> {
    let (id, request, remaining_s) = registry
        .pending()
        .into_iter()
        .find(|(id, _, _)| interviews.route(id) == Route::Interview)?;
    Some(PromptEvent { seq: interviews.seq(&id), id, request, remaining_s })
}

/// The board has its first picture: show it and take the keyboard. Unlike the
/// panel this does activate cenno, because the user just asked for it.
#[tauri::command]
fn interview_ready(window: tauri::WebviewWindow, interviews: tauri::State<Interviews>) {
    if window.label() != interview::LABEL {
        return;
    }
    interviews.mark_ready();
    if let Err(e) = window.show().and_then(|()| window.set_focus()) {
        eprintln!("cenno: failed to show the interview window: {e}");
    }
}

#[tauri::command]
fn interview_close(app: tauri::AppHandle) {
    close_interview_window(&app);
}

/// The rest happens in `on_interview_closed`, whichever way the window went.
fn close_interview_window(app: &tauri::AppHandle) {
    match app.get_webview_window(interview::LABEL) {
        Some(win) => {
            if let Err(e) = win.destroy() {
                eprintln!("cenno: failed to close the interview window: {e}");
            }
        }
        None => on_interview_closed(app),
    }
}

/// An unanswered question returns to the panel at once (the user chose to
/// leave the board, not the question). Prompts that waited go through the
/// usual quiet rules.
fn on_interview_closed(app: &tauri::AppHandle) {
    let interviews = app.state::<Interviews>();
    // pending(), not pending_ids(): the latter keeps expired prompts too.
    let unfinished = app
        .state::<PromptRegistry>()
        .pending()
        .iter()
        .any(|(id, _, _)| interviews.route(id) == Route::Interview);
    if interviews.close() {
        #[cfg(target_os = "macos")]
        front_app::restore();
        replay_pending(app, unfinished);
    }
}

/// Open (or focus) the settings/about window. A normal decorated window —
/// distinct from the `main` NSPanel — labeled `settings`. The frontend
/// branches on the window label to render the settings UI instead of the
/// prompt panel. Idempotent: re-focuses an already-open window.
pub fn open_settings_window(app: &tauri::AppHandle) {
    use tauri::Manager as _;
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        "settings",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("cenno")
    .inner_size(760.0, 620.0)
    .min_inner_size(560.0, 460.0)
    .resizable(true);

    // macOS: float the traffic lights over the webview so our own black header
    // bar runs full-width behind them (like the reference app). The frontend
    // pads the header left to clear the lights. Title text stays hidden.
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    let built = builder.build();
    match built {
        Ok(win) => {
            let _ = win.set_focus();
        }
        Err(e) => eprintln!("cenno: failed to open settings window: {e}"),
    }
}

/// Open (or focus) the Help & About window. Same pattern as
/// `open_settings_window`: a normal decorated window labeled `help`; the
/// frontend branches on that label. Idempotent.
pub fn open_help_window(app: &tauri::AppHandle) {
    use tauri::Manager as _;
    if let Some(win) = app.get_webview_window("help") {
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        "help",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("cenno — Help & About")
    .inner_size(560.0, 700.0)
    .min_inner_size(460.0, 520.0)
    .resizable(true);

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    match builder.build() {
        Ok(win) => {
            let _ = win.set_focus();
        }
        Err(e) => eprintln!("cenno: failed to open help window: {e}"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Runs in the FIRST instance when another `cenno` GUI launch is attempted
/// (the second process exits right after handing over its argv/cwd).
///
/// Most of these come from the MCP bridge (`--tray`), which needs nothing
/// from the panel: the second launch just means a host started before the
/// socket was bound.
/// A non-`--tray` launch (Finder double-click, `open -a cenno`) is a person
/// asking for the app, so surface any waiting prompt.
fn on_second_instance(app: &tauri::AppHandle, argv: Vec<String>, _cwd: String) {
    if argv.iter().any(|a| a == "--tray") {
        eprintln!("cenno: second --tray launch ignored");
        return;
    }
    // The plugin listens before our setup hook runs; replay_pending's
    // `state::<…>()` would panic (→ abort, as in the original crash) if a
    // launch lands in that window. Nothing can be pending yet anyway.
    if app.try_state::<SuppressionState>().is_none() || app.try_state::<PromptRegistry>().is_none() {
        return;
    }
    replay_pending(app, true);
}

/// Opt out of macOS window restoration before NSApplication starts.
///
/// After any crash, AppKit's next launch shows "cenno unexpectedly quit while
/// reopening windows — Reopen / Don't Reopen?" as a MODAL alert inside the
/// launch Apple Event, before applicationDidFinishLaunching. A `--tray` app
/// has no Dock icon to surface it, so launch blocked indefinitely and the
/// MCP socket never bound (seen 2026-11-29: duplicates stuck ~9.5 h). cenno
/// has no windows worth restoring — the panel is positioned from config.
#[cfg(target_os = "macos")]
fn disable_window_restoration() {
    use tauri_nspanel::cocoa::base::{id, nil, YES};
    use tauri_nspanel::cocoa::foundation::NSString;
    use tauri_nspanel::objc::{class, msg_send, sel, sel_impl};
    unsafe {
        let defaults: id = msg_send![class!(NSUserDefaults), standardUserDefaults];
        let key = NSString::alloc(nil).init_str("ApplePersistenceIgnoreState");
        let _: () = msg_send![defaults, setBool: YES forKey: key];
    }
}

pub fn run() {
    #[cfg(target_os = "macos")]
    disable_window_restoration();

    let builder = tauri::Builder::default()
        // MUST be the first plugin: a second GUI launch exits here, before
        // any other plugin or the setup hook runs. Without it, the
        // `--mcp-stdio` bridge (spawned by every MCP host at login) races the
        // first instance's socket bind, starts duplicate GUIs, and those
        // duplicates abort in applicationDidFinishLaunching hours later
        // (crash 2026-11-29: two copies from watchman + Tana).
        // The bridge keeps polling the socket, so it still connects to the
        // surviving instance.
        .plugin(tauri_plugin_single_instance::init(on_second_instance))
        .plugin(tauri_plugin_opener::init())
        // GitHub-releases updater + the dialogs its tray-menu flow shows
        // (updater.rs). Endpoint/pubkey live in tauri.conf.json `plugins.updater`.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        // Launch-at-login registration. LaunchAgent (not AppleScript): a
        // plist in ~/Library/LaunchAgents survives the app not being in
        // /Applications and needs no Automation permission. `--tray` keeps
        // the login launch headless (panel hidden until a prompt arrives).
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--tray"]),
        ))
        // Restore the panel's last position on launch (POSITION only — size
        // is fixed by design, and VISIBLE must stay out so the window keeps
        // its hidden-until-asked startup from tauri.conf.json).
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(tauri_plugin_window_state::StateFlags::POSITION)
                // Always placed on the panel's display when it opens.
                .with_denylist(&[interview::LABEL])
                .build(),
        )
        // The plugin only persists on graceful exit / window close, but this
        // app lives until it's killed (no quit UI yet) — save on every move
        // instead so a drag survives a SIGTERM. Writes are a tiny JSON file;
        // move events are rare (user repositioning the panel by hand).
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) && window.label() == interview::LABEL {
                on_interview_closed(window.app_handle());
            }
            if let tauri::WindowEvent::Moved(_) = event {
                use tauri_plugin_window_state::AppHandleExt as _;
                if let Err(e) = window
                    .app_handle()
                    .save_window_state(tauri_plugin_window_state::StateFlags::POSITION)
                {
                    eprintln!("cenno: failed to save window position: {e}");
                }
            }
        });
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_nspanel::init());
    // Global-shortcut plugin: enables the configurable reopen-pending hotkey.
    // Registered Rust-side in setup (no JS IPC surface, so no capability entry).
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
    builder
        .setup(move |app| {
            let registry = PromptRegistry::new();
            app.manage(registry.clone());
            app.manage(Interviews::default());

            // The tray icon always runs — the menu-bar presence IS the app's
            // home, regardless of how cenno was launched. Panel conversion
            // must also always happen: it shows nothing (hidden startup is
            // already guaranteed by visible:false in tauri.conf.json), and
            // prompt display depends on the window being a panel.
            #[cfg(target_os = "macos")]
            convert_to_panel(app)?;

            // External config (~/.cenno/config.json): panel geometry/position,
            // prompt defaults, declarative widget templates. Absent/malformed →
            // built-in defaults (see config::Config::load).
            let user_config = crate::config::Config::load();
            let geometry = crate::config::PanelGeometry::from_config(&user_config.panel);
            apply_panel_layout(app.handle(), &geometry, user_config.panel.position.as_ref());
            let default_timeout_s = user_config
                .defaults
                .timeout_s
                .unwrap_or(crate::protocol::DEFAULT_TIMEOUT_S);
            // Cross-device routing policy — cloned out before the config is moved
            // into managed state, so the MCP server can own its own copy.
            let routing = crate::routing::SharedRouting::from(user_config.routing.clone());
            app.manage(routing.clone());
            if routing.get().enabled {
                crate::relay::sweep_expired();
            }
            let capture_policy = user_config.capture.clone();
            // Reopen-pending global shortcut — cloned out before the config moves
            // into managed state; registered (fail-soft) just below. The settings
            // window re-binds it live via `set_reopen_shortcut`.
            let reopen_shortcut = user_config.shortcuts.reopen.clone();
            let capture_enabled_default = user_config.capture.capture_enabled();
            app.manage(geometry);
            app.manage(user_config);

            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let sock_path = data_dir.join("mcp.sock");

            // Open (or create) the history database. Failure is non-fatal:
            // the app runs without history rather than refusing to launch.
            let db_path = data_dir.join("cenno.db");
            let db = match crate::db::Db::open(&db_path) {
                Ok(db) => {
                    // Defense in depth: answers are stored as plaintext; restrict
                    // file access to the current user only.
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt as _;
                        if let Err(e) = std::fs::set_permissions(
                            &db_path,
                            std::fs::Permissions::from_mode(0o600),
                        ) {
                            eprintln!("cenno: could not set DB permissions: {e}");
                        }
                    }
                    eprintln!("cenno: history DB opened at {}/cenno.db", data_dir.display());
                    Some(db)
                }
                Err(e) => {
                    eprintln!("cenno: failed to open history DB: {e}");
                    None
                }
            };

            // Expose the DB handle to commands (the settings window's agent
            // list). The async MCP task gets its own clone below.
            if let Some(ref db) = db {
                app.manage(db.clone());
            }

            // Suppression state, seeded from persisted settings when the DB
            // is available. Defaults: not paused, hide-in-fullscreen ON.
            // `restored_until` (a still-future persisted pause) is carried
            // out so its expiry timer can be armed once state is managed.
            let (suppress, restored_until) = {
                use crate::tray::{SETTING_HIDE_IN_FULLSCREEN, SETTING_PAUSE_UNTIL};

                // hide_in_fullscreen: absent → default true → write it back
                // so the settings row exists from first launch on.
                let hide_in_fullscreen = match db
                    .as_ref()
                    .and_then(|db| db.get_setting(SETTING_HIDE_IN_FULLSCREEN).ok().flatten())
                {
                    Some(v) => v == "true",
                    None => {
                        if let Some(db) = &db {
                            if let Err(e) = db.set_setting(SETTING_HIDE_IN_FULLSCREEN, "true") {
                                eprintln!("cenno: failed to seed hide_in_fullscreen: {e}");
                            }
                        }
                        true
                    }
                };
                let suppress = crate::suppress::SuppressionState::new(hide_in_fullscreen);

                // pause_until: restore only if it parses AND is still in the
                // future — an expired (or cleared/garbled) value means no pause.
                let mut restored_until = None;
                if let Some(raw) = db
                    .as_ref()
                    .and_then(|db| db.get_setting(SETTING_PAUSE_UNTIL).ok().flatten())
                {
                    if let Ok(until) = chrono::DateTime::parse_from_rfc3339(&raw) {
                        let until = until.with_timezone(&chrono::Utc);
                        if until > chrono::Utc::now() {
                            suppress.restore_pause_until(until);
                            restored_until = Some(until);
                            eprintln!("cenno: restored pause until {until}");
                        }
                    }
                }
                (suppress, restored_until)
            };
            app.manage(suppress.clone());

            // The tray kill switch overrides the config default once the user
            // has changed it. The callback keeps the user-owned indicator
            // truthful for overlapping capture leases.
            let capture_enabled = match db
                .as_ref()
                .and_then(|db| db.get_setting(tray::SETTING_CAPTURE_ENABLED).ok().flatten())
            {
                Some(value) => value == "true",
                None => {
                    if let Some(db) = &db {
                        if let Err(e) = db.set_setting(
                            tray::SETTING_CAPTURE_ENABLED,
                            if capture_enabled_default { "true" } else { "false" },
                        ) {
                            eprintln!("cenno: failed to seed capture_enabled: {e}");
                        }
                    }
                    capture_enabled_default
                }
            };
            let capture_handle = app.handle().clone();
            let capture_state = crate::capture_guard::CaptureState::new(
                capture_enabled,
                move |snapshot| tray::refresh_capture_item(&capture_handle, snapshot),
            );
            app.manage(capture_state.clone());
            let screen_context = crate::screen_context::ScreenContextServices::new(
                std::sync::Arc::new(crate::screen_context::SwiftScreenContextReader),
                capture_state.clone(),
                capture_policy,
            );

            // Register the reopen-pending global shortcut now — AFTER both the
            // registry and SuppressionState are managed, so a hotkey press in
            // the startup window can't fire replay_pending() into unmanaged
            // state. Fail-soft; later changes re-bind via `set_reopen_shortcut`.
            #[cfg(desktop)]
            register_reopen_shortcut(app.handle(), reopen_shortcut.as_deref());

            // Launch at login: default ON. Decide from the persisted setting
            // (absent → enable + write back) and reconcile the OS state to
            // match — idempotent on every startup, so a login item the user
            // deleted out-of-band comes back while the setting says ON.
            let launch_at_login = {
                use tauri_plugin_autostart::ManagerExt as _;
                let manager = app.autolaunch();
                reconcile_launch_at_login(db.as_ref(), |enable| {
                    if enable { manager.enable() } else { manager.disable() }
                        .map_err(|e| e.to_string())
                })
            };

            // Tray icon + menu — always, in both windowed and --tray modes.
            tray::setup_tray(
                app.handle(),
                suppress.clone(),
                db.clone(),
                launch_at_login,
                capture_state.clone(),
            )?;
            tray::refresh_capture_item(app.handle(), capture_state.snapshot());

            // Keep the tray's "Show pending prompt" item mirroring the
            // registry: enabled with a live label while something is
            // answerable, disabled "No pending prompt" otherwise. The watcher
            // fires on registration and on every ask() settle (answer /
            // dismiss / timeout), so the item can't go stale.
            {
                let handle = app.handle().clone();
                registry.set_watcher(move || tray::refresh_pending_item(&handle));
                tray::refresh_pending_item(app.handle()); // seed initial state
            }

            // An answer given on the iPhone, iPad or Watch settles the prompt
            // exactly like one typed here, then takes it off this screen. A
            // false resolve means this Mac already answered: nothing to do.
            {
                let handle = app.handle().clone();
                let registry = registry.clone();
                crate::relay::on_answer(move |id, answer, via| {
                    if registry.resolve(id, answer, via, None) {
                        if let Err(e) = handle.emit("prompt-resolved", id) {
                            eprintln!("cenno: failed to emit prompt-resolved: {e}");
                        }
                    }
                });
            }

            // A restored pause needs its expiry timer re-armed, otherwise
            // prompts suppressed after this restart would only replay
            // lazily (next prompt arrival) instead of at pause end.
            if let Some(until) = restored_until {
                arm_pause_expiry_timer(app.handle(), db.clone(), until);
            }

            // Invariant: mcp::socket_path() must agree with what Tauri resolves.
            // Catch any divergence early in debug builds.
            #[cfg(debug_assertions)]
            {
                let canonical = mcp::socket_path();
                assert_eq!(
                    sock_path, canonical,
                    "socket path mismatch: lib.rs={sock_path:?} mcp::socket_path()={canonical:?}"
                );
            }

            let app_handle = app.handle().clone();
            let suppress_gate = suppress.clone();
            let db_gate = db.clone();
            tauri::async_runtime::spawn(async move {
                let handle = app_handle.clone();
                let result = mcp::start_socket_server(
                    sock_path,
                    registry,
                    move |id, req, seq| {
                        let interviews = handle.state::<Interviews>();
                        interviews.note(id, seq.as_ref(), &handle.state::<PromptRegistry>().pending_ids());
                        let route = interviews.route(id);
                        if route == Route::Wait {
                            eprintln!("cenno: prompt {id} waits for the open interview");
                            return;
                        }
                        // Display gate: paused or fullscreen ON THE PANEL'S
                        // display → no emit, no show. The prompt stays
                        // pending (registry already registered it; agent
                        // timeout contract unchanged) and replays when
                        // suppression lifts.
                        // An interview the user is in the middle of goes on.
                        if route == Route::Panel && !should_display(&suppress_gate, db_gate.as_ref(), || fullscreen_on_panel_display(&handle)) {
                            eprintln!("cenno: prompt {id} suppressed (paused or fullscreen) — queued for replay");
                            return;
                        }
                        // Called from the socket server's tokio runtime; both
                        // emit() and window calls are thread-safe in Tauri 2.
                        let payload = PromptEvent {
                            id: id.to_string(),
                            request: req.clone(),
                            // A notify fires at ask() registration: nothing has
                            // elapsed yet, so the full budget remains. The MCP
                            // layer already resolved timeout_s against config.
                            remaining_s: req.timeout_secs(None),
                            // None for plain ask_user; Some for ask_sequence steps.
                            seq: note_busy(&handle, seq),
                        };
                        if route == Route::Interview {
                            if let Err(e) = handle.emit("interview-prompt", payload) {
                                eprintln!("cenno: failed to emit interview prompt: {e}");
                            }
                            return;
                        }
                        if let Err(e) = handle.emit("prompt", payload) {
                            eprintln!("cenno: failed to emit prompt event: {e}");
                        }
                        schedule_panel_show(&handle);
                    },
                    {
                        // dismiss callback: tell the webview to take the panel
                        // down now (the `dismiss_pending` MCP tool calls this
                        // after unparking the prompt server-side).
                        let handle = app_handle.clone();
                        move || {
                            if let Err(e) = handle.emit("dismiss-panel", ()) {
                                eprintln!("cenno: failed to emit dismiss-panel: {e}");
                            }
                        }
                    },
                    db,
                    default_timeout_s,
                    routing,
                    screen_context,
                )
                .await;
                if let Err(e) = result {
                    // Without the socket server this app is an invisible zombie
                    // (window starts hidden, no tray yet) — exit loudly instead.
                    eprintln!("cenno: failed to start MCP socket server: {e}");
                    app_handle.exit(1);
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            answer_prompt,
            store_secret,
            secret_formats,
            dismiss_prompt,
            mark_shown,
            keepalive,
            pending_prompts,
            open_source_session,
            resize_panel,
            get_user_config,
            get_user_tokens,
            read_config_file,
            save_config_file,
            icloud_available,
            set_reopen_shortcut,
            list_agents,
            get_launch_at_login,
            set_launch_at_login,
            set_dock_visible,
            voice::voice_start,
            voice::voice_stop,
            panel_ready,
            tts::tts_speak,
            tts::tts_stop,
            tts::tts_model_status,
            tts::tts_download_model,
            tts::list_audio_outputs,
            tts::tts_delete_model,
            image::load_image,
            mark_audio_playing,
            interview_open,
            interview_current,
            interview_ready,
            interview_close
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(desktop)]
    #[test]
    fn parse_reopen_shortcut_accepts_good_rejects_garbage() {
        // Good combos parse.
        assert!(parse_reopen_shortcut("Cmd+Shift+C").is_some());
        assert!(parse_reopen_shortcut("CmdOrCtrl+Alt+P").is_some());
        // Combos in the exact shape the settings recorder emits
        // (src/shortcutRecorder.ts: modifiers + KeyboardEvent.code-derived key).
        for combo in [
            "Cmd+Shift+1",
            "Ctrl+Alt+Space",
            "Cmd+Alt+Comma",
            "Cmd+Shift+ArrowUp",
            "Cmd+F5",
            "Ctrl+Shift+Backquote",
            "Cmd+Alt+Slash",
        ] {
            assert!(parse_reopen_shortcut(combo).is_some(), "{combo} should parse");
        }
        // Surrounding whitespace is tolerated.
        assert!(parse_reopen_shortcut("  Cmd+Shift+C  ").is_some());
        // Empty / whitespace-only → nothing to register (None, no panic).
        assert!(parse_reopen_shortcut("").is_none());
        assert!(parse_reopen_shortcut("   ").is_none());
        // Garbage → None, never a panic.
        assert!(parse_reopen_shortcut("not a shortcut").is_none());
        assert!(parse_reopen_shortcut("Cmd+").is_none());
    }

    #[test]
    fn clamp_panel_height_clamps_to_band() {
        let geo = crate::config::PanelGeometry::DEFAULT;
        assert_eq!(clamp_panel_height(100.0, &geo), geo.min_height);
        assert_eq!(clamp_panel_height(240.0, &geo), 240.0);
        assert_eq!(clamp_panel_height(381.5, &geo), 381.5);
        assert_eq!(clamp_panel_height(560.0, &geo), 560.0);
        assert_eq!(clamp_panel_height(10_000.0, &geo), geo.max_height);
    }

    #[test]
    fn clamp_panel_height_rejects_non_finite() {
        // NaN/∞ can only come from a buggy or hostile webview — fall back to
        // the band minimum rather than letting NaN through f64::clamp.
        let geo = crate::config::PanelGeometry::DEFAULT;
        assert_eq!(clamp_panel_height(f64::NAN, &geo), geo.min_height);
        assert_eq!(clamp_panel_height(f64::INFINITY, &geo), geo.min_height);
        assert_eq!(clamp_panel_height(f64::NEG_INFINITY, &geo), geo.min_height);
    }

    #[test]
    fn pick_replay_takes_front_of_policy_ordered_queue() {
        // pending() is pre-sorted by policy; replay takes the front entry.
        let pending = vec![
            ("p_10".to_string(), (), 9),
            ("p_2".to_string(), (), 5),
            ("p_9".to_string(), (), 1),
        ];
        assert_eq!(pick_replay(pending).unwrap().0, "p_10");
        assert!(pick_replay::<()>(vec![]).is_none());
    }

    #[test]
    fn should_display_true_when_unsuppressed() {
        let s = SuppressionState::new(true);
        assert!(should_display(&s, None, || false));
    }

    #[test]
    fn should_display_false_when_paused_or_fullscreen() {
        let s = SuppressionState::new(true);
        s.pause_for(15);
        assert!(!should_display(&s, None, || false));
        s.resume();
        assert!(!should_display(&s, None, || true));
        s.set_hide_in_fullscreen(false);
        assert!(should_display(&s, None, || true));
    }

    #[test]
    fn launch_at_login_decision_defaults_on_and_persists() {
        // Absent → ON, write the default back (default-on requirement).
        assert_eq!(launch_at_login_decision(None), (true, true));
        // Present → honored verbatim, no re-persist.
        assert_eq!(launch_at_login_decision(Some("true")), (true, false));
        assert_eq!(launch_at_login_decision(Some("false")), (false, false));
        // Garbled value fails closed (no autostart) rather than guessing.
        assert_eq!(launch_at_login_decision(Some("yes")), (false, false));
    }

    #[test]
    fn reconcile_launch_at_login_seeds_default_and_enables() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Db::open(&dir.path().join("t.db")).unwrap();

        let applied = std::cell::Cell::new(None);
        let enabled = reconcile_launch_at_login(Some(&db), |on| {
            applied.set(Some(on));
            Ok(())
        });

        assert!(enabled);
        assert_eq!(applied.get(), Some(true), "OS autostart enabled");
        assert_eq!(
            db.get_setting(crate::tray::SETTING_LAUNCH_AT_LOGIN)
                .unwrap()
                .as_deref(),
            Some("true"),
            "default written back so the settings row exists from first launch"
        );
    }

    #[test]
    fn reconcile_launch_at_login_honors_stored_setting() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Db::open(&dir.path().join("t.db")).unwrap();

        // Stored OFF → disable on startup (reconciles a stale OS entry).
        db.set_setting(crate::tray::SETTING_LAUNCH_AT_LOGIN, "false")
            .unwrap();
        let applied = std::cell::Cell::new(None);
        assert!(!reconcile_launch_at_login(Some(&db), |on| {
            applied.set(Some(on));
            Ok(())
        }));
        assert_eq!(applied.get(), Some(false));
        assert_eq!(
            db.get_setting(crate::tray::SETTING_LAUNCH_AT_LOGIN)
                .unwrap()
                .as_deref(),
            Some("false"),
            "stored setting not overwritten"
        );

        // Stored ON → enable (idempotent self-heal of a removed entry).
        db.set_setting(crate::tray::SETTING_LAUNCH_AT_LOGIN, "true")
            .unwrap();
        let applied = std::cell::Cell::new(None);
        assert!(reconcile_launch_at_login(Some(&db), |on| {
            applied.set(Some(on));
            Ok(())
        }));
        assert_eq!(applied.get(), Some(true));
    }

    #[test]
    fn reconcile_launch_at_login_survives_no_db_and_apply_failure() {
        // No DB → default ON still applied (app runs without history).
        let applied = std::cell::Cell::new(None);
        assert!(reconcile_launch_at_login(None, |on| {
            applied.set(Some(on));
            Ok(())
        }));
        assert_eq!(applied.get(), Some(true));

        // A failing plugin call must not panic and still reports the
        // intended state (the tray checkbox shows intent, not OS truth).
        assert!(reconcile_launch_at_login(None, |_| Err("nope".into())));
    }

    #[test]
    fn should_display_clears_expired_pause_from_db() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Db::open(&dir.path().join("t.db")).unwrap();
        db.set_setting(crate::tray::SETTING_PAUSE_UNTIL, "2020-01-01T00:00:00Z")
            .unwrap();

        let s = SuppressionState::new(false);
        s.restore_pause_until(chrono::Utc::now() - chrono::Duration::seconds(1));

        assert!(
            should_display(&s, Some(&db), || false),
            "expired pause must not suppress"
        );
        assert_eq!(s.snapshot().0, None, "in-memory pause cleared");
        assert_eq!(
            db.get_setting(crate::tray::SETTING_PAUSE_UNTIL)
                .unwrap()
                .as_deref(),
            Some(""),
            "persisted pause cleared so a restart can't resurrect it"
        );
    }
}
