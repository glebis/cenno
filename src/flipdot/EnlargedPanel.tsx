/**
 * The small panel, proportionally larger, for the full-screen window. The panel
 * is laid out at its ordinary width and then scaled as a whole, so every kind
 * of question looks and works exactly as it does in the small view.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PANEL_MIN_HEIGHT } from "../panelResize";

/** Width of the small panel, CSS px. */
const PANEL_W = 420;
/** Shorter panels are scaled as if this high, so most questions share one size. */
const USUAL_H = 340;
const MAX_SCALE = 3;

/** How much larger a panel `natural` px high can be in the given space. */
export function panelScale(width: number, height: number, natural: number): number {
  const fit = Math.min((width * 0.9) / PANEL_W, (height * 0.96) / Math.max(USUAL_H, natural));
  // Never smaller than the small panel: one that is still too high scrolls.
  return Math.min(MAX_SCALE, Math.max(1, fit));
}

export function EnlargedPanel({ width, height, typing, children }: {
  width: number;
  height: number;
  /** The question can only be answered in writing. */
  typing: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState(PANEL_MIN_HEIGHT);
  useLayoutEffect(() => {
    const panel = box.current?.querySelector<HTMLElement>(".prompt-panel");
    const content = panel?.querySelector(".prompt-panel__content");
    if (!panel || !content) return;
    // This window has the keyboard, unlike the small panel: type straight away.
    if (typing) panel.querySelector<HTMLElement>("textarea, input[type=text], input[type=password]")?.focus();
    const measure = () => setNatural(panel.scrollHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(content);
    return () => watch.disconnect();
    // Mounted once per question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const scale = panelScale(width, height, natural);
  return (
    <div className="interview__plain">
      <div
        ref={box}
        className="interview__enlarged"
        style={{ width: PANEL_W, transform: `scale(${scale})`, ["--panel-max" as string]: `${Math.floor((height * 0.96) / scale)}px` }}
      >
        {children}
      </div>
    </div>
  );
}
