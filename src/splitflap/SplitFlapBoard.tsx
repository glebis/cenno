/**
 * SplitFlapBoard — a <canvas> showing a Page as a split-flap board.
 *
 * Decorative to assistive technology, like FlipBoard: whoever renders it also
 * renders the same words and controls as real DOM. Draws only while flaps are
 * falling. With Reduce Motion the letters change without turning.
 */
import { useEffect, useRef } from "react";
import type { WriteMode } from "../flipdot/board";
import { prefersReducedMotion, type BoardLayout } from "../flipdot/FlipBoard";
import type { SchemeName } from "../flipdot/schemes";
import { playClatter } from "../flipdot/sound";
import { Flaps, type Page } from "./flaps";
import { FlapRenderer, type FlapGeometry } from "./renderer";

const MAX_PIXELS = 9_000_000;
/** Height of a module for one unit of width. */
const TALL = 1.5;

/** Fit modules to a box, `across` wide, on whole pixels. */
export function fitFlaps(width: number, height: number, across: number, dpr = 1): BoardLayout & { pitchY: number } {
  const ratio = Math.min(dpr, 2, Math.sqrt(MAX_PIXELS / Math.max(1, width * height)));
  const w = Math.max(6, Math.floor((width * ratio) / across));
  const h = Math.round(w * TALL);
  const [pitch, pitchY] = [w / ratio, h / ratio];
  const cols = Math.max(1, Math.floor(width / pitch + 1e-6));
  const rows = Math.max(1, Math.floor(height / pitchY + 1e-6));
  return { cols, rows, pitch, pitchY, ratio, originX: (width - cols * pitch) / 2, originY: (height - rows * pitchY) / 2 };
}

export function SplitFlapBoard({ width, height, layout, picture, mode, rowDelay, scheme, volume = 0, onUnavailable }: {
  width: number;
  height: number;
  layout: BoardLayout & { pitchY: number };
  picture: Page;
  mode: WriteMode;
  /** Start delay per row. */
  rowDelay?: Float32Array;
  scheme: SchemeName;
  /** Loudness of the clatter, 0 to 1; 0 is silent. */
  volume?: number;
  /** No WebGL 2, or the context was lost: show plain text instead. */
  onUnavailable?: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const renderer = useRef<FlapRenderer | null>(null);
  const flaps = useRef<Flaps | null>(null);
  const frame = useRef(0);
  const unavailable = useRef(onUnavailable);
  unavailable.current = onUnavailable;

  // Created here, not in JSX, for the reason given in FlipBoard.
  useEffect(() => {
    const canvas = document.createElement("canvas");
    const lost = () => unavailable.current?.();
    try {
      renderer.current = new FlapRenderer(canvas);
    } catch (e) {
      console.warn("split-flap board unavailable:", e);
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
      flaps.current = null;
    };
  }, []);

  useEffect(() => {
    const r = renderer.current;
    if (!r) return;
    let how = prefersReducedMotion() ? "instant" : mode;
    const previous = flaps.current;
    if (!previous || previous.cols !== layout.cols || previous.rows !== layout.rows) {
      if (previous) how = "instant"; // a resize is not a message
      flaps.current = new Flaps(layout.cols, layout.rows, r.slot);
    }
    const f = flaps.current!;
    const geometry: FlapGeometry = {
      width: Math.round(width * layout.ratio),
      height: Math.round(height * layout.ratio),
      moduleW: layout.pitch * layout.ratio,
      moduleH: layout.pitchY * layout.ratio,
      originX: Math.round(layout.originX * layout.ratio),
      originY: Math.round(layout.originY * layout.ratio),
    };
    const now = performance.now();
    const landings = f.write(picture, now, how, rowDelay);
    playClatter(landings, now, volume, "flap");
    const tick = () => {
      const moving = f.step(performance.now());
      r.draw(f.cells, f.cols, f.rows, geometry, scheme);
      if (moving) frame.current = requestAnimationFrame(tick);
    };
    cancelAnimationFrame(frame.current);
    tick();
    // `mode`, `rowDelay` and `volume` describe this write; changing them alone
    // redraws nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picture, layout, width, height, scheme]);

  return <div ref={host} className="flipboard" style={{ width, height }} aria-hidden="true" />;
}
