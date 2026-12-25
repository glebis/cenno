/** The question on a mechanical board across the top of the small panel. */
import { useEffect, useMemo, useState } from "react";
import type { BoardConfig } from "../userConfig";
import { flapTitle } from "../splitflap/compose";
import { fitFlaps, SplitFlapBoard } from "../splitflap/SplitFlapBoard";
import { composeTitle } from "./screen";
import { fitBoard, FlipBoard } from "./FlipBoard";
import type { Paint } from "./renderer";
import "./flipdot.css";

/** Discs, or letters, across the panel at its built-in width of 420. */
const DISCS = 126;
const LETTERS = 22;
/** Taller titles stay ordinary text, leaving room for the answer. */
const MAX_DISC_ROWS = 62;
const MAX_LETTER_ROWS = 4;

export function panelBoardFits(title: string, style: BoardConfig["style"]): boolean {
  return style === "split-flap"
    ? flapTitle(title, LETTERS, MAX_LETTER_ROWS) !== null
    : composeTitle(title, DISCS, MAX_DISC_ROWS) !== null;
}

interface BandProps {
  title: string;
  width: number;
  sound: boolean;
  onUnavailable: () => void;
}

function DiscBand({ title, width, paint, ...rest }: BandProps & { paint: Paint }) {
  const { layout, picture, height } = useMemo(() => {
    const dpr = window.devicePixelRatio || 1;
    const across = Math.max(DISCS, Math.round(width / 3.5));
    const { cols, pitch } = fitBoard(width, 200, across, dpr);
    const picture = composeTitle(title, cols, MAX_DISC_ROWS) ?? composeTitle(title, cols, 1000)!;
    const height = Math.round(picture.rows * pitch);
    return { layout: { ...fitBoard(width, height, across, dpr), rows: picture.rows, originY: 0 }, picture, height };
  }, [title, width]);
  return <FlipBoard width={width} height={height} layout={layout} picture={picture} mode="sweep" paint={paint} {...rest} />;
}

function LetterBand({ title, width, ...rest }: BandProps) {
  const { layout, picture, height } = useMemo(() => {
    const dpr = window.devicePixelRatio || 1;
    const fit = fitFlaps(width, 200, Math.max(LETTERS, Math.round(width / 20)), dpr);
    const picture = flapTitle(title, fit.cols, MAX_LETTER_ROWS) ?? flapTitle(title, fit.cols, 1000)!;
    const height = Math.ceil(picture.rows * fit.pitchY) + 8;
    return { layout: { ...fit, rows: picture.rows, originY: 4 }, picture, height };
  }, [title, width]);
  return <SplitFlapBoard width={width} height={height} layout={layout} picture={picture} mode="lines" {...rest} />;
}

export function PanelBoard({ title, style, paint, sound, onUnavailable }: {
  title: string;
  style: BoardConfig["style"];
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
  const band = { title, width, sound, onUnavailable };
  return (
    <div className="prompt-panel__board">
      <h2 className="prompt-panel__board-title">{title}</h2>
      {style === "split-flap" ? <LetterBand {...band} /> : <DiscBand {...band} paint={paint} />}
    </div>
  );
}
