/**
 * Colour schemes of the mechanical boards. One table feeds both shaders and the
 * strips around the board, so a scheme always belongs together.
 */
import type { CSSProperties } from "react";

export interface Scheme {
  label: string;
  /** Letters, and the painted face of a disc. */
  ink: string;
  /** Letters of the answer just pressed (split-flap). */
  accent: string;
  /** Flaps, and the back of a disc. */
  base: string;
  /** Moulded housing around them. */
  frame: string;
  /** Strips above and below the board: surface, hairlines, text, quiet text. */
  strip: string;
  line: string;
  text: string;
  dim: string;
  /** Lamp on the row under the pointer (split-flap). */
  lit: string;
}

export const SCHEMES = {
  classic: {
    label: "Classic: warm white on black",
    ink: "#ebe8dc", accent: "#e6c441", base: "#1f1f20", frame: "#1d1e1e",
    strip: "#1f2122", line: "#4a4e52", text: "#ecebe6", dim: "#b9b8b2", lit: "rgb(255 236 200 / 0.13)",
  },
  signal: {
    label: "Signal: yellow on black",
    ink: "#e2dc48", accent: "#ff9a52", base: "#1e1f1d", frame: "#1c1d1b",
    strip: "#1f201e", line: "#505146", text: "#f0eecb", dim: "#bcba9a", lit: "rgb(245 240 120 / 0.13)",
  },
  amber: {
    label: "Amber: old terminal glow",
    ink: "#f2ab35", accent: "#fff3dc", base: "#21180f", frame: "#1d150d",
    strip: "#22190f", line: "#5e4930", text: "#ffdc9e", dim: "#cba873", lit: "rgb(255 190 90 / 0.14)",
  },
  phosphor: {
    label: "Phosphor: green screen",
    ink: "#7ddf95", accent: "#ffd062", base: "#0f1c14", frame: "#0d1811",
    strip: "#101d15", line: "#34563f", text: "#c4f5cf", dim: "#88b896", lit: "rgb(130 255 160 / 0.12)",
  },
  rail: {
    label: "Rail: white on station blue",
    ink: "#f3f4ef", accent: "#ffd84a", base: "#14326e", frame: "#0e244f",
    strip: "#10295a", line: "#4a6aa8", text: "#f0f3fa", dim: "#b7c6e4", lit: "rgb(190 215 255 / 0.17)",
  },
  paper: {
    label: "Paper: black on cream",
    ink: "#1b1a18", accent: "#971c08", base: "#cdc5b1", frame: "#beb6a2",
    strip: "#d6cebb", line: "#8d8571", text: "#23211d", dim: "#575142", lit: "rgb(70 50 10 / 0.13)",
  },
} satisfies Record<string, Scheme>;

export type SchemeName = keyof typeof SCHEMES;

export const DEFAULT_SCHEME: SchemeName = "classic";

/** An unknown name falls back to the built-in scheme. */
export function schemeName(name: string | undefined): SchemeName {
  return Object.keys(SCHEMES).includes(name ?? "") ? (name as SchemeName) : DEFAULT_SCHEME;
}

/** "#rrggbb" as linear light, which is what the shaders calculate in. */
export function linear(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  // 2.2, not the exact sRGB curve: the shaders encode with 2.2 too.
  return [n >> 16, (n >> 8) & 255, n & 255].map((v) => (v / 255) ** 2.2) as [number, number, number];
}

/** The scheme's colours for flipdot.css. */
export function schemeStyle(name: SchemeName): CSSProperties {
  const { strip, line, text, dim, lit, frame } = SCHEMES[name];
  return {
    "--board-strip": strip, "--board-line": line, "--board-text": text,
    "--board-dim": dim, "--board-lit": lit, "--board-frame": frame,
  } as CSSProperties;
}
