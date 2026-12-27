# Changelog

All notable changes to cenno are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[SemVer](https://semver.org/).

## [Unreleased]

### Added

- **Full-screen interviews on a flip-dot board.** An agent can suggest the full
  screen for an `ask_sequence` run (`surface: "full_screen"`, with an optional
  `title`). The panel then offers it: Begin, Answer here, or Later. Questions,
  answers and typing are all set in turning discs, written line by line: the
  question first, then the answers. Other prompts wait until the
  board closes, and Escape returns the open question to the panel. Any sequence
  can also be taken full screen from the panel header.
- **Split-flap letters** as a second board style, chosen in Settings: falling
  half flaps in Latin, Greek and Cyrillic, with every answer on its own numbered
  row, like a departure board.
- **Six colour schemes for both boards**, chosen in Settings: classic, signal,
  amber, phosphor, rail and paper. A second colour in each marks what is yours:
  the chosen answer and, on flip-dot, the words you type.
- **A plain full screen**, for those who prefer no board: the usual small panel,
  enlarged in proportion.
- **A board in the small panel**, off by default, and an optional quiet clatter
  made of recorded single hits.
- **The full screen works from the keyboard.** Arrow keys move between answers
  and buttons. While typing, the cursor and the selection are shown on the
  board, so selecting, copying, pasting and undoing work as usual. The strips
  with the title and buttons appear only at the pointer.
- **Settings for full screen and sound**: which runs are offered full screen
  (suggested by the agent, every run, or none), the look, where the board may be
  heard, and how loud.
- **No full-screen offer during calls.** While Zoom, Teams, FaceTime, a chat app
  or a call in the browser is using the microphone, or another app is full
  screen, a run of questions comes in the small panel. On by default, with a
  switch in Settings; no permission is needed.
- **Answer from your iPhone, iPad or Watch.** Settings has a new switch that
  sends questions to the Cenno Companion app through your own private iCloud.
  An answer given there now reaches the waiting agent and takes the question off
  the Mac. It is off by default; answers given on the Mac are never uploaded, and
  each question is deleted from iCloud once it is answered or expires.
- **Release builds can carry iCloud access.** `scripts/release.sh` signs with
  the iCloud entitlements and the provisioning profile that authorizes them, and
  refuses one without the other.

### Fixed

- **Questions no longer fail to reach iCloud after a restart.** Records were
  named after a counter that begins again at every launch, so new questions
  collided with old ones.

- **Secret storage works when cenno is launched at login.** A GUI app started by
  launchd inherits `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, so a bare `sops` lookup
  failed with `could not run sops: No such file or directory` even with sops
  installed via Homebrew. cenno now falls back to `/opt/homebrew/bin`,
  `/usr/local/bin`, MacPorts and the Nix profiles when `PATH` does not have it.
  `secrets.sops_binary` remains an override, not a requirement.

- **A crash no longer stalls the next launch.** After cenno quit unexpectedly,
  macOS asked "Reopen windows?" in a modal alert before the app finished
  launching. Started from the tray, cenno has no Dock icon to bring that alert
  forward, so it waited — sometimes for hours — and agents could not reach it.
  cenno now opts out of window restoration; it has no windows to restore.

## [0.7.0] — 2026-11-29

### Added

- **Agents can collect a credential without receiving it.** A new
  `input.kind: "secret"` renders a masked field with a hold-to-reveal eye and
  no microphone — a dictated key would be transcribed by a third-party speech
  service. The value is encrypted with [sops](https://github.com/getsops/sops)
  and an age key, one `0600` file per secret under `~/.cenno/secrets/`, and it
  never reaches the tool result (the agent gets a masked `sk-pro…7a2f` hint), the
  history database, the CloudKit relay, `localStorage` drafts, or text-to-speech.
  You spend it yourself: `cenno secret run openai -- python deploy.py` puts it in
  the child process's environment without passing through a shell history line
  or an argument list. `cenno secret list | formats | get | set | delete` round out
  the CLI. A live caption checks the value against 44 built-in key shapes and
  **warns without blocking** — a rotated, proxied or private-endpoint key
  legitimately does not match the published pattern. The field is held to one
  line and shrinks its type to fit, so a normal key never wraps mid-token.
  `cenno secret formats` lists the accepted ids for an agent that would
  otherwise guess.
- A secret panel on the site's live widget gallery, and a `secret` row in the
  presentation's input vocabulary.

### Fixed

- **A `.sops.yaml` in a parent directory no longer blocks storage.** sops walks
  up from `~/.cenno/secrets` and, on finding a rules file that matches nothing,
  failed with `no matching creation rules found` even though an age recipient
  was named explicitly. cenno now passes `--config /dev/null` whenever it has
  its own recipient, so the more specific instruction wins; with no recipient
  configured, `~/.sops.yaml` discovery still applies.
- `cenno secret run` no longer panics on a second variadic argument; extra
  secrets are named with `--with`.
- **Only one cenno runs at a time.** Every MCP host started at login spawned
  its own `cenno --tray` if it arrived before the first one was listening;
  the extra copies hung, then crashed hours later. A second launch now exits
  straight away, and opening cenno while it is already running (Finder,
  `open -a cenno`) shows the waiting prompt instead.

## [0.6.0] — 2026-11-11

### Added

- **Panels are colored by the agent that asks.** When an agent sends no
  `flow`, its panel takes that agent's color — Claude Code clay, Codex
  olive-gold, any other agent a stable color of its own — so you can tell
  agents apart at a glance. A `flow` the agent picks (mood, EMA, …) still
  wins. Set your own per agent in Settings → Panel colors, or as
  `agent_colors` in `~/.cenno/config.json`; changes apply to the next prompt
  without a restart. Every built-in color keeps white text readable (WCAG AA)
  and is clearly distinct from every flow color.
- **Help & About window.** A new tray item shows the running version, the
  author, links to the docs, and the acknowledgements from NOTICE.
- **Record the reopen shortcut.** Settings → Shortcut now has Record and Reset
  buttons instead of a text field: press the combination you want and it
  applies immediately — no restart. A combination another app already owns is
  reported instead of saved as a dead hotkey.

### Changed

- **Rounded panel corners.** The prompt panel now uses macOS's own window
  corners and shadow, matching whatever version of macOS you run.
- The "Default flow" setting gains a "None — use per-agent colors" option.

## [0.5.0] — 2026-11-10

### Added

- **Panels say which agent is asking.** The header shows the name the agent's
  MCP client reports when it connects (`claude-code`, `codex-mcp-client`, …)
  instead of "cenno". The name comes from the connection, not from the
  question, so one agent can't ask under another's name. `cenno ask` from the
  command line shows as "cenno".
- **Logos for well-known agents.** Claude Code and Codex get a small
  monochrome mark next to their name; marks for ChatGPT, Hermes, Qwen, Kimi,
  DeepSeek and pi are bundled and switch on once their client names are
  confirmed. Marks come from simple-icons (CC0) and lobe-icons (MIT) — see
  NOTICE.
- **History remembers who asked.** Each recorded prompt now carries the asking
  agent, and `cenno export` (JSON and CSV) includes it as `agent`. Existing
  history is upgraded in place; older entries have no agent.

- **Score one item on several dimensions.** A new `a2ui` `StepScore` scores a
  single item on up to 5 ordinal dimensions (0..max, one may lead as the
  decisive question) plus up to 3 yes/no flag chips, and answers with one JSON
  object. Done enables only once every dimension is scored — nothing silently
  defaults to 0. Several items chain through `ask_sequence`, one panel each.
  Built for the the-goal constraint diagnostic.

### Changed

- **Drag a panel by its header.** The whole header row — the agent name and
  the empty space beside it — now moves the panel; the read-aloud and ✕
  buttons still respond to a single click.
- **The `cenno` agent skill is leaner and does what its setup promises.** The
  main file is a third of its former size; setup, configuration and the `a2ui`
  widget examples moved to reference files that load only when needed. When the
  skill config turns on `log_answers`, agents now actually append each answer to
  the log file. Default timeout and color theme come only from `~/.cenno`, so
  an old skill config can no longer override them.

### Fixed

- **Builds work with Swift 6.4.** The new SwiftPM build layout moved the voice,
  relay and screen-context libraries, so every build failed to link; the build
  now finds them in either place.

## [0.4.1] — 2026-08-08

### Added

- **Panels can render a table.** An `a2ui` `Table` shows up to 4 columns and 12
  rows of plain data — plans, metrics, options — with an optional caption and
  per-column end alignment for numbers. Rows wash faintly on hover and hovering
  a column header washes the whole column, so the eye can follow one record
  across four columns without losing the line.
- **Panels can render radios and checkboxes.** `ChoicePicker` now honours
  A2UI's `displayStyle`: `"checkbox"` renders a real radio/checkbox list with
  arrow-key navigation and a single tab stop; the default stays chips, so every
  existing payload looks exactly as before.
- **Rate several things in one panel.** A new `RatingMatrix` lays out one row
  per item — either a row of numeral targets (`mode: "matrix"`) or a slider per
  item (`mode: "sliders"`) — and answers with a JSON object keyed by row value,
  e.g. `{"pace":4,"usefulness":3}`. Nothing submits until you press **Done**,
  so a three-row evaluation can actually be filled in; clicking a column numeral
  rates every row at once, and a partial answer is allowed.
- **Choose from pictures.** A new `ImageChoice` renders up to 10 image tiles in
  an adaptive grid (1–5 columns depending on the count, never leaving a lone
  tile on the last row), round selection marks for one answer and square for
  several, with an optional `fit: "contain"` for images that must not be cropped.
- **Images now say when they fail.** A failed image names the file it could not
  read and keeps its slot in the layout — a missing preview is not a missing
  option, so the tile stays selectable. Local files load through a bounded,
  extension-checked, magic-byte-checked Rust command.

### Changed

- **Images are sandboxed to `data:` URIs and local file paths.** Remote URLs are
  rejected at the boundary with an explanation, because cenno never fetches.

### Fixed

- A matrix answer keeps **every** rated row, not just the last one you touched,
  and a pre-seeded value can no longer override the rating you just gave.
- A slider range such as `min: 0, max: 1e9` is now rejected instead of hanging
  the panel while it materialises a billion numerals.

## [0.4.0] — 2026-08-06

> Includes everything staged under the never-published 0.3.2 bump.

### Added

- **Every panel now takes a free-form answer.** Choice, scale, confirm and
  custom-widget panels — and even pure notifications — render a voice-capable
  text field below their own control, so you can always ignore the agent's
  options and answer in your own words. On Mac, iPhone and Watch. The mic is
  offered on every text field, not only when the agent asked for dictation.
- **Screen context (L1a)** — cenno can read the focused window's accessibility
  snapshot and expose it to agents through a guarded MCP tool.
- **Voice-mute** — prompts can open silently (`--muted`), with an in-panel
  mute/unmute toggle; the final mute state is reported in the answer.

### Changed

- **Voice-out timing** — the panel now appears when speech actually starts,
  and stopping a voice fades it out (~200 ms) instead of cutting it off;
  stop also cancels any in-flight synthesis.
- **cenno is now pronounced the Italian way** ("CHEN-no") when read aloud.
- The **About** tab shows the live app version instead of a hard-coded one.

### Fixed

- **Sloppy agent formatting is repaired on the way in.** A body sent with
  literal `\n` / `\t` escapes rendered those two characters verbatim in the
  panel; they now become real whitespace. Windows paths and regexes
  (`C:\path`, `\d+`) are left alone.
- Tray: **"Show pending prompt"** is now truthful and functional.

- **The panel no longer times out while you're typing — and never loses your
  text.** Editing a field now holds the prompt open (the deadline is pushed far
  out on every keystroke), and after you stop you get at least a 45-second
  think-window before it can expire. The keep-alive reaches the agent side too,
  so a late answer still delivers, and in-progress text is saved as a draft as a
  safety net. Previously a prompt could close mid-edit and discard what you'd
  typed.
- **Voice-out respects live config changes.** The prompt
  panel decided whether to speak using the config loaded at app launch, so
  enabling or retuning voice-out in Settings did nothing until a restart —
  while "Test voice" (which reads fresh and skips the gate) worked, masking the
  bug. The panel now re-reads the voice config fresh for every prompt, so
  Settings changes take effect on the next prompt with no restart.

## [0.3.1] — 2026-06-23

### Fixed

- **0.3.0 would not launch ("The application "cenno" can't be opened").** The
  0.3.0 build added restricted iCloud/CloudKit entitlements for the relay, but a
  Developer-ID (non-App-Store) bundle ships no `embedded.provisionprofile` to
  authorize them, so macOS AMFI killed the app at spawn (exit 137). The iCloud
  entitlements are removed; the relay is already gated to run without them, so no
  functionality is lost on the Mac build. The release pipeline now launch-tests
  the built app and rejects restricted entitlements lacking a provisioning
  profile, so this class of brick cannot ship again.

## [0.3.0] — 2026-06-22

### Added

- **Sound-out (voice-out):** cenno can read a prompt aloud when it appears.
  Opt-in, urgency-gated, with an optional short `say` summary. Two engines —
  the fast macOS system voice and **Supertonic**, a fully on-device neural
  voice (10 styles, F1–F5 / M1–M5) that downloads and runs locally.
- **In-app settings window** (tray → "cenno settings…"): a tabbed
  Settings / Integration / About window styled after the website. Configure
  voice (engine, voice, urgency, **audio output device**, model download /
  delete), behavior (launch at login, hide from Dock), and defaults — written
  to `~/.cenno` and applied without a restart.
- **`dismiss_pending` MCP tool:** unparks pending prompts and hides the panel
  immediately, for agent-driven voice loops that capture the answer via an
  external speech-to-text.
- **Cross-device prompt routing** (second screens) and an iOS / watchOS
  companion app that surfaces prompts on the phone and Watch.

### Fixed

- **CloudKit relay no longer crashes the app** on builds without the iCloud
  entitlement: the relay is gated on the entitlement being present instead of
  trapping inside CloudKit (uncatchable from Swift).

## [0.2.0] — 2026-06-11

### Added

- `Slider` catalog control (standard `SliderApi` + `minLabel`/`maxLabel`/
  `selectAction`): continuous "how much" answers, committing on thumb
  release or Enter.
- `DateTimeInput` catalog control (standard API + `submitAction`): native
  date/time pickers for "when?" answers.
- `Image` catalog control (standard `ImageApi`): display-only visual context
  in prompts.
- In-app updates from GitHub releases via the Tauri updater, with
  **Check for updates…** in the tray menu (signature-verified; installs and
  restarts only after confirmation).
- `docs/design/CONTROLS.md`: the catalog inventory and the recipe for
  adding controls.
- Repository meta: LICENSE (Apache-2.0), NOTICE, AUTHORSHIP, SECURITY,
  CONTRIBUTING, CODE_OF_CONDUCT, CHANGELOG.

## [0.1.0] — 2026-06-10

Initial release.

- `ask_user` MCP tool: text / voice-text stub / choice / scale / confirm
  inputs, flow color themes, dot pagination, timeouts.
- Focus-preserving non-activating panel (NSPanel), suppression policy
  (pause presets, fullscreen quiet mode), tray menu, launch at login.
- Raw `a2ui` payload passthrough with boundary validation.
- Local SQLite history with JSON/CSV export (`cenno export`).
- CLI (`cenno ask`) and MCP stdio bridge (`cenno --mcp-stdio`).
