# The flip-dot board

A second way to show questions: a wall of small discs, painted on one side, that
turn over to form the text. It is used for full-screen interviews and,
optionally, for the question in the small panel. Code: `src/flipdot/`,
`src-tauri/src/interview.rs`. The other style is [SPLITFLAP.md](SPLITFLAP.md).

## Calm comes first

- **An agent never takes the screen.** `surface: "full_screen"` only makes the
  panel offer it. The window opens on the user's click.
- **Nobody waits for an animation.** You can type from the first frame, and each
  answer works as soon as it is drawn, within about a second. Not sooner: until
  then the previous answers still stand there, and a double click would land on
  the wrong question.
- **Only what changes moves.** The board is never blanked between questions, so
  discs that stay the same stay still. The grain of the board is fixed for a
  display. The cursor doesn't blink.
- **Leaving is always possible.** Escape closes the board and the question
  returns to the panel, with typed text. Other agents' prompts wait silently.
- **A question doesn't expire while someone is there.** After 20 minutes without
  input the board stops holding it open.
- Sound is off by default. Reduce Motion swaps the picture without turning.

## What makes it look real

| Detail | On hardware | Here |
| --- | --- | --- |
| Turn | half turn in about 60–70 ms, then uneven bounces ([Hackaday, 2023](https://hackaday.com/2023/03/03/a-close-look-at-how-flip-dot-displays-really-work)) | same curve at about half speed, otherwise it is over in four frames |
| Order | the controller writes column by column | titles and the closing word: a crisp, slightly slanted front crosses the board. A new question is written line by line, see below |
| Disc | round, on a diagonal axle, with two bites for the coil posts | the same, with bevel, axle line and shadow |
| Surface | matt paint, satin black back, wells in a black carrier | lit by one lamp, upper left; every disc rests at its own tiny tilt |
| Modules | panels of 28 × 14 discs | hairline joints at that spacing |

Everything is one WebGL 2 fragment shader (`renderer.ts`) that reads each disc's
angle from a texture. The motion runs on the CPU (`motion.ts`, `board.ts`). At
rest nothing is drawn.

## Rhythm of a new question

The question is written first, then, after a short rest, its answers line by
line, all started within a second. This is borrowed from split-flap departure
boards, not from flip-dots. A Solari board shown at MoMA moved its flights up a
row and [changed the top five rows before the bottom four](https://www.moma.org/interactives/exhibitions/2011/talktome/blog/2011/09/hacking-the-solari/).
There was no standard delay: Krone controllers could also start every module on
one command. Here the order helps reading, because the eye arrives at the
question before the choices move.

## Lettering

Three sizes made from the public-domain X11 misc-fixed fonts by
`scripts/flipdot/build-fonts.py`: Latin, Greek, Cyrillic, common punctuation.
This is the one exception to the single-typeface rule in BRAND.md: a disc grid
cannot carry SF Pro. The strips around the board still use it.

## Colours

`schemes.ts` holds six named schemes shared by both boards and the strips around
them: classic (the default), signal, amber, phosphor, rail and paper. Letters
keep at least 4.5:1 against the board, and the pressed answer's colour on the
split-flap board stays clearly apart from the other letters; `schemes.test.ts`
checks both. On flip-dots the accent
colour marks what is the user's own: the words they type, the cursor, the ring
around the answer in focus, and the pressed answer, which is also a solid block.
A disc that changes from one colour to the other turns right round and changes
while its dark face shows. (Real discs carry one colour each.)

## Sound

Only a new question and the closing word are heard; typing, hovering and moving
about are silent. Then every disc and flap that moves makes its own small hit at
that moment, so the sound follows the picture. At most 900 hits are mixed per change. There are
eight recorded variants per board, shifted a little in pitch, with their highs
filtered off. They were generated with ElevenLabs sound effects (prompts in
`scripts/boardsound/build-samples.py`) and are embedded when the app is built;
nothing is fetched at run time.

The samples are **not in this repository**: ElevenLabs allows its output inside
an app on a paid plan, but not published as separate samples. They live in the
git-ignored `src/flipdot/soundData.local.ts`. A build without that file uses a
synthesised clatter instead.

## Access

The picture is decorative (`aria-hidden`). Real buttons and a real text field
lie exactly over the drawn ones, so keyboard, dictation and VoiceOver work as
usual. The board draws the real field's cursor and selection. Arrow keys move
between answers and buttons; Down on the last line of an answer leaves it for the
buttons. The strips at the top and bottom edge show while the pointer or the
keyboard focus is in them; a note to the question stays visible.

## When the board steps aside

Text is never shortened to fit. Questions the board can't show whole (rich A2UI
layouts, audio, unsupported scripts, very long text) appear in the ordinary
panel in the middle of a dark board. Credentials always do: they are never
spelled out in discs. Without WebGL 2 the whole interview uses the panel.

## The window

A borderless window over the panel's display, above the menu bar, instead of a
native full-screen Space: no sliding animation, and leaving is instant. It
activates cenno, because the user asked for it, and hands the keyboard back to
the previous app when it closes. If it shows nothing within five seconds, it
closes and the question returns to the panel.
