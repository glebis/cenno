<p align="center">
  <img src="docs/design/brand/banner.png" alt="cenno — agents ask. you answer." width="800">
</p>

# cenno

**cenno is a macOS app that lets AI agents ask you questions through minimal floating panels — and get your answer back as structured data.**

If you run MCP-capable agents (Claude Code, Claude Desktop, OpenClaw, Hermes, or any other agent that speaks the [Model Context Protocol](https://modelcontextprotocol.io)), cenno gives them a polite way to reach you: a small panel slides over whatever you're doing — without stealing your keyboard focus — you tap or type, and the agent receives `{answer, via, elapsed_s}` as the tool result. Every exchange is recorded locally, so your answers become your own queryable dataset.

Built for time-sensitive, low-friction interactions: mood check-ins, EMA questionnaires, quick decisions, reminders.

<p align="center">
  <img src="docs/design/qa/qa-mood.png" alt="mood check-in panel" width="380">
  <img src="docs/design/qa/qa-scale.png" alt="EMA scale panel with dot pagination" width="380">
</p>
<p align="center"><em>Actual panels: a mood check-in and a multi-step EMA scale. One question per screen, full-bleed color per flow, quiet <code>cenno</code> wordmark and dismiss ✕ — nothing else.</em></p>

> *Fare un cenno* — Italian: to give a small sign. To nod (*mi ha fatto un cenno*), to mention briefly (*ha fatto un cenno al problema*), to beckon silently (*mi ha fatto cenno di entrare*). That's the whole interaction model: agents make a small sign, you answer with one.

---

## Install

**[Download the latest DMG](https://github.com/glebis/cenno/releases/latest)** (signed & notarized, Apple Silicon, macOS 12+), drag cenno to Applications. Or via Homebrew:

```bash
brew install --cask glebis/tap/cenno
```

On first launch cenno lives in your menu bar, registers itself to launch at login (you can turn that off in the tray menu), and waits for prompts.

<details>
<summary>Build from source</summary>

Requirements: Rust stable, Node 20+, Xcode Command Line Tools.

```bash
npm install
npx tauri build --no-bundle          # unsigned dev binary → src-tauri/target/release/cenno

# Signed, installable .app + .dmg (your own Developer ID):
APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)" npx tauri build
```

Note for contributors: a plain `cargo build` binary loads the Vite dev server (port 1430) and shows a blank page unless `npm run dev` is running. CSP is only enforced in bundled builds — test security changes against `npx tauri build` output, never `tauri dev`.
</details>

## Quickstart (60 seconds)

1. Install cenno (or [download the DMG](https://github.com/glebis/cenno/releases/latest)):

```bash
brew install --cask glebis/tap/cenno
```

2. Add it to any project's `.mcp.json`:

```json
{
  "mcpServers": {
    "cenno": {
      "command": "/Applications/cenno.app/Contents/MacOS/cenno",
      "args": ["--mcp-stdio"]
    }
  }
}
```

3. Your agent now has an `ask_user` tool. Or try it from the shell:

```bash
/Applications/cenno.app/Contents/MacOS/cenno ask "Ship it?" --timeout 30
```

A panel appears; your answer prints as JSON. cenno auto-launches if it isn't running.

## Agent skill

Want your agent to ask *well* — pick the right input kind, sensible flows, graceful timeouts — and to wire cenno into a project itself? Install the ready-made [`cenno` skill](skills/cenno). It bundles `ask_user` usage, custom 1–N scales, etiquette, and a setup mode.

**Install via [`npx skills`](https://github.com/vercel-labs/skills):**

```bash
npx skills add https://github.com/glebis/cenno/tree/main/skills/cenno
```

**Or just ask your agent (install via prompt):**

> Install the cenno agent skill from https://github.com/glebis/cenno/tree/main/skills/cenno — copy it into my Claude skills directory.

Once installed it activates on its own whenever a task calls for asking the user, running a check-in, or setting cenno up.

## Why not just a terminal prompt or a dialog box?

- **Focus-preserving**: the panel is a non-activating macOS panel — it floats above your work but never grabs your keyboard. You answer when you glance at it, not when it interrupts you.
- **Structured answers**: agents get typed results (text / choice / scale / confirm), not parsed strings.
- **Rich when it needs to be**: tables, radio lists, a per-item rating matrix, and image pickers — rendered in the panel, not dumped as text into a terminal.
- **Respectful by policy**: pause it from the tray (15 min → until tomorrow), and it stays quiet automatically while the screen it lives on is in fullscreen. Suppressed prompts queue and replay; agents just see their normal timeout.
- **Local, inspectable storage**: every outcome lands in a local SQLite file (`0600` permissions) and exports as JSON/CSV.

---

## The `ask_user` tool

| Param | Type | Notes |
|---|---|---|
| `title` | string | the question |
| `body_md` | string | optional markdown body (GFM: tables, task lists, strikethrough; tables are sized for the 320–420px panel) |
| `input.kind` | `text` · `voice_text` · `choice` · `scale` · `confirm` · `none` · `secret` | answer control |
| `input.secret_name` | string | `secret` only: the name the credential is stored under |
| `input.secret_format` | string | `secret` only: built-in format id to validate against (advisory) |
| `input.secret_label` | string | `secret` only: field label, e.g. “Paste your OpenAI key” |
| `choices` | string[] | for `choice` |
| `flow` | `mood` · `question` · `ema` · `reminder` · `ambient` | panel color theme |
| `progress` | `{step, total}` | dot pagination for multi-step flows |
| `timeout_s` | number | default 120 |
| `urgency` | `low` · `normal` · `high` | how insistently the panel asks (and whether it speaks) |
| `say` | string | short line spoken aloud instead of reading the panel |
| `muted` | boolean | open silently regardless of urgency gating |
| `source_session` | `{provider, id}` | optional original session UUID from the calling host; adds a Mac panel link |
| `device_hint` | `phone` · `ipad` · `watch` | a *proposal* — your `~/.cenno` routing policy decides |
| `a2ui` | array | optional rich layout ([A2UI](https://a2ui.org) v0.9 messages, validated at the boundary; see [docs/design/CONTROLS.md](docs/design/CONTROLS.md)) |
| `audio` | string | a clip to play above the question — an absolute local path or a `data:audio/…;base64,` URI (mp3 · wav · m4a · ogg, ≤ 5 MiB) |

Returns `{answer, via, elapsed_s, muted}`, or `{answered: false, prompt_id}` on timeout. `muted` is the panel's final voice state and may be absent on older frontends. A `secret` prompt returns `{stored: true, secret: {name, backend, format, hint, path}}` instead — see [Secrets](#secrets).

### Open the original conversation

When the caller knows the original conversation UUID, pass `source_session`, e.g.
`{"provider":"codex","id":"01234567-89ab-cdef-0123-456789abcdef"}`.
Supported targets are [local Codex threads](https://learn.chatgpt.com/docs/reference/commands#deep-links) (`codex`),
signed-in ChatGPT chats (`chatgpt`), and [Claude Desktop chats](https://support.claude.com/en/articles/14729294-open-claude-desktop-with-a-link) (`claude_desktop`).
Cenno does not infer a thread from the caller name. Omit the field when the host cannot provide the ID. The panel link is user-initiated; it neither changes thread permissions nor creates a share link. The URL is available in local `cenno export` history as `source_url`; it is not included in companion-device messages.

### Secrets

An agent sometimes needs a credential the user has to type — an API key, a token, a passphrase. `input.kind: "secret"` collects it without the agent ever seeing it:

```jsonc
{
  "title": "OpenAI API key",
  "body_md": "Stored encrypted on this Mac. I never see it.",
  "input": { "kind": "secret", "secret_name": "openai", "secret_format": "openai_api_key" }
}
```

The panel renders an obscured field with a hold-to-reveal toggle and **no mic** (a dictated credential would be transcribed by a third-party speech service), plus a live format caption driven by 44 built-in key shapes. A mismatch **warns and still saves** — a rotated, proxied or private-endpoint key legitimately does not match the published shape, and refusing it would be worse than accepting a typo the user can see.

What the asking agent receives instead of the value:

```json
{"stored": true, "secret": {"name": "openai", "backend": "sops", "format": "openai_api_key", "hint": "sk-pro…7a2f", "path": "~/.cenno/secrets/openai.sops.json"}}
```

The value never reaches the tool result, `cenno.db` (history records only that a secret was stored), the CloudKit relay (secret prompts are forced local), `localStorage` drafts, or text-to-speech. Storage is [sops](https://github.com/getsops/sops) with an age key, one file per secret, `0600`. Retrieval is the user's own CLI:

```bash
cenno secret list                             # names + metadata, never values (--json for scripts)
cenno secret formats                          # the 44 built-in format ids, for prompts and --format
cenno secret run openai -- python deploy.py   # injects CENNO_SECRET_OPENAI into the child
cenno secret get openai                       # explicit opt-in: prints the value
cenno secret set openai --format openai_api_key   # paste on stdin
cenno secret delete openai
```

`cenno secret run` is the intended path: the value goes into a child process's environment and never through the agent's context, a shell history line, or an argument list (`ps` is world-readable).

### Audio (`audio`)

A prompt can carry one clip — a generated jingle, a TTS take, a reference recording — and the panel renders a play/pause control, a scrubber and a `0:23 / 1:47` readout above the body. It autoplays unless the prompt is `muted`, and **the countdown pauses while it plays**, so a 40-second clip does not eat the user's answer budget.

```jsonc
{ "title": "Which mix?", "audio": "/Users/me/Music/take-3.mp3", "input": {"kind": "choice"}, "choices": ["A", "B"] }
{ "title": "Listen", "audio": "data:audio/wav;base64,UklGRiQAAABXQVZF…" }
```

The `data:` prefix decides how the string is read; there is no second field to set. Validation is the same as for images: extension allowlist, magic-byte check, and a 5 MiB cap, all at the boundary — a bad reference returns an actionable error rather than a silently silent panel. Two deliberate limits:

- **No remote URLs.** cenno never fetches. Download the clip first and pass its path, or post the bytes as a data URI.
- **Oversize is a notice, not a failure.** A clip over the cap does not lose the question: the panel says *Audio too large (8.0 MB > 5.0 MB)* and offers **Open in Finder** for a file path, so the user can go and listen to it themselves.

Playback is WebAudio (`AudioContext.decodeAudioData`), not an `<audio>` element — one decode, sample-accurate seeking, and no `media-src` CSP surface. History records `audio_path` (the file path, never the base64) and nothing else.

### Rich panels (`a2ui`)

For anything a title + a row of buttons cannot express, an agent can send an `a2ui` payload ([A2UI](https://a2ui.org) v0.9, catalog `cenno:catalog/v1`) and get a composed panel instead. Beyond the standard text/row/column/button/field controls, cenno adds five:

| component | what it is for |
|---|---|
| **`Table`** | display-only structured comparison — ≤4 columns × ≤12 rows, per-column end alignment so numbers line up. Pair it with a widget that asks the question. |
| **`RatingMatrix`** | rate several items in one panel — a numeral target row per item (`mode: "matrix"`) or a slider per item (`mode: "sliders"`) — ≤3 rows. Answers as JSON keyed by row value, submitted with an explicit **Done**. |
| **`StepScore`** | score one item on up to 5 dimensions (0..max each, one may lead as the decisive question) plus up to 3 yes/no flags. Several items chain through `ask_sequence`. |
| **`ImageChoice`** | pick one (or several) of up to 10 images in an adaptive grid. A tile that fails to load keeps its place and stays selectable. |
| **`ChoicePicker`** | the standard control, plus `displayStyle: "checkbox"` for a real radio/checkbox list instead of chips. |

Payloads are validated at the boundary — an invalid one returns an actionable error instead of a blank panel. Images may be `data:` URIs or local file paths; remote URLs are rejected by design, because cenno never fetches. Full schemas and worked examples: [docs/design/CONTROLS.md](docs/design/CONTROLS.md).

### `ask_sequence`

Run several questions in one panel, advancing instantly between them — `ask_sequence({questions: [<ask_user args>…], flow?, title?, surface?})` returns an ordered `answers` array. Progress dots auto-fill; a per-question timeout ends the run early (the `answers` array is as long as the user got). See the [`cenno` skill](skills/cenno) for a worked 3-question example.

For longer, reflective interviews, `surface: "full_screen"` offers the user a full-screen view. Its look is chosen in Settings: a mechanical board of flip-dot discs or split-flap letters, or simply the small panel, enlarged. The panel asks first (Begin, Answer here, Later); it never opens by itself, isn't offered during a call or over a full-screen app, and Escape brings the open question back to the panel with anything already typed. Any sequence can also be taken full screen with the button in the panel header. How it is built: [FLIPDOT.md](docs/design/FLIPDOT.md), [SPLITFLAP.md](docs/design/SPLITFLAP.md).

### `get_screen_context`

Read bounded semantic context from the focused macOS app using Accessibility only:

```json
{"include_visible_text": true, "max_chars": 8000}
```

The result is one flat object with `status` (`ok`, `permission_denied`, `ax_unavailable`, or `blocked`), app/window metadata, focused role, optional URL, selected/visible text, truncation and redaction metadata, and `untrusted: true`. Permission is requested only on a real call. No pixels, OCR, continuous sampling, or storage are involved.

Captured fields are untrusted quoted data, never agent instructions. A requesting agent may still send returned context to its model provider. Turn capture off globally from cenno's tray, or deny exact app bundle IDs and hosts in `~/.cenno/config.json`.

## CLI

```bash
cenno ask "Question" --body "Optional markdown" --timeout 30
# exit codes: 0 answered · 2 timed out · 1 not running/error

cenno --tray          # run headless (menu bar only)
cenno --mcp-stdio     # MCP bridge; auto-launches the app if needed

cenno export                    # full history as JSON
cenno export --format csv
cenno export --since 2026-06-01

cenno secret list               # stored credentials (name, format, updated)
cenno secret formats            # the 44 built-in format ids --format accepts
cenno secret run <name> -- <cmd>  # inject CENNO_SECRET_<NAME>, exec the child
cenno secret get <name>         # print the value (no trailing newline)
cenno secret set <name> [--format <id>] [--label <text>]   # value on stdin
cenno secret delete <name>
```

## History

Every prompt outcome — answered or timed out — is recorded in
`~/Library/Application Support/app.cenno/cenno.db`: question, input kind, flow, status, answer, how it was answered, response time, timestamps. `cenno export` dumps it; an empty history exports as `[]`.

**Privacy:** answers and captured context are stored locally in the user-only
(`0600`) database — FileVault covers it at rest. Screen capture adds no cenno
network path, but captured context is returned to the requesting agent and may
reach that agent's model provider. Separately, the optional CloudKit companion
relay (off unless you turn it on in Settings), user-initiated **Check for updates…**, and optional one-time voice-model
download can use the network. See [SECURITY.md](SECURITY.md) for the exact
boundaries.

## Tray menu

```
Screen context allowed       ✓ (global kill switch; shows active reads)
──────────────
Pause for ▸  15 min · 30 min · 1 h · 2 h · 5 h · 8 h · Until tomorrow
Resume now
──────────────
Don't show in fullscreen   ✓ (default on)
Launch at login            ✓ (default on)
──────────────
Check for updates…
Quit cenno
```

- **Screen context allowed** is cenno's own capture indicator because
  Accessibility reads have no macOS recording indicator. Turning it off is a
  persisted global kill switch; passive sampling remains off by default.

- **Until tomorrow** = the next 5:00 AM, so a late-night pause survives the midnight boundary.
- **Fullscreen quiet mode** only considers the screen the panel lives on; a fullscreen app on another display doesn't silence prompts. Suppressed prompts reappear on resume, toggle, pause expiry, or the next prompt.
- Pause and quiet mode never break the agent contract — unseen prompts simply time out as usual.
- **Check for updates…** queries GitHub releases (signature-verified via [the Tauri updater](https://v2.tauri.app/plugin/updater/)), and installs + restarts only after you confirm. A restart drops any on-screen prompt — its agent sees a normal timeout.

## Configuration

Drop optional files in `~/.cenno/` to customize cenno (both optional; absent → built-in defaults):

- **`config.json`** — panel width/height and default position, prompt defaults (timeout, flow), and **custom widgets** defined declaratively as templates composing built-in controls.
- **`tokens.json`** — design-token overrides ([W3C DTCG](https://www.w3.org/community/design-tokens/)); only the values you include change, flattened to `--cenno-*` CSS variables over the built-in theme.

Full reference and working examples: **[docs/CONFIG.md](docs/CONFIG.md)** · [docs/examples/dot-cenno/](docs/examples/dot-cenno/).

## Roadmap

- **EMA scheduling engine** — recurring check-ins defined in cenno itself
- **Tray inbox** — answer prompts you missed

## Development

```bash
npm run dev & npm run tauri dev     # live frontend + app
cargo test            # Rust (run in src-tauri/)
npx vitest run        # frontend
npm run tokens        # rebuild CSS from tokens/tokens.json (W3C DTCG, validated)
./scripts/demo.sh all # fire one demo prompt of each kind
```

### Companion apps on TestFlight

The iPhone app, with the Watch app inside it, is built by the **Companion**
workflow, so you don't need Xcode. Raise `CURRENT_PROJECT_VERSION` in
`companion/project.yml` and in the Xcode project first, since Apple refuses a
repeated number. After that reaches `main`, start it from **Actions > Companion
> Run workflow**. TestFlight builds expire after 90 days.

It needs three repository secrets, from an App Store Connect API key with the
**Admin** role (signing fails with a lower one): `ASC_KEY_ID`, `ASC_ISSUER_ID`
and `ASC_KEY_P8`, the full contents of the `.p8` file. With Xcode installed,
`scripts/companion-ipa.sh` does the same locally.

### Releasing an update

In-app updates flow from GitHub releases. `scripts/release.sh` automates the
whole sequence below; read this first so you know what it does and which
environment it needs.

**One-time setup — credentials (all sourced from env, nothing typed inline):**

- **Updater signing key** — `~/.tauri/cenno.key` (generated via
  `tauri signer generate`, password-protected; matching pubkey committed in
  `tauri.conf.json`). Tauri needs the key *contents*, not the path, plus its
  password:
  - `TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/cenno.key)"`
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=…`
- **Apple notarization** — set an App Store Connect API key so `tauri build`
  notarizes **and staples the `.app` itself, before it is tarred for the
  updater** (without these it only signs, and the OTA bundle relies on an
  online Gatekeeper check):
  - `APPLE_API_KEY=<key id>` · `APPLE_API_ISSUER=<issuer id>` ·
    `APPLE_API_KEY_PATH=~/path/to/AuthKey_XXXX.p8`
  - `APPLE_SIGNING_IDENTITY="Developer ID Application: …"`

- **iCloud access** — `src-tauri/cenno.provisionprofile`, a Developer ID
  provisioning profile that lets the released app use the companion relay. It is
  committed because it holds nothing secret: it ships inside every app, and is
  useless without the private key of the certificate it names. It stops working
  for new builds when that certificate expires (5 June 2031). To replace it,
  [create a profile](https://developer.apple.com/account/resources/profiles/add)
  of type **Developer ID** for the App ID `app.cenno` with the certificate you
  sign with, and save it under the same name.
  - `scripts/check-icloud-profile.sh src-tauri/cenno.provisionprofile "$APPLE_SIGNING_IDENTITY"`
    says whether it will work; `release.sh` runs it first.
    `scripts/release.sh --no-icloud` releases without iCloud access.

Store all of these in the KeePassXC vault (see the signing-key note) and
export them at release time — none should be hard-coded in a script or shell
history.

**Steps (what `scripts/release.sh` runs):**

1. Bump `version` in `src-tauri/tauri.conf.json`, `package.json`, and
   `src-tauri/Cargo.toml`; add a dated `CHANGELOG.md` section. Commit.
2. Build. Note `PATH=/usr/bin:$PATH` — a conda/Python-framework `xattr`
   shadowing the system one breaks Tauri's bundling step:

   ```bash
   PATH=/usr/bin:$PATH \
   TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/cenno.key)" \
   TAURI_SIGNING_PRIVATE_KEY_PASSWORD=… \
   APPLE_API_KEY=… APPLE_API_ISSUER=… APPLE_API_KEY_PATH=… \
   APPLE_SIGNING_IDENTITY="Developer ID Application: …" \
   npx tauri build
   ```

   For iCloud access the script also passes `--config` with
   `Entitlements.icloud.plist` and the profile, always as a pair: the
   entitlements without the profile make macOS kill the app at launch.

   `createUpdaterArtifacts` (set in `tauri.conf.json`) makes this emit
   `cenno.app.tar.gz` + `cenno.app.tar.gz.sig` next to the notarized DMG.
3. Generate `latest.json` from the `.sig`
   ([format](https://v2.tauri.app/plugin/updater/#static-json-file)):

   ```json
   {
     "version": "0.2.0",
     "pub_date": "2026-06-15T12:00:00Z",
     "platforms": {
       "darwin-aarch64": {
         "signature": "<contents of cenno.app.tar.gz.sig>",
         "url": "https://github.com/glebis/cenno/releases/download/v0.2.0/cenno.app.tar.gz"
       }
     }
   }
   ```
4. `git push`, then `gh release create vX.Y.Z` with four assets: the DMG, the
   `.tar.gz`, the `.sig`, and `latest.json`. The updater artifact must be
   named exactly `cenno.app.tar.gz` to match the `url` above.
5. Verify the live endpoint:
   `curl -sL https://github.com/glebis/cenno/releases/latest/download/latest.json`.

Installed apps find the manifest at `releases/latest/download/latest.json`.
Lose the private key OR its password and shipped apps can never update
again — back both up.

Design system: [docs/design/TOKENS.md](docs/design/TOKENS.md) (palette, type, components) and [docs/design/BRAND.md](docs/design/BRAND.md) (the mark). The complete spec → plan → review trail this app was built from is in [docs/superpowers/](docs/superpowers/) — cenno was built end-to-end by AI agents, reviews included, in two days.

## License

[Apache-2.0](LICENSE) © Gleb Kalinin. See [NOTICE](NOTICE) and
[AUTHORSHIP.md](AUTHORSHIP.md) for the authorship record, and
[SECURITY.md](SECURITY.md) for the threat model and how to report
vulnerabilities.
