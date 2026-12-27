# External configuration — `~/.cenno`

cenno reads two optional files from `~/.cenno/` at launch. Both are
hot-droppable and entirely optional — with neither present, the built-in
defaults apply. A malformed file is ignored (logged, never fatal). Changes
take effect on the next launch, except `routing` changed in Settings, which
applies from the next question.

```
~/.cenno/
  config.json    panel geometry/position · prompt defaults · custom widgets
  tokens.json    design-token overrides (W3C DTCG)
```

Working examples: [`docs/examples/dot-cenno/`](examples/dot-cenno/).

## `config.json`

```jsonc
{
  "panel": {
    "width": 460,                 // logical points (built-in 420; clamped 240–1200)
    "min_height": 240,            // content-driven floor (built-in 240)
    "max_height": 620,            // content-driven ceiling (built-in 560)
    "position": { "anchor": "top-right", "margin": 24 }
  },
  "defaults": {
    "timeout_s": 90,              // when an agent omits timeout_s (built-in 120)
    "flow": "ema"                 // when an agent omits flow (mood|question|ema|reminder|ambient)
  },
  "agent_colors": {               // per-agent panel colors (hex only)
    "claude-code": "#A8482B",
    "codex": "#6E5A12"
  },
  "capture": {
    "enabled": true,              // global screen-context kill switch
    "passive_sampling": false,    // opt-in; on-demand reads still allowed
    "denylist_bundles": ["com.example.SecretApp"],
    "denylist_hosts": ["private.example"],
    "redaction": true
  },
  "routing": {
    "enabled": false,             // send questions to the companion app through iCloud
    "iphone": "fallback",         // off | fallback (after grace_s) | mirror (right away)
    "ipad": "off",
    "watch": "off",
    "grace_s": 20,                // how long "fallback" devices wait
    "allow_agent_hint": true      // let an agent narrow a prompt to one of these devices
  },
  "secrets": {
    "dir": "~/.cenno/secrets",     // where <name>.sops.json files live
    "age_recipient": null,         // explicit age1… recipient; else SOPS_AGE_RECIPIENTS, else ~/.config/sops/age/keys.txt
    "sops_binary": null            // override; default resolves sops from PATH, then Homebrew/MacPorts/Nix dirs
  },
  "board": {
    "full_screen": "suggested",    // which question runs are offered full screen: suggested (by the agent) | every | never
    "hold_when_busy": true,        // no such offer during a call or over a full-screen app
    "style": "flip-dot",           // flip-dot | split-flap | plain (no board: the small panel, enlarged)
    "panel": false,                // show questions on the board in the small panel too
    "scheme": "classic",           // classic | signal | amber | phosphor | rail | paper
    "sound": "off",                // clatter of the board: off | full-screen | everywhere (small panel too)
    "volume": 0.5                  // loudness of the clatter, 0 to 1
  },
  "widgets": { /* see below */ }
}
```

`routing` needs a build with iCloud access (Settings says when it is missing)
and the Cenno Companion app on the same iCloud account. Until `enabled` is true
the other keys do nothing. `ask_sequence` questions and secrets stay on the Mac.

Bundle identifiers are exact, case-sensitive matches. A denied host also
denies its subdomains (`private.example` blocks `mail.private.example`) but not
lookalikes such as `notprivate.example`. Built-in password-manager and Keychain
bundle identifiers are always denied. Capture and high-confidence secret
redaction default on; passive sampling defaults off.

**Position** is either a screen-corner anchor or explicit coordinates:

```jsonc
"position": { "anchor": "top-right", "margin": 24 }   // top-left|top-right|bottom-left|bottom-right|center
"position": { "x": 1200, "y": 60 }                     // logical points, top-left origin
```

It sets where a fresh panel appears; cenno still remembers where you drag it.
Unknown keys are rejected (so typos surface as "ignored malformed config" rather
than silently doing nothing).

## Secrets (`secrets`)

