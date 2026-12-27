/**
 * FlipBoard — a <canvas> showing a Bitmap as a flip-dot board.
 *
 * Decorative to assistive technology: whoever renders it also renders the same
 * words and controls as real DOM. Animates only while discs are moving; at rest
 * it costs nothing. With Reduce Motion the discs change without turning.
 */
import { useEffect, useRef } from "react";
import { Board, type Bitmap, type WriteMode } from "./board";
import { BoardRenderer, type Geometry } from "./renderer";
import type { SchemeName } from "./schemes";
import { playClatter } from "./sound";

/** Large displays draw below native resolution past this, to stay smooth. */
const MAX_PIXELS = 9_000_000;

export interface BoardLayout {
  cols: number;
  rows: number;
  /** CSS px per disc. */
  pitch: number;
  /** CSS px per row, where that differs from a column. */
  pitchY?: number;
  /** CSS px from the canvas edge to the first disc. */
  originX: number;
  originY: number;
  /** Canvas px per CSS px. */
  ratio: number;
}

/** Fit a disc field to a box, `across` discs wide, with whole-pixel discs. */
export function fitBoard(width: number, height: number, across: number, dpr = 1): BoardLayout {
  const ratio = Math.min(dpr, 2, Math.sqrt(MAX_PIXELS / Math.max(1, width * height)));
  const pitch = Math.max(2, Math.floor((width * ratio) / across)) / ratio;
  const cols = Math.max(1, Math.floor(width / pitch + 1e-6));
  const rows = Math.max(1, Math.floor(height / pitch + 1e-6));
  return { cols, rows, pitch, ratio, originX: (width - cols * pitch) / 2, originY: (height - rows * pitch) / 2 };
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function FlipBoard({
  width,
  height,
  layout,
  picture,
  mode,
  rowDelay,
  scheme,
  volume = 0,
  onUnavailable,
}: {
  width: number;
  height: number;
  layout: BoardLayout;
  picture: Bitmap;
  mode: WriteMode;
  /** Start delay per row, for mode "lines". */
  rowDelay?: Float32Array;
  scheme: SchemeName;
  /** Loudness of the clatter, 0 to 1; 0 is silent. */
  volume?: number;
  /** No WebGL 2, or the context was lost: show plain text instead. */
  onUnavailable?: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const renderer = useRef<BoardRenderer | null>(null);
  const board = useRef<Board | null>(null);
  const frame = useRef(0);
  const unavailable = useRef(onUnavailable);
  unavailable.current = onUnavailable;

  // The canvas is created here, not in JSX: a disposed WebGL context can't be
  // revived on the same element, and StrictMode mounts every effect twice.
  useEffect(() => {
    const canvas = document.createElement("canvas");
    const lost = () => unavailable.current?.();
    try {
      renderer.current = new BoardRenderer(canvas);
    } catch (e) {
      console.warn("flip-dot board unavailable:", e);
      lost();
      return;
    }
    canvas.addEventListener("webglcontextlost", lost);
    host.current?.append(canvas);
    return () => {
      cancelAnimationFrame(frame.current);
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.remove();
      renderer.current?.dispose();
      renderer.current = null;
      board.current = null;
    };
  }, []);

  useEffect(() => {
    const r = renderer.current;
    if (!r) return;
    let how = prefersReducedMotion() ? "instant" : mode;
    const previous = board.current;
    if (!previous || previous.cols !== layout.cols || previous.rows !== layout.rows) {
      // A resize is not a message: redraw in place. The very first picture
      // still sweeps in from a dark board.
      if (previous) how = "instant";
      board.current = new Board(layout.cols, layout.rows);
    }
    const b = board.current!;
    const geometry: Geometry = {
      width: Math.round(width * layout.ratio),
      height: Math.round(height * layout.ratio),
      pitch: layout.pitch * layout.ratio,
      originX: Math.round(layout.originX * layout.ratio),
      originY: Math.round(layout.originY * layout.ratio),
    };
    const now = performance.now();
    const pulses = b.write(picture, now, how, rowDelay);
    playClatter(pulses, now, volume);
    const tick = () => {
      const moving = b.step(performance.now());
      r.draw(b.angle, b.ink, b.cols, b.rows, geometry, scheme);
      if (moving) frame.current = requestAnimationFrame(tick);
    };
    cancelAnimationFrame(frame.current);
    tick();
    // `mode`, `rowDelay` and `volume` describe this write; changing them alone redraws nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picture, layout, width, height, scheme]);

  return <div ref={host} className="flipboard" style={{ width, height }} aria-hidden="true" />;
}
