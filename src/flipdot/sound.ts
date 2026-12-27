/**
 * The clatter: every disc ticks when its coil fires and again, lower, when it
 * lands; every flap clacks as it falls, exactly when something on the board
 * moves. One buffer is mixed per write, so hundreds of discs cost one audio
 * node. Off unless the user turns it on.
 *
 * The hits are recorded samples when soundData.local.ts exists at build time.
 * Its licence keeps it out of this public repository
 * (scripts/boardsound/build-samples.py); without it they are synthesised.
 */
import { noise, TURN_MS } from "./motion";

interface SoundData {
  SAMPLE_RATE: number;
  SAMPLE_COUNT: number;
  DISC_HITS: string;
  FLAP_HITS: string;
}
const data: SoundData | undefined = Object.values(
  import.meta.glob<SoundData>("./soundData.local.ts", { eager: true }),
)[0];

/** More events than this are indistinguishable from a denser rattle. */
const MAX_EVENTS = 900;

/** Discs tick; the larger plastic flaps clack, lower and a little longer. */
export type Clatter = "disc" | "flap";

export interface Samples {
  rate: number;
  hits: Float32Array[];
}
const decoded = new Map<Clatter, Samples>();

/** Splits base64 16-bit mono into `count` equal hits. */
export function decodeHits(base64: string, count: number): Float32Array[] {
  const raw = atob(base64);
  const all = new Float32Array(raw.length >> 1);
  for (let i = 0; i < all.length; i++) {
    const v = raw.charCodeAt(2 * i) | (raw.charCodeAt(2 * i + 1) << 8);
    all[i] = (v > 32767 ? v - 65536 : v) / 32768;
  }
  const n = Math.floor(all.length / count);
  return Array.from({ length: count }, (_, k) => all.subarray(k * n, (k + 1) * n));
}

function samplesOf(kind: Clatter): Samples | null {
  if (!data) return null;
  let s = decoded.get(kind);
  if (!s) {
    s = { rate: data.SAMPLE_RATE, hits: decodeHits(kind === "flap" ? data.FLAP_HITS : data.DISC_HITS, data.SAMPLE_COUNT) };
    decoded.set(kind, s);
  }
  return s;
}

interface Mix {
  /** Which pulses are heard. */
  events: number[];
  pulses: number[];
  now: number;
  rate: number;
  kind: Clatter;
}

function mixSamples(out: Float32Array, { events, pulses, now, rate, kind }: Mix, { hits, rate: from }: Samples): void {
  const level = 0.9 / Math.sqrt(events.length + 6);
  /** Mix in one hit; `pitch` below 1 is lower and longer. */
  const hit = (ms: number, gain: number, pitch: number, seed: number) => {
    const sample = hits[Math.floor(noise(seed, 7) * hits.length)];
    const at = Math.floor((ms / 1000) * rate);
    const stride = (from / rate) * pitch;
    for (let i = Math.max(0, -at); at + i < out.length; i++) {
      const k = Math.floor(i * stride);
      if (k + 1 >= sample.length) break;
      out[at + i] += gain * (sample[k] + (sample[k + 1] - sample[k]) * (i * stride - k));
    }
  };
  for (const i of events) {
    const r = noise(i, 1);
    const at = pulses[i] - now;
    if (kind === "flap") {
      hit(at, level * (0.55 + 0.45 * r), 0.82 + 0.3 * r, i);
      continue;
    }
    hit(at, level * (0.25 + 0.25 * r), 0.9 + 0.25 * r, i);
    hit(at + TURN_MS * (0.9 + 0.2 * r), level * (0.5 + 0.4 * r), 0.55 + 0.2 * r, i + 5);
  }
}

function synthesise(out: Float32Array, { events, pulses, now, rate, kind }: Mix): void {
  const level = 0.5 / Math.sqrt(events.length + 6);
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
  for (const i of events) {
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
}

export function renderClatter(pulses: number[], now: number, rate: number, kind: Clatter = "disc", samples: Samples | null = samplesOf(kind), volume = 0.5): Float32Array {
  if (pulses.length === 0) return new Float32Array(0);
  const step = Math.max(1, pulses.length / MAX_EVENTS);
  const end = pulses.reduce((a, b) => Math.max(a, b), 0) - now + TURN_MS * 1.1 + 80;
  const out = new Float32Array(Math.ceil((end / 1000) * rate));
  const count = Math.min(pulses.length, MAX_EVENTS);
  const events = Array.from({ length: count }, (_, k) => Math.floor(k * step));
  const mix = { events, pulses, now, rate, kind };
  if (samples) mixSamples(out, mix, samples);
  else synthesise(out, mix);
  // Half volume is the level the hits are mixed for; louder is rounded off,
  // never clipped.
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i] * volume * 2);
  return out;
}

let context: AudioContext | null = null;

export function playClatter(pulses: number[], now: number, volume: number, kind: Clatter = "disc"): void {
  if (pulses.length === 0 || volume <= 0 || typeof AudioContext === "undefined") return;
  try {
    context ??= new AudioContext();
    void context.resume();
    const samples = renderClatter(pulses, now, context.sampleRate, kind, samplesOf(kind), volume);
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

/** What one line of writing sounds like, for Settings. */
export function playSample(volume: number, kind: Clatter): void {
  const flap = kind === "flap";
  // Discs run along the line in a sweep; flaps start together and stop raggedly.
  const pulses = Array.from({ length: flap ? 60 : 160 }, (_, i) =>
    flap ? (i % 7) * 58 + noise(i, 3) * 12 : i * 4 + noise(i, 3) * 6);
  playClatter(pulses, 0, volume, kind);
}
