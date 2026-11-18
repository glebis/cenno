# cenno 45-second demo — design

**Date:** 2026-11-18
**Deliverable:** a 45 s, 1920×1080, 30 fps demo with music, rendered in raea.

## What this is

A demo of cenno for people who have never seen it. It has to make one
idea land in 45 seconds: **an AI agent asks; you answer; you never leave
what you were doing.**

It is built in raea — React/TSX compositions drawn by a 3D engine — in a
new project beside the aaaddy cut (`voice-prototype/widgets-demo`), which
supplies the machinery and the hard-won lessons.

## Story

One day, three moments. Not a feature list: one agent asking at three
different times of day, in three different ways, and the product
disappearing in between.

| # | Moment | What it proves |
|---|---|---|
| 1 | Morning interview — agent learns how the day should go | cenno carries a *conversation*, not one prompt; five flow colors |
| 2 | Mid-work — Claude Code asks "Ship it?" mid-build | the ask arrives **over your work, without stealing focus** |
| 3 | Evening — check-in, then a pill reminder **read aloud** | it can speak; it reaches you when you are away from the screen |

Act 3 ends on the reminder because that is the scene the narrator does
not have to explain: a voice reads the ask, you press Done.

### Beats (frames at 30 fps, ~1350 total)

| Frames | Act | On screen | Sound |
|---|---|---|---|
| 0–40 | Open | Mark plates (cyan/magenta/yellow) misregistered, sliding into register, top-left. Paper void — the conversation starts at once, no still establishing shot | music in |
| 40–200 | 1 | Panel 1, coral (**mood**): "How's the morning going?" → 4 chips, one chosen | N1 narrator |
| 200–340 | 1 | Panel 2, cobalt (**question**): "What's the one problem today?" → text typed, sent | typing ticks |
| 340–520 | 1 | Panel 3, teal (**ema**): "Confidence in the direction?" → scale 1–7, 6 chosen | |
| 520–760 | 2 | Ink line-drawn **terminal**, Claude Code logging. A panel slides **over it, offset** — "Ship it?" confirm → Yes. The log keeps scrolling past the panel: nothing paused | agent voice (one short line) |
| 760–960 | 3 | Panel, coral (**mood**): evening check-in, 5 chips, one chosen | N2 narrator |
| 960–1180 | 3 | Panel, slate (**reminder**): "Take your pill" — speaker glyph, waveform, the ask **read aloud**, then "Done" | agent TTS, full line |
| 1180–1350 | Close | End card: mark + wordmark, three claims, `cenno.salient.community`, QR. Grows to the last frame | music resolves |

Panel landings are the cuts: act 1 lands panels on the beat so six
panels in a row do not read as the same shot; one camera swoop per act;
the closing pull-back never stops.

## Look

cenno's own, not the aaaddy riso strip:

- **Paper void `#FAF8F5`** (`color.paper`), ink text, **one saturated hue
  per flow** — coral `#D63B2D` mood, cobalt `#1E4FD8` question, teal
  `#0E7C6B` ema, slate `#4A5568` reminder, ink `#14171A` ambient — from
  `tokens/tokens.json`. White ink on the flow surface.
- **The flow color lights the scene**, not just the card: the paper
  behind a panel and the vignette take a trace of that flow's hue. This
  is what stops six paper panels looking like six slides.
- **One face:** SF Pro through the system stack; hierarchy from size,
  weight and color. Captions uppercase, `0.08em`.
- **One red, used once:** the mic, when a voice answer is being heard.
- **Panel = a slab in 3D:** rounded corners as real geometry, a soft
  contact shadow, no ink border. Page content is drawn at 2× and mapped
  as a texture, rebuilt from cenno's own components and tokens (the
  widget gallery approach), and checked against `docs/design/qa/*.png`.
- **Texture:** riso grain and a warm vignette as transparent PNGs,
  multiplied over the 3D layer. **Stepped every 3 frames, not 2** —
  see risk 2.

## Risks, and what the design does about them

1. **"Very rough" was never diagnosed on the aaaddy cut.** So v1 ships
   **motion only** — no grain, no sway, no motion blur baked beyond the
   minimum — and is reviewed with the user at 15 s. Texture and hand-held
   sway are added afterwards, one at a time, each reviewed.
2. **Grain at 15 Hz over 30 fps is suspect #1 for roughness.** Default
   step is 3 frames (~10 Hz) and it is a single knob, so it can be turned
   off without a re-render of anything else.
3. **Detail at ~8 px does not read.** Each panel gets fewer, bigger
   elements and **one** meaningful detail (the selected chip, the scale
   needle, the waveform).
4. **Repetition.** Vary shot grammar: beat cuts in act 1, a slow push in
   act 2, an overhead in act 3.
5. **Length.** 1350 frames is the budget; the timing file holds it and
   the narration lines are written to fit, not trimmed afterwards.

## Sound

- **Narrator** (ElevenLabs, Daniel — as the aaaddy cut) two short lines
  in acts 1 and 3; the agent speaks for itself in act 2.
- **Agent** (Orpheus via Groq, as the aaaddy cut) two lines: "Ship it?"
  and the pill reminder, which is the sound-out demo.
- **Music:** one continuous bed generated with ElevenLabs Music —
  warm, unobtrusive, instrumental. Not the aaaddy DnB: this piece is
  about calm attention, not motion.
- **Effects**, generated locally (`raea sao`, `raea tokensynth`):
  riser into each act, impacts on panel landings, whooshes keyed to
  camera speed, chip and typing ticks, one notification chime.
- **Mix:** −14 LUFS integrated, true peak ≤ −2.5 dB.

## Build

New project `voice-prototype/cenno-demo`, inside the existing
`voice-prototype` workspace (reuses its taste and `@shared`):

```
compositions/cenno.tsx      the cut
compositions/timing.ts      every turn's frames, built from the spoken lines
compositions/voice.gen.ts   generated word timings
components/panel.tsx        the slab, the chrome, the answer controls
components/flows.tsx        the panel pages, one per flow
components/terminal.tsx     the line-drawn terminal of act 2
tools/voices.py             ElevenLabs + Orpheus, cached per line
tools/music.py              the bed
tools/qr.py                 the closing code
tools/texture.py            grain and vignette
```

Everything rendered lands in that project's `out/`. Nothing is written
into the cenno repo except, on request, the finished mp4 into
`site/public/`.

### Verification

- `raea check --quick` on three stills per act before any long render.
- Frame-to-frame motion measured numerically (the aaaddy cut's camera
  lessons: continuous speed through keys, capped slopes, no near-stops)
  — not judged by eye alone.
- The QR must decode from the **delivered** file, not the master.
- A web copy at ~2.3 Mbps, SSIM ≥ 0.99 against the master.

### Out of scope

- The iPhone/Watch companion, the secret field, A2UI rich layouts beyond
  the three controls shown.
- Any narration of the terminal scene beyond the agent's one line.
