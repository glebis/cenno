import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getBoard } from "../userConfig";
import { panelScale } from "./EnlargedPanel";
import InterviewWindow from "./InterviewWindow";

const m = vi.hoisted(() => ({
  listeners: {} as Record<string, (e: { payload: unknown }) => void>,
  current: null as unknown,
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: m.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (e: { payload: unknown }) => void) => {
    m.listeners[name] = cb;
    return Promise.resolve(() => {});
  }),
}));
// jsdom has no WebGL. The board only paints; everything tested here is DOM.
vi.mock("./FlipBoard", async (original) => ({
  ...(await original<typeof import("./FlipBoard")>()),
  FlipBoard: () => null,
}));

vi.mock("../splitflap/SplitFlapBoard", async (original) => ({
  ...(await original<typeof import("../splitflap/SplitFlapBoard")>()),
  SplitFlapBoard: () => null,
}));
vi.mock("../userConfig", async (original) => {
  const real = await original<typeof import("../userConfig")>();
  return { ...real, getBoard: vi.fn(real.getBoard) };
});

const event = (index: number, kind: string, title: string, last = false) => ({
  id: `p_${index}`,
  remaining_s: 60,
  request: { title, body_md: "", input: { kind }, progress: { step: index + 1, total: 2 } },
  seq: { index, total: 2, last, run: "run_1", title: "Evening review", full_screen: false },
});
const calls = (name: string) => m.invoke.mock.calls.filter(([c]) => c === name);
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  window.innerWidth = 1440;
  window.innerHeight = 900;
  m.invoke.mockReset().mockImplementation((c: string) =>
    Promise.resolve(c === "interview_current" ? m.current : c === "answer_prompt" ? true : null));
});
afterEach(() => {
  vi.useRealTimers();
  vi.mocked(getBoard).mockReset().mockReturnValue({ style: "flip-dot", panel: false, scheme: "classic", sound: "off", volume: 0.5, fullScreen: "suggested", holdWhenBusy: true });
});

