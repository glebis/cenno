// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Markdown table layout contract.
 *
 * The panel is 320–420px wide, and an agent's markdown table can easily be
 * five columns ("tool | ok/runs | median s | p90 s | median tok"). Three
 * things must hold or the table stops being readable:
 *
 *  1. Cells never break a number mid-value ("120/12 0" reads as a different
 *     number than "120/120"), so body cells are nowrap and the first column
 *     — the row label — is the one that wraps.
 *  2. The header never wraps: uppercasing + 0.08em tracking at 13px pushed
 *     "MEDIAN TOK" onto its own line and doubled the header height.
 *  3. A table that still cannot fit scrolls inside a wrapper, because
 *     `overflow` is ignored on `display: table`.
 *
 * jsdom cannot measure layout, hence a static check of the rules — same
 * approach as secretFieldCss.test.ts.
 */
const css = readFileSync(new URL("./catalog.css", import.meta.url), "utf8");

/** The declaration block for one selector (first match). */
function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} missing from catalog.css`).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start));
}

describe("markdown tables", () => {
  it("scrolls in a wrapper, not on the table element", () => {
    expect(block(".cenno-text__table-wrap")).toContain("overflow-x: auto");
  });

  it("keeps body values on one line and lets the label column wrap", () => {
    const cell = block(".cenno-text tbody td");
    expect(cell).toContain("white-space: nowrap");
    expect(block(".cenno-text tbody td:first-child")).toContain(
      "white-space: normal",
    );
  });

  it("never uppercases or letter-spaces a data header", () => {
    const head = block(".cenno-text thead th");
    expect(head).toContain("white-space: nowrap");
    expect(head).not.toContain("text-transform: uppercase");
    expect(head).not.toContain("letter-spacing");
  });

  it("gives the label column a floor so it cannot fragment", () => {
    expect(block(".cenno-text th:first-child,\n.cenno-text td:first-child")).toContain(
      "min-width",
    );
  });
});

describe("GFM task lists", () => {
  it("drops the bullet only for task lists", () => {
    expect(block(".cenno-text ul.contains-task-list")).toContain(
      "list-style: none",
    );
    // A plain bullet list must keep its markers.
    expect(block(".cenno-text ul,\n.cenno-text ol")).not.toContain(
      "list-style: none",
    );
  });
});
