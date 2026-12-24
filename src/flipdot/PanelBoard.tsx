/** The question as a flip-dot band across the top of the small panel. */
import { useEffect, useMemo, useState } from "react";
import { composeTitle } from "./screen";
import { fitBoard, FlipBoard } from "./FlipBoard";
import type { Paint } from "./renderer";
import "./flipdot.css";

/** Discs across the panel at its built-in width of 420. */
const ACROSS = 126;
/** Taller titles stay ordinary text, leaving room for the answer. */
const MAX_ROWS = 62;

export function panelBoardFits(title: string): boolean {
  return composeTitle(title, ACROSS, MAX_ROWS) !== null;
}

export function PanelBoard({ title, paint, sound, onUnavailable }: {
  title: string;
  paint: Paint;
  sound: boolean;
  onUnavailable: () => void;
}) {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const on = () => setWidth(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const { layout, picture, height } = useMemo(() => {
    const dpr = window.devicePixelRatio || 1;
    const across = Math.max(ACROSS, Math.round(width / 3.5));
    const { cols, pitch } = fitBoard(width, 200, across, dpr);
    const picture = composeTitle(title, cols, MAX_ROWS) ?? composeTitle(title, cols, 1000)!;
    const height = Math.round(picture.rows * pitch);
    return { layout: { ...fitBoard(width, height, across, dpr), rows: picture.rows, originY: 0 }, picture, height };
  }, [title, width]);
  return (
    <div className="prompt-panel__board">
      <h2 className="prompt-panel__board-title">{title}</h2>
      <FlipBoard width={width} height={height} layout={layout} picture={picture} mode="sweep"
        paint={paint} sound={sound} onUnavailable={onUnavailable} />
    </div>
  );
}
