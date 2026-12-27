/**
 * What is on the flaps, and in which order they turn.
 *
 * Every module carries a drum of flaps that only turns one way, so a letter is
 * reached through the ones before it. A real drum holds 40 to 60 flaps and may
 * need nearly a full turn. Here a module shows at most the last few flaps
 * before its letter: the same look, without a long rattle.
 */

const LETTERS = {
  latin: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  cyrillic: "АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ",
  greek: "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ",
};
const PUNCTUATION = ".,:;!?'\"-–/()&+%#@*=€$£§°_→←";
const DIGITS = "0123456789";

/** Flaps shown on the way to a letter, and back to an empty flap. */
export const MAX_RUN = 7;
const CLEAR_RUN = 3;

const ACCEPTED = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}0-9 .,:;!?'"\-–/()&+%#@*=€$£§°_→←]*$/u;

/**
 * Text as printed on flaps: capitals only, as on real boards. The answer that
 * is sent keeps the user's own spelling.
 */
export function toFlaps(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\u00a0\u2000-\u200a\u202f\t]/g, " ")
    .replace(/[\u200b-\u200d\ufe0f]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[‘’ʼ`]/g, "'")
    .replace(/[“”„«»]/g, '"')
    .replace(/[—‑]/g, "–")
    .replace(/…/g, "...")
    .toUpperCase();
}

/** Whether every character exists as a flap (line breaks aside). */
export function canFlap(text: string): boolean {
  return ACCEPTED.test(toFlaps(text).replace(/\n/g, " "));
}

/** Break text into lines of at most `max` flaps; overlong words are split. */
export function wrapFlaps(text: string, max: number): string[] {
  const lines: string[] = [];
  for (const para of toFlaps(text).split("\n")) {
    let line = "";
    for (let word of para.split(" ")) {
      const joined = line === "" ? word : `${line} ${word}`;
      if ([...joined].length <= max) {
        line = joined;
        continue;
      }
      if (line !== "") lines.push(line);
      let chars = [...word];
      while (chars.length > max) {
        lines.push(chars.slice(0, max).join(""));
        chars = chars.slice(max);
      }
      word = chars.join("");
      line = word;
    }
    lines.push(line);
  }
  return lines;
}

function drumFor(ch: string): string {
  const letters = /\p{Script=Cyrillic}/u.test(ch) ? LETTERS.cyrillic : /\p{Script=Greek}/u.test(ch) ? LETTERS.greek : LETTERS.latin;
  return ` ${letters}${PUNCTUATION}${DIGITS}`;
}

/** The flaps that fall between showing `from` and showing `to`, `to` last. */
export function flapPath(from: string, to: string, run = MAX_RUN): string[] {
  if (from === to) return [];
  const drum = drumFor(to === " " ? from : to);
  // An accented letter sits right behind its plain one.
  const plain = [...to.normalize("NFD")][0];
  const at = drum.indexOf(drum.includes(to) ? to : plain);
  if (at < 0) return [to];
  const steps = to === " " ? Math.min(run, CLEAR_RUN) : run;
  const path = [to];
  if (drum[at] !== to && drum[at] !== from) path.unshift(drum[at]);
  for (let i = 1; path.length < steps; i++) {
    const ch = drum[(at - i + drum.length) % drum.length];
    if (ch === from || i >= drum.length) break;
    path.unshift(ch);
  }
  return path;
}
