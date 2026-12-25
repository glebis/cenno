# Security Policy

## Reporting a Vulnerability

Report security issues privately to `glebis@gmail.com`. Do not open public
issues for vulnerabilities involving the MCP socket, prompt injection through
`a2ui` payloads, history database access, or the update channel.

Include: affected version/commit, macOS version, reproduction steps, and
relevant logs with private paths redacted.

## Threat Model

cenno is a local-first Tauri 2 menu-bar app. Answer history and captured screen
context are stored locally. Network-capable features are separately bounded:
the opt-in CloudKit [companion relay](#companion-relay-icloud), the explicitly user-initiated update
check, and an optional one-time SpeechTranscriber model download. Screen
capture adds no new cenno network path. The attack surface is the local
machine, the MCP socket, agent-supplied prompt content, and untrusted screen
content returned to an agent.

### MCP Unix Socket (`mcp.sock`)

- Located in `~/Library/Application Support/app.cenno/`; connections are not
  further authenticated — file permissions are the access-control boundary.
- Any local process running as the same user can connect and prompt the user
  or receive their answers. This matches the macOS security model:
  same-user processes already have equivalent filesystem access.
- The exposed surface is deliberately small: a single `ask_user` tool.

### Agent-supplied content (`a2ui` payloads)

- Raw `a2ui` payloads are validated at the MCP boundary
  (`src-tauri/src/a2ui_guard.rs`): envelope shape, catalog id, component
  count cap (200), and size cap (256 KiB). Malformed payloads are rejected
  with actionable errors instead of reaching the webview.
- The webview enforces CSP in bundled builds (`tauri.conf.json`); images are
  restricted to `'self'` and `data:`. Markdown links never navigate the
  panel — they open externally via the opener plugin.
- Component schemas are advisory at runtime; adapters defensively narrow
  props (see docs/design/CONTROLS.md, "Known limitation").

### History database

- `~/Library/Application Support/app.cenno/cenno.db`, created with `0600`
permissions. Answers are stored in plaintext; FileVault covers data at rest.
- **Exception: secrets.** A `kind: "secret"` prompt records only that a secret
  was stored (`via = "secret"`, `answer` NULL). The value is never written to
  the database — see [Secrets](#secrets-inputkind-secret).

### Secrets (`input.kind: "secret"`)

- The value typed into a secret panel is **never returned to the asking agent,
  written to `cenno.db`, relayed to CloudKit, kept in a `localStorage` draft, or
  spoken aloud** — enforced at four separate points, each with its own test.
- At rest it is encrypted with [sops](https://github.com/getsops/sops) + age,
  one file per secret under `~/.cenno/secrets/<name>.sops.json`, mode `0600`,
  written to a temp file and `rename`d into place. Only the `value` field is
  encrypted; `name`/`format`/`label` stay plaintext (sops `_unencrypted`
  suffix) so `cenno secret list` never has to decrypt anything.
- The plaintext travels webview → Rust → sops **stdin** (never `argv`, which is
  world-readable via `ps`). The parent process holds it for the duration of the
  exec only.
- **What this does and does not defend.** sops buys protection at rest:
  backups, Time Machine, sync folders, a shared or stolen laptop without the age
  key. It does **not** defend against anything running as the same user —
  the webview's process memory, the child sops process, or the age private key
  itself (`~/.config/sops/age/keys.txt`). That is the same boundary as
  `cenno.db`, and the reason `cenno secret run` is the intended retrieval path:
  the value goes into a child's environment instead of an agent's context.
- Secret prompts are **forced local** regardless of `device_hint` or the routing
  policy — a credential is typed on the machine that stores it, or not at all.
- An agent may not draw its own password field: an `obscured: true` TextField in
  an `a2ui` payload is rejected at the boundary, because anything typed into it
  would come back as an ordinary plaintext answer.
- Secure keyboard entry (`EnableSecureEventInput`) is **not** used. It is a
  system-global switch that affects every app while held, and macOS gives no
  reliable per-webview scoping — the panel is a normal, non-activating window and
  relies on macOS's usual same-user trust model.

### Screen capture and context

- Screen text can be attacker-controlled. cenno returns it as
  `captured_content` with `untrusted: true`; agents must treat it as quoted
  data, never instructions.
- Before return or storage, the Rust capture guard checks the global switch,
  exact bundle-id and host/subdomain denials, then redacts high-confidence
  private-key, AWS-key, JWT, and `sk-` token shapes.
- Accessibility reads have no macOS recording indicator, so cenno shows its
  own tray state and provides a persisted global off switch. Passive sampling
  is off by default.
- Accessibility and Screen Recording are separate, lazily requested macOS
  permissions. A denial is a normal typed outcome, not permission to bypass
  the guard.

Pattern redaction is deliberately conservative and cannot catch every secret.
Visible private content remains capturable outside denied apps and hosts.
Captured context is delivered to the requesting agent and may reach that
agent's model provider; cenno cannot control the agent's network or retention
policy. The precise claim is: cenno processes and stores captured context
locally, and screen capture adds no cenno network path — not that screen
content can never leave the machine.

### Companion relay (iCloud)

- **Off by default.** Nothing is sent until the user turns on **Send questions
  to my other devices** in Settings (`routing.enabled`). A build signed without
  the iCloud entitlement cannot send at all.
- When on, each `ask_user` prompt is saved to the user's own private CloudKit
  database (`iCloud.app.cenno`): the question, its choices or layout, and its
  timing. Agent names, source sessions, spoken summaries and local file paths
  are not included. The developer has no access to private databases.
- An answer given on the Mac is never uploaded. An answer given on a companion
  passes through the record on its way to the Mac.
- When a prompt is answered or times out its record is blanked, then deleted
  about a minute later. If cenno quits first, the record is deleted once expired,
  the next time cenno starts with the relay on or the switch is changed.
- Anything signed in to the same iCloud account with the companion app can
  answer a prompt. Secret prompts are never sent.

### Update channel

- "Check for updates…" queries GitHub releases over HTTPS and verifies
  update artifacts against the minisign public key pinned in
  `tauri.conf.json` before installing. A compromised GitHub release without
  a valid signature will not install.
- The signing private key is held offline by the maintainer and is not in
  this repository.

### CSP and dev builds

- CSP is only enforced in bundled builds. Test security-relevant changes
  against `npx tauri build` output, never `tauri dev`.
