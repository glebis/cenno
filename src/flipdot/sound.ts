/**
 * The clatter: every disc gives a tiny tick when its coil fires and a softer
 * tap when it lands. One short buffer is rendered per write, so hundreds of
 * discs cost one audio node. Off unless the user turns it on.
 */
import { noise, TURN_MS } from "./motion";

/** More events than this are indistinguishable from a denser rattle. */
const MAX_EVENTS = 900;

/** Discs tick; the larger plastic flaps clack, lower and a little longer. */
export type Clatter = "disc" | "flap";

export function renderClatter(pulses: number[], now: number, rate: number, kind: Clatter = "disc"): Float32Array {
  if (pulses.length === 0) return new Float32Array(0);
  const step = Math.max(1, pulses.length / MAX_EVENTS);
  const end = pulses.reduce((a, b) => Math.max(a, b), 0) - now + TURN_MS + 60;
  const out = new Float32Array(Math.ceil((end / 1000) * rate));
  const count = Math.min(pulses.length, MAX_EVENTS);
  const level = 0.5 / Math.sqrt(count + 6);
  const hit = (ms: number, gain: number, hz: number, decay: number, seed: number) => {
    const at = Math.floor((ms / 1000) * rate);
    const len = Math.floor(decay * 5 * rate);
    for (let i = 0; i < len && at + i < out.length; i++) {
      if (at + i < 0) continue;
      const t = i / rate;
      const body = Math.sin(2 * Math.PI * hz * t) * 0.6 + (noise(i, seed) - 0.5) * 0.8;
      out[at + i] += body * gain * Math.exp(-t / decay);
    }
  };
  for (let k = 0; k < count; k++) {
    const i = Math.floor(k * step);
    const r = noise(i, 1);
    const at = pulses[i] - now;
    if (kind === "flap") {
      hit(at, level * (0.6 + 0.6 * r), 620 + 520 * r, 0.0046, i);
      hit(at + 3, level * 0.3 * r, 2300 + 900 * r, 0.0014, i + 5);
      continue;
    }
    hit(at, level * (0.35 + 0.4 * r), 3600 + 1800 * r, 0.0011, i);
    hit(at + TURN_MS * (0.9 + 0.2 * r), level * (0.6 + 0.5 * r), 1500 + 900 * r, 0.0026, i + 5);
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i]);
  return out;
}

let context: AudioContext | null = null;

export function playClatter(pulses: number[], now: number, kind: Clatter = "disc"): void {
  if (pulses.length === 0 || typeof AudioContext === "undefined") return;
  try {
    context ??= new AudioContext();
    void context.resume();
    const samples = renderClatter(pulses, now, context.sampleRate, kind);
    const buffer = context.createBuffer(1, samples.length, context.sampleRate);
    buffer.getChannelData(0).set(samples);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start();
  } catch (e) {
    // The board is complete without sound; never let audio break a prompt.
    console.warn("board sound unavailable:", e);
  }
}