describe("InterviewWindow", () => {
  it("appears once the first question is there and runs to the end", async () => {
    m.current = event(0, "scale", "How focused were you?");
    render(<InterviewWindow />);
    await wait(0);
    expect(calls("interview_ready")).toHaveLength(1);
    expect(calls("mark_shown")[0][1]).toEqual({ id: "p_0" });

    await wait(1000);
    fireEvent.keyDown(window, { key: "5" });
    fireEvent.keyDown(window, { key: "6" }); // a second press must not answer twice
    await wait(400);
    expect(calls("answer_prompt")).toEqual([["answer_prompt", { id: "p_0", answer: "5", via: "choice", muted: false }]]);

    act(() => m.listeners["interview-prompt"]({ payload: event(1, "text", "What next?", true) }));
    fireEvent.change(screen.getByRole("textbox", { name: "What next?" }), { target: { value: " Walk " } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await wait(400);
    expect(calls("answer_prompt")[1][1]).toMatchObject({ id: "p_1", answer: "Walk", via: "text" });
    expect(calls("interview_close")).toHaveLength(0);
    await wait(4000);
    expect(calls("interview_close")).toHaveLength(1);
  });

  it("ignores a second click aimed at the previous question's answers", async () => {
    m.current = event(0, "scale", "How focused were you?");
    render(<InterviewWindow />);
    await wait(1000);
    fireEvent.keyDown(window, { key: "1" });
    await wait(400);
    act(() => m.listeners["interview-prompt"]({ payload: event(1, "confirm", "Outside?", true) }));
    fireEvent.keyDown(window, { key: "1" });
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    await wait(400);
    expect(calls("answer_prompt")).toHaveLength(1);
    await wait(600);
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    await wait(400);
    expect(calls("answer_prompt")[1][1]).toMatchObject({ id: "p_1", answer: "yes" });
  });

  it("closes with the last question when that was answered on another device", async () => {
    m.current = event(1, "scale", "How focused were you?", true);
    render(<InterviewWindow />);
    await wait(1000);
    act(() => m.listeners["prompt-resolved"]({ payload: "p_other" }));
    await wait(5000);
    expect(calls("interview_close")).toHaveLength(0);
    act(() => m.listeners["prompt-resolved"]({ payload: "p_1" }));
    fireEvent.keyDown(window, { key: "5" }); // too late: it has an answer
    await wait(5000);
    expect(calls("answer_prompt")).toHaveLength(0);
    expect(calls("interview_close")).toHaveLength(1);
  });

  it("shows the ordinary panel when the plain look is chosen", async () => {
    vi.mocked(getBoard).mockReturnValue({ style: "plain", panel: false, scheme: "classic", sound: "everywhere", volume: 0.5, fullScreen: "suggested", holdWhenBusy: true });
    m.current = event(0, "confirm", "Outside?", true);
    const { container } = render(<InterviewWindow />);
    await wait(100);
    expect(container.querySelector(".prompt-panel__content")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Sound/ })).toBeNull();
    // Leaving is not dismissing: only the way back to the small panel is offered.
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(screen.getByRole("button", { name: /Small panel/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /yes/i }));
    await wait(400);
    expect(calls("answer_prompt")[0][1]).toMatchObject({ id: "p_0", answer: "yes" });
    await wait(4000);
    expect(calls("interview_close")).toHaveLength(1);
  });

  it("moves between answers with the arrow keys and answers with Return", async () => {
    m.current = event(0, "scale", "How focused were you?");
    render(<InterviewWindow />);
    await wait(1000);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "1, not at all" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "3" }));
    fireEvent.click(document.activeElement!);
    await wait(400);
    expect(calls("answer_prompt")[0][1]).toMatchObject({ answer: "3" });
  });

  it("leaves the text for the buttons only below its last line", async () => {
    m.current = event(0, "text", "What next?");
    render(<InterviewWindow />);
    await wait(1000);
    const text = screen.getByRole<HTMLTextAreaElement>("textbox");
    fireEvent.change(text, { target: { value: "one\ntwo" } });
    text.setSelectionRange(1, 1);
    fireEvent.keyDown(text, { key: "ArrowDown" });
    expect(document.activeElement).toBe(text);
    expect(text.selectionStart).toBe(5);
    fireEvent.keyDown(text, { key: "ArrowLeft" }); // the field's own business
    expect(document.activeElement).toBe(text);
    text.setSelectionRange(5, 5);
    fireEvent.keyDown(text, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Next" }));
  });

  it("enlarges in proportion, but never past the screen or below the small panel", () => {
    expect(panelScale(1512, 900, 260)).toBeCloseTo((900 * 0.96) / 340);
    expect(panelScale(1512, 900, 560) * 560).toBeLessThanOrEqual(900);
    expect(panelScale(800, 1200, 260) * 420).toBeLessThanOrEqual(800);
    expect(panelScale(3840, 2160, 260)).toBe(3);
    expect(panelScale(1512, 900, 4000)).toBe(1);
  });

  it("runs the same way on the split-flap board", async () => {
    vi.mocked(getBoard).mockReturnValue({ style: "split-flap", panel: false, scheme: "classic", sound: "off", volume: 0.5, fullScreen: "suggested", holdWhenBusy: true });
    m.current = event(0, "confirm", "Outside?");
    render(<InterviewWindow />);
    await wait(100);
    fireEvent.keyDown(window, { key: "2" }); // not on the board yet
    await wait(1900);
    expect(calls("answer_prompt")).toHaveLength(0);
    fireEvent.keyDown(window, { key: "2" });
    await wait(400);
    expect(calls("answer_prompt")[0][1]).toMatchObject({ answer: "no", via: "choice" });
  });

  it("Escape leaves at once and carries typed text back to the panel", async () => {
    m.current = event(0, "text", "What next?");
    render(<InterviewWindow />);
    await wait(0);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "half" } });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(calls("interview_close")).toHaveLength(1);
    expect(calls("answer_prompt")).toHaveLength(0);
    expect(localStorage.getItem("cenno-handover")).toContain("half");
  });

  it("keeps the answer on screen when saving fails", async () => {
    m.current = event(0, "confirm", "Outside?");
    m.invoke.mockImplementation((c: string) =>
      c === "answer_prompt" ? Promise.reject(new Error("db locked")) : Promise.resolve(c === "interview_current" ? m.current : null));
    render(<InterviewWindow />);
    await wait(1000);
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    await wait(400);
    expect(screen.getByRole("alert").textContent).toContain("db locked");
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    await wait(400);
    expect(calls("answer_prompt")).toHaveLength(2);
  });

  it("uses the ordinary panel for a credential, without resizing the window", async () => {
    m.current = event(0, "secret", "API key");
    render(<InterviewWindow />);
    await wait(0);
    expect(document.querySelector(".interview__plain .prompt-panel")).toBeTruthy();
    expect(calls("resize_panel")).toHaveLength(0);
  });

  it("closes when there is nothing to ask, or the agent withdraws it", async () => {
    m.current = event(0, "scale", "Q?");
    render(<InterviewWindow />);
    await wait(0);
    act(() => m.listeners["dismiss-panel"]({ payload: null }));
    await wait(500);
    expect(calls("interview_close")).toHaveLength(0); // someone else's prompt
    m.current = null;
    act(() => m.listeners["dismiss-panel"]({ payload: null }));
    await wait(500);
    expect(calls("interview_close")).toHaveLength(1);
  });
});
