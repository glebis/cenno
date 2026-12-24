# AGENTS.md

Guidance for AI agents (and humans) working on this codebase.

## What this is

cenno is a macOS menu-bar app (Tauri 2: Rust backend + React/TypeScript frontend) that lets MCP-capable AI agents ask the user questions through small, non-activating floating panels. The agent calls an `ask_user` MCP tool, a panel slides in without stealing keyboard focus, and the answer comes back as structured data (`{answer, via, elapsed_s}`). Every exchange is recorded in a local SQLite database. See [README.md](README.md) for the user-facing story.

## Structure

```
src/                    React frontend (panels)
  PromptPanel.tsx       the floating panel UI
  a2ui/                 A2UI v0.9 rich-layout rendering
  styles/               CSS generated from tokens — do not edit by hand
src-tauri/src/          Rust backend
  mcp.rs                MCP server (ask_user tool, stdio bridge)
  protocol.rs           prompt/answer types shared across the boundary
  bridge.rs             frontend <-> backend wiring
  answer_context.rs     opt-in readings saved with each answer (local history only)
  db.rs                 SQLite history (~/Library/Application Support/app.cenno/cenno.db)
  tray.rs               menu-bar UI, pause/quiet-mode policy
  suppress.rs           fullscreen detection, prompt queueing/replay
  cli.rs                `cenno ask`, `cenno export`, `cenno secret …`, `--tray`, `--mcp-stdio`
  secret.rs             sops+age credential store (~/.cenno/secrets/<name>.sops.json, 0600)
  secret_formats.rs     built-in API-key/token shape catalogue (Rust regex + JS RegExp compatible)
  updater.rs            GitHub-releases updater (user-initiated only)
  a2ui_guard.rs         A2UI payload validation at the boundary
  image.rs              bounded local-image loader → data: URI (extension + magic-byte checked)
tokens/tokens.json      W3C DTCG design tokens — single source of truth for styling
docs/design/            TOKENS.md (design system), CONTROLS.md (A2UI catalog), BRAND.md (the mark)
docs/superpowers/       spec → plan → review trail the app was built from
skills/cenno/           agent skill teaching ask_user etiquette + setup
scripts/                smoke.sh, demo.sh (fire test prompts), visual-qa.sh
```

## Build & test

Requirements: Rust stable, Node 20+, Xcode Command Line Tools.

```bash
npm install
npm run dev & npm run tauri dev     # live frontend + app for development

cargo test                          # Rust tests (run inside src-tauri/)
npx vitest run                      # frontend tests
npm run typecheck:tests             # typecheck the test suite
npm run tokens                      # rebuild CSS from tokens/tokens.json (validates first)

npx tauri build --no-bundle         # unsigned release binary → src-tauri/target/release/cenno
./scripts/demo.sh all               # fire one demo prompt of each kind against a running app
```

### Gotchas

- A plain `cargo build` binary loads the Vite dev server (port 1430) and shows a blank page unless `npm run dev` is running.
- `npx tauri build` fails at bundling with `failed to run xattr` when a conda/python `xattr` shadows the system one — prefix the build with `PATH="/usr/bin:$PATH"`.
- "Panel doesn't appear" during manual testing is usually fullscreen quiet mode working as designed (stderr says `suppressed (paused or fullscreen) — queued for replay`), not a bug.
- CSP is only enforced in bundled builds — test security changes against `npx tauri build` output, never `tauri dev`.
- Never edit generated CSS in `src/styles/` directly; change `tokens/tokens.json` and run `npm run tokens`.
- The app's data is the user's: `cenno.db` is `0600`, local-only. Don't add network calls — the only permitted network access is the user-initiated updater (and a one-time SpeechTranscriber model download for voice).
- `voice.rs` bridges a Swift package (`swift/`, SpeechTranscriber) via swift-rs. `cargo test`/`cargo run` need the system Swift runtime on the loader path; build.rs bakes an `-rpath /usr/lib/swift` so they work without a `DYLD_*` env (which macOS strips).
- External config lives in `~/.cenno/` (`config.json` + `tokens.json`); loader is `config.rs`, applied in `lib.rs` setup and exposed to the webview via `get_user_config`/`get_user_tokens` (frontend: `src/userConfig.ts`). See [docs/CONFIG.md](docs/CONFIG.md).

## Releasing

Full steps in [README.md → Releasing an update](README.md#releasing-an-update): bump versions in `src-tauri/tauri.conf.json` + `package.json`, build signed with the updater key, publish the DMG + `cenno.app.tar.gz` + `.sig` + `latest.json` on the GitHub release.

The Homebrew cask (`version` + DMG `sha256` in [`glebis/homebrew-tap`](https://github.com/glebis/homebrew-tap) `Casks/cenno.rb`) is bumped automatically by `scripts/release.sh` — it was forgotten by hand for two releases running. Set `SKIP_CASK_BUMP=1` to opt out; if the step warns, bump it manually.

## Conventions

- Bundle identifier is `app.cenno`; keep paths user-agnostic (no hardcoded home directories).
- Validate everything that crosses the agent boundary (see `a2ui_guard.rs`, `protocol.rs`) — prompts are untrusted input.
- **A credential value must never reach an agent.** `input.kind: "secret"` resolves its prompt through `registry.resolve_secret` (a receipt with only a hint), never `resolve` (an answer string). If you add a code path that handles `AskResponse`, handle `SecretStored` too — and keep it out of the relay, the DB `answer` column, `localStorage` drafts, and TTS. `src-tauri/src/mcp.rs` `validate_secret_request` and `src-tauri/src/a2ui_guard.rs` (obscured TextField rejection) are the boundary gates; both have tests.
- `secret_formats.rs` patterns must compile in **both** the Rust `regex` crate and JS `RegExp` — the same string drives the backend and the panel's live caption. Write to the narrower (Rust) dialect: no lookaround, no backreferences, no `(?s)` (use `[\s\S]`), no `\A` (use `^`). `cargo test` covers compilation; do not hand-translate patterns into the frontend.
- [SECURITY.md](SECURITY.md) has the threat model; [AUTHORSHIP.md](AUTHORSHIP.md) records authorship.

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:7510c1e2 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/SYNC_CONCEPTS.md for details and anti-patterns.

## Session Completion

**When ending a work session**, you MUST complete ALL steps below. Work is NOT complete until `git push` succeeds.

**MANDATORY WORKFLOW:**

1. **File issues for remaining work** - Create issues for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **PUSH TO REMOTE** - This is MANDATORY:
   ```bash
   git pull --rebase
   git push
   git status  # MUST show "up to date with origin"
   ```
5. **Clean up** - Clear stashes, prune remote branches
6. **Verify** - All changes committed AND pushed
7. **Hand off** - Provide context for next session

**CRITICAL RULES:**
- Work is NOT complete until `git push` succeeds
- NEVER stop before pushing - that leaves work stranded locally
- NEVER say "ready to push when you are" - YOU must push
- If push fails, resolve and retry until it succeeds
<!-- END BEADS INTEGRATION -->