Credential entry (`input.kind: "secret"`) stores each value as its own
[sops](https://github.com/getsops/sops)-encrypted file, `~/.cenno/secrets/<name>.sops.json`,
mode `0600`. The age recipient is resolved in this order:

1. `secrets.age_recipient` — an explicit `age1…` public key.
2. `SOPS_AGE_RECIPIENTS` in the environment (first of a comma list).
3. The `# public key: age1…` comment line in `~/.config/sops/age/keys.txt`.
4. Otherwise none is passed, and sops resolves a `.sops.yaml` on its own.

Only the `value` field is encrypted; `name`, `format` and `label` are stored
plaintext (sops `_unencrypted` suffix) so listing never decrypts.

`sops` is looked up on the app's `PATH` first, then in the usual install
directories (`/opt/homebrew/bin`, `/usr/local/bin`, `/opt/local/bin`, the Nix
profiles). That matters because a login-launched GUI app inherits launchd's
minimal `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, so Homebrew is invisible to it.
Set `secrets.sops_binary` only to override — e.g. a custom build or a version
manager shim.

Requires sops ≥ 3.8 and an age key. Check with `cenno secret list`; it reports
a clear error rather than failing at the first save.

When cenno resolves a recipient itself (steps 1–3) it passes `--config /dev/null`
to sops. Without that, sops walks up from `~/.cenno/secrets` to `$HOME`, finds an
unrelated `~/.sops.yaml` (typically a `\.env.*$`-only rule), matches nothing for
`<name>.sops.json`, and fails with `no matching creation rules found` — even
though `--age` was given. An explicit recipient is the more specific
instruction and wins; with no recipient (step 4) discovery stays on.

Related: `cenno secret formats` lists the 44 built-in format ids that
`--format` and a prompt's `input.secret_format` accept. They are advisory —
never a gate.

## Per-agent panel colors

`agent_colors` maps an agent name (the exact name the agent reports, e.g.
`claude-code` or `codex-mcp-client`) to the panel surface color used for its
prompts. Keys are matched case-insensitively; values must be opaque
`#RGB` or `#RRGGBB` hex. Invalid entries are ignored (and logged) instead of
poisoning the whole config.

A panel's color is resolved in this order:

1. **An explicit `agent_colors` entry** for the agent — user config wins.
2. **The agent's own `flow`** — `mood`, `question`, `ema`, `reminder`, or
   `ambient` keeps that flow's hue (`color.flow.*` in `tokens.json`).
3. **The agent's built-in color** — only when the prompt sends no `flow`.
   Known agents use a hue near their mark; unknown agents get a stable color
   hashed from the name out of a fixed palette. Every built-in color clears
   WCAG AA for the panel's white text.
4. **`question` blue** — when there is no agent name and no flow.

A configured `defaults.flow` counts as an explicit user choice, so it keeps
its flow color for every agent (step 2) and the per-agent colors in step 3 are
not used. Leave `defaults.flow` out of the file to let agents look different
by default.

The Settings window's **Panel colors — per agent** section lists the agents
seen so far (from the history database) with a color picker and a reset. Like
the rest of `~/.cenno`, changes apply on the next launch (the Settings window
writes the file, and `agent_colors` is read at startup).

```jsonc
"agent_colors": {
  "claude-code": "#A8482B",
  "codex": "#6E5A12"
}
```

## Full screen and mechanical boards (`board`)

`full_screen` decides which question runs come with an offer to answer them
full screen. The user starts each one with Begin; whatever the setting, the
button in the panel header takes any run full screen. The full screen has the
look chosen in `style`: one of the two boards, or `plain`, which shows the
usual small panel enlarged in proportion.

`hold_when_busy` (on by default) leaves the offer out while you are on a call
or in a full-screen app: the questions come in the small panel. A call means
that a calling app, a chat app or a browser is using the microphone, or that an
app made for calls, such as Zoom, Teams or FaceTime, is in front. A browser
doesn't tell cenno which page is using the microphone, so a voice message
recorded in a tab counts too, and a browser call joined without a microphone is
not noticed. Dictation apps don't count. Before macOS 14.2 any use of the
microphone counts. None of this needs a permission, and it is neither stored nor
sent to the agent. Separately, *Don't show in fullscreen* in the menu-bar menu holds
back every question while another app is full screen on the same display.

`panel` puts the board in the small panel too. Questions a board can't show
whole keep ordinary text. `scheme`, `panel`, `sound` and `volume` only concern
the boards. These settings are
in the Settings window and apply to the next prompt. Background:
[design/FLIPDOT.md](design/FLIPDOT.md),
[design/SPLITFLAP.md](design/SPLITFLAP.md).

## Custom widgets (declarative)

Define new `input.kind` values as **templates that compose built-in controls** —
no code, validated like any agent payload. An agent then invokes one by name:
`ask_user({ "title": "...", "input": { "kind": "rating5" } })`.

```jsonc
"widgets": {
  "rating5": {
    "childIds": ["scale"],
    "components": [
      {
        "id": "scale", "component": "Scale",
        "min": 1, "max": 5, "minLabel": "poor", "maxLabel": "great",
        "value": { "path": "/scale" },
        "selectAction": {
          "event": { "name": "submit-scale", "context": { "value": { "path": "/scale" }, "via": "choice" } }
        }
      }
    ],
    "dataModel": {}
  }
}
```

A template is the `input` half of a desugared prompt: `childIds` (which
components mount under the question), `components` (the catalog components — see
[design/CONTROLS.md](design/CONTROLS.md) for the inventory), and an optional
`dataModel`. The action contract is the same as built-in controls: a completing
action name starts with `submit` and its context carries `{ value, via }`.

## `tokens.json` — design tokens

Drop a [W3C DTCG](https://www.w3.org/community/design-tokens/) token document to
override the theme. Only the leaves you include change; everything else keeps
its built-in value. Each `$value` leaf becomes a `--cenno-<path>` CSS variable
(e.g. `color.flow.mood` → `--cenno-color-flow-mood`) injected over the built-in
theme.

```jsonc
{
  "color": {
    "$type": "color",
    "flow": {
      "mood":     { "$value": "#CB4283" },
      "question": { "$value": "#623FE9" }
    }
  }
}
```

Panel text is white, so a flow colour must be dark enough to carry it: aim
for **at least 4.5:1** between white and the surface (WCAG AA). Light, bright
hues fail even with full-white text: `#E85D9C` is 3.24:1 and `#0EA5A5` is
3.02:1, which is why the example uses their darker versions. Dim text and
control lines are tuned per flow for the built-in colours (`src/styles/theme.css`),
so a lighter override weakens them first. Check a colour with any WCAG
contrast checker against `#FFFFFF` before using it.

The full token surface (names, scale, components) is documented in
[design/TOKENS.md](design/TOKENS.md); the canonical source is
[`tokens/tokens.json`](../tokens/tokens.json).
