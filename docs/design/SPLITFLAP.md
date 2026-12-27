# The split-flap board

A second board style beside flip-dot (`board.style: "split-flap"`): rows of
letters on falling half flaps, like an old departure board. It shares the
window, the rhythm, the controls and the calm rules in
[FLIPDOT.md](FLIPDOT.md). Code: `src/splitflap/`.

## Layout

The question is on top, every answer on its own numbered row. The pressed answer
turns over to letters in the scheme's accent colour (yellow by default). A pointer doesn't make flaps turn; a lamp lights
the row. Text is in capitals, as on real boards, but the saved answer keeps the
user's own spelling. Latin, Greek and Cyrillic have drums; other scripts use the
ordinary panel.

## Movement

| On hardware | Here |
| --- | --- |
| A drum turns one way only, through every flap in between | the same order, so B follows A |
| 40 to 60 flaps, so a letter can need nearly a full turn | at most seven flaps before the letter arrives: a full turn would rattle for seconds |
| A row starts together and stops raggedly, letter by letter | the same: the stopping times come from the alphabet |
| Rows change in groups or all at once, depending on the controller | question first, short rest, then the answers |
| Speed: no reliable source found | 58 ms a flap, chosen by eye; a slower last flap with a small bounce |

An unchanged letter never moves.

## Picture

One WebGL 2 fragment shader (`renderer.ts`). The falling half is projected in
perspective and lit by a lamp above; it shades what lies below it. The light
changes only gently during a turn, because strong swings would flicker across a
whole row. Letters use the app's own typeface. Wide letters are set narrower.
