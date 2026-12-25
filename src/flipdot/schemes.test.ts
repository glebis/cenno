import { expect, it } from "vitest";
import config from "../../src-tauri/src/config.rs?raw";
import { linear, schemeName, SCHEMES } from "./schemes";

const luminance = (hex: string) => {
  const [r, g, b] = linear(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** Perceived difference (OKLab distance; black to white is 1). */
const apart = (a: string, b: string) => {
  const lab = (hex: string) => {
    const [r, g, bl] = linear(hex);
    const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0515 * bl);
    const m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * bl);
    const s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * bl);
    return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s];
  };
  const [p, q] = [lab(a), lab(b)];
  return Math.hypot(...p.map((v, i) => v - q[i]));
};

it.each(Object.entries(SCHEMES))("%s is readable and shows what was pressed", (_, s) => {
  expect(contrast(s.ink, s.base)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(s.accent, s.base)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(s.text, s.strip)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(s.dim, s.strip)).toBeGreaterThanOrEqual(4.5);
  expect(apart(s.ink, s.accent)).toBeGreaterThan(0.12);
});

it("accepts the same names as the Rust config", () => {
  const list = /BOARD_SCHEMES: \[&str; \d+\] = \[([^\]]*)\]/.exec(config)![1];
  expect(list.match(/\w+/g)).toEqual(Object.keys(SCHEMES));
});

it("falls back to classic for unknown names", () => {
  expect(schemeName("rail")).toBe("rail");
  for (const odd of [undefined, "", "plaid", "toString", "__proto__"]) expect(schemeName(odd)).toBe("classic");
});
