import { expect, it } from "vitest";
import { decodeHits, renderClatter, type Samples } from "./sound";

const samples: Samples = { rate: 8000, hits: [new Float32Array(80).fill(1), new Float32Array(80).fill(-1)] };
const loud = (s: Float32Array) => s.reduce((n, v) => n + (v !== 0 ? 1 : 0), 0);

it("decodes 16-bit little-endian hits", () => {
  const [a, b] = decodeHits(btoa(String.fromCharCode(0, 0x40, 0, 0xc0)), 2);
  expect([a[0], b[0]]).toEqual([0.5, -0.5]);
});

it.each(["disc", "flap"] as const)("%s: a hit sounds when something moves, not before", (kind) => {
  const s = renderClatter([100], 0, 8000, kind, samples);
  expect(loud(s.subarray(0, 800))).toBe(0);
  expect(loud(s.subarray(800, 860))).toBeGreaterThan(0);
});

it("stays in range however much moves at once", () => {
  for (const given of [samples, null]) {
    const s = renderClatter(Array.from({ length: 20000 }, (_, i) => i / 20), 0, 8000, "disc", given);
    expect(s.every((v) => Math.abs(v) <= 1)).toBe(true);
    expect(loud(s)).toBeGreaterThan(0);
  }
});

it("follows the volume", () => {
  const peak = (volume: number) => Math.max(...renderClatter([0, 5, 9], 0, 8000, "disc", samples, volume));
  expect(peak(0.2)).toBeLessThan(peak(0.5));
  expect(peak(0.5)).toBeLessThan(peak(1));
  expect(peak(0)).toBe(0);
});

it("is silent when nothing moves", () => {
  expect(renderClatter([], 0, 8000)).toHaveLength(0);
});
