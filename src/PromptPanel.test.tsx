import { render, screen, fireEvent, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, it, expect, vi, type MockInstance } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import PromptPanel, { Prompt } from "./PromptPanel";
import { PANEL_MAX_HEIGHT } from "./panelResize";

// PromptPanel's mount effect measures the content and invokes resize_panel
// (panelResize.ts); outside Tauri the real invoke would throw.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve()),
}));

// Every panel now carries the voice-capable free-form escape hatch, so the
// dictation hook (src/voice.ts) subscribes on mount in every test.
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

const base: Prompt = {
  id: "p_1",
  title: "Check-in",
  body_md: "How is **focus**?",
  input: { kind: "text" },
};

describe("PromptPanel", () => {
  beforeEach(() => {
    // Reset, not just clear: a test that swaps in a rejecting implementation
    // must not leak it into the next one if it fails before restoring.
    vi.mocked(invoke).mockReset().mockImplementation(() => Promise.resolve());
  });

  it("opens a supplied source only on click by prompt id", () => {
    const onAnswer = vi.fn();
    const { rerender } = render(<PromptPanel prompt={base} onAnswer={onAnswer} />);
    expect(screen.queryByRole("button", { name: /open original session/i })).toBeNull();
    rerender(<PromptPanel prompt={{ ...base, source_session: { provider: "claude_desktop" } }} onAnswer={onAnswer} />);
    expect(invoke).not.toHaveBeenCalledWith("open_source_session", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Open original session in Claude Desktop" }));
    expect(invoke).toHaveBeenCalledWith("open_source_session", { id: "p_1" });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("shows why opening the source failed in the panel, and clears it on retry", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) =>
      cmd === "open_source_session" ? Promise.reject("nope") : Promise.resolve(),
    );
    render(<PromptPanel prompt={{ ...base, source_session: { provider: "codex" } }} onAnswer={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Open original session in Codex" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Couldn’t open the session in Codex. Check that Codex is installed and signed in, then try again.",
    );
    vi.mocked(invoke).mockImplementation(() => Promise.resolve());
    fireEvent.click(screen.getByRole("button", { name: "Try opening the original session in Codex again" }));
    await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole("button", { name: "Open original session in Codex" })).toBeTruthy();
  });

  it("puts the source button first in the right-hand group, so only it takes the auto margin", () => {
    render(
      <PromptPanel
        prompt={{ ...base, muted: true, source_session: { provider: "codex" } }}
        onAnswer={() => {}}
        onReadAloud={() => {}}
      />,
    );
    const source = screen.getByRole("button", { name: "Open original session in Codex" });
    const read = screen.getByRole("button", { name: "Read aloud" });
    expect(source.classList.contains("prompt-panel__source")).toBe(true);
    // App.css zeroes the auto margin on the button that directly follows.
    expect(source.nextElementSibling).toBe(read);
  });

  it("renders title and markdown body", () => {
    render(<PromptPanel prompt={base} onAnswer={() => {}} />);
    expect(screen.getByText("Check-in")).toBeTruthy();
    expect(screen.getByText("focus").tagName).toBe("STRONG");
  });

  it("submits typed answer", () => {
    const onAnswer = vi.fn();
    render(<PromptPanel prompt={base} onAnswer={onAnswer} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "deep" } });
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    expect(onAnswer).toHaveBeenCalledWith("p_1", "deep", "text");
  });

  it("renders choice chips and answers on tap", () => {
    const onAnswer = vi.fn();
    const prompt: Prompt = {
      ...base,
      id: "p_2",
      input: { kind: "choice" },
      choices: ["Deep work", "Email"],
    };
    render(<PromptPanel prompt={prompt} onAnswer={onAnswer} />);
    // Scope to the surface so the always-present chrome ✕ doesn't count.
    const surface = document.querySelector(".prompt-panel__content")!;
    // Two chips plus the escape hatch's mic and Send.
    const chips = within(surface as HTMLElement).getAllByRole("button");
    expect(chips).toHaveLength(4);
    expect(screen.getByRole("button", { name: "Deep work" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Email" }));
    expect(onAnswer).toHaveBeenCalledWith("p_2", "Email", "choice");
  });

  it("renders 7 scale numerals and answers with the stringified numeral", () => {
    const onAnswer = vi.fn();
    const prompt: Prompt = { ...base, id: "p_3", input: { kind: "scale" } };
    const { container } = render(
      <PromptPanel prompt={prompt} onAnswer={onAnswer} />,
    );
    expect(container.querySelectorAll(".cenno-scale__num")).toHaveLength(7);
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    expect(onAnswer).toHaveBeenCalledWith("p_3", "5", "choice");
  });

  it("renders confirm Yes/No; No answers 'no'", () => {
    const onAnswer = vi.fn();
    const prompt: Prompt = { ...base, id: "p_4", input: { kind: "confirm" } };
    render(<PromptPanel prompt={prompt} onAnswer={onAnswer} />);
    expect(screen.getByRole("button", { name: "Yes" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    expect(onAnswer).toHaveBeenCalledWith("p_4", "no", "choice");
  });

  it("renders progress dots", () => {
    const prompt: Prompt = {
      ...base,
      id: "p_5",
      progress: { step: 2, total: 3 },
    };
    const { container } = render(
      <PromptPanel prompt={prompt} onAnswer={() => {}} />,
    );
    expect(container.querySelectorAll(".cenno-dot")).toHaveLength(3);
  });

  describe("dots pinned to the bottom edge", () => {
    // jsdom can't compute layout, so we assert the structural hooks that pin
    // the dots: the content wrapper and the A2UI columns are full-height flex
    // columns, and the dots carry the .cenno-dots class whose CSS sets
    // margin-top:auto (visual confirmed in Task 5).
    it("a prompt with progress renders 3 dots in a pinned dots container", () => {
      const prompt: Prompt = {
        ...base,
        id: "p_dots",
        progress: { step: 2, total: 3 },
      };
      const { container } = render(
        <PromptPanel prompt={prompt} onAnswer={() => {}} />,
      );
      const dots = container.querySelector(".cenno-dots");
      expect(dots).toBeTruthy();
      expect(dots!.querySelectorAll(".cenno-dot")).toHaveLength(3);
      // The flex chain that lets margin-top:auto push the dots down: content
      // wrapper → root Column → col Column are all present as flex columns.
      expect(container.querySelector(".prompt-panel__content")).toBeTruthy();
      expect(container.querySelectorAll(".cenno-column").length).toBeGreaterThanOrEqual(2);
      // Dots are the LAST child of the inner column so margin-top:auto pins
      // them to the bottom (content sits above).
      const innerCol = container.querySelectorAll(".cenno-column")[1];
      expect(innerCol.lastElementChild).toBe(dots);
    });

    it("a prompt without progress renders no dots container", () => {
      const { container } = render(
        <PromptPanel prompt={{ ...base, id: "p_no_dots" }} onAnswer={() => {}} />,
      );
      expect(container.querySelector(".cenno-dots")).toBeNull();
    });
  });

  it("sets data-flow on the panel root from prompt.flow", () => {
    const prompt: Prompt = { ...base, id: "p_6", flow: "mood" };
    const { container } = render(
      <PromptPanel prompt={prompt} onAnswer={() => {}} />,
    );
    expect(container.querySelector('[data-flow="mood"]')).toBeTruthy();
  });

  it("renders a native a2ui payload instead of the desugared prompt", () => {
    const prompt: Prompt = {
      ...base,
      id: "p_7",
      a2ui: [
        {
          version: "v0.9",
          createSurface: { surfaceId: "main", catalogId: "cenno:catalog/v1" },
        },
        {
          version: "v0.9",
          updateComponents: {
            surfaceId: "main",
            components: [
              { id: "root", component: "Column", children: ["custom"] },
              { id: "custom", component: "Text", text: "custom surface" },
            ],
          },
        },
      ],
    };
    render(<PromptPanel prompt={prompt} onAnswer={() => {}} />);
    expect(screen.getByText("custom surface")).toBeTruthy();
    // The desugared title must NOT render — the native payload replaces it.
    expect(screen.queryByText("Check-in")).toBeNull();
  });

  it("defaults data-flow to question when flow is absent", () => {
    const { container } = render(
      <PromptPanel prompt={base} onAnswer={() => {}} />,
    );
    expect(container.querySelector('[data-flow="question"]')).toBeTruthy();
  });

  it("colors a flow-less prompt by its agent", () => {
    const { container } = render(
      <PromptPanel
        prompt={{ ...base, id: "p_agent_claude", agent: "claude-code" }}
        onAnswer={() => {}}
      />,
    );
    const root = container.querySelector(".prompt-panel") as HTMLElement;
    expect(root.dataset.agentColor).toBe("true");
    // Claude's built-in hue (see panelColor.ts), not the question blue.
    expect(root.style.getPropertyValue("--cenno-surface")).toBe("#A8482B");
    // Flow still drives layout/semantics.
    expect(root.getAttribute("data-flow")).toBe("question");
  });

  it("gives two flow-less agents different colors", () => {
    const colorFor = (id: string, agent: string) => {
      const { container, unmount } = render(
        <PromptPanel prompt={{ ...base, id, agent }} onAnswer={() => {}} />,
      );
      const root = container.querySelector(".prompt-panel") as HTMLElement;
      const color = root.style.getPropertyValue("--cenno-surface");
      unmount();
      return color;
    };
    const claude = colorFor("p_c", "claude-code");
    const codex = colorFor("p_x", "codex");
    expect(claude).not.toBe(codex);
    expect(colorFor("p_c2", "claude-code")).toBe(claude); // stable per agent
  });

  it("keeps the flow color when the agent also sends a flow", () => {
    const { container } = render(
      <PromptPanel
        prompt={{
          ...base,
          id: "p_agent_flow",
          agent: "claude-code",
          flow: "ema",
        }}
        onAnswer={() => {}}
      />,
    );
    const root = container.querySelector(".prompt-panel") as HTMLElement;
    expect(root.dataset.agentColor).toBeUndefined();
    expect(root.style.getPropertyValue("--cenno-surface")).toBe("");
    expect(root.getAttribute("data-flow")).toBe("ema");
  });

  it("renders an a2ui payload that targets a non-'main' surfaceId", () => {
    const prompt: Prompt = {
      ...base,
      id: "p_8",
      a2ui: [
        { createSurface: { surfaceId: "alt", catalogId: "cenno:catalog/v1" } },
        {
          updateComponents: {
            surfaceId: "alt",
            components: [
              { id: "root", component: "Column", children: ["t"] },
              { id: "t", component: "Text", text: "alt surface" },
            ],
          },
        },
      ],
    };
    render(<PromptPanel prompt={prompt} onAnswer={() => {}} />);
    expect(screen.getByText("alt surface")).toBeTruthy();
  });

  it("falls back to the desugared prompt when a guard-valid a2ui payload cannot render", () => {
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const onAnswer = vi.fn();
    // Guard-shape-valid (array, createSurface with the right catalog,
    // components array) but render-breaking: no component connects to the
    // "root" id the renderer mounts.
    const prompt: Prompt = {
      ...base,
      id: "p_9",
      a2ui: [
        { createSurface: { surfaceId: "main", catalogId: "cenno:catalog/v1" } },
        {
          updateComponents: {
            surfaceId: "main",
            components: [{ id: "orphan", component: "Text", text: "never shown" }],
          },
        },
      ],
    };
    render(<PromptPanel prompt={prompt} onAnswer={onAnswer} />);
    // Falls back to desugar(prompt): title renders instead of a blank panel.
    expect(screen.getByText("Check-in")).toBeTruthy();
    expect(screen.queryByText("never shown")).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
    // The fallback is fully usable: submit still answers the prompt.
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "ok" } });
    fireEvent.click(screen.getByRole("button", { name: /send/i }));
    expect(onAnswer).toHaveBeenCalledWith("p_9", "ok", "text");
    errorSpy.mockRestore();
  });

  describe("panel chrome", () => {
    it("renders the cenno wordmark and a Dismiss button", () => {
      render(<PromptPanel prompt={base} onAnswer={() => {}} />);
      expect(screen.getByText("cenno")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    });

    it("calls onDismiss with the prompt id when ✕ is clicked", () => {
      const onDismiss = vi.fn();
      render(
        <PromptPanel prompt={base} onAnswer={() => {}} onDismiss={onDismiss} />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(onDismiss).toHaveBeenCalledWith("p_1");
    });

    it("renders chrome around a native a2ui payload too", () => {
      const prompt: Prompt = {
        ...base,
        id: "p_chrome_a2ui",
        a2ui: [
          { createSurface: { surfaceId: "main", catalogId: "cenno:catalog/v1" } },
          {
            updateComponents: {
              surfaceId: "main",
              components: [
                { id: "root", component: "Column", children: ["t"] },
                { id: "t", component: "Text", text: "rich surface" },
              ],
            },
          },
        ],
      };
      render(<PromptPanel prompt={prompt} onAnswer={() => {}} />);
      expect(screen.getByText("rich surface")).toBeTruthy();
      expect(screen.getByText("cenno")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    });
  });

  describe("content-driven panel height", () => {
    // jsdom has no layout: stub the content wrapper's natural height and
    // make rAF synchronous so the post-mount measure runs inside render().
    let scrollHeightSpy: MockInstance<() => number>;

    beforeEach(() => {
      scrollHeightSpy = vi.spyOn(Element.prototype, "scrollHeight", "get");
      vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });
      vi.stubGlobal("cancelAnimationFrame", () => {});
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      scrollHeightSpy.mockRestore();
    });

    it("invokes resize_panel with a fitting height for a tall prompt", () => {
      // A tall EMA-style prompt (long title/body + scale + dots) measures
      // well past the max — the request must arrive already clamped.
      scrollHeightSpy.mockReturnValue(700);
      const prompt: Prompt = {
        ...base,
        id: "p_tall",
        flow: "ema",
        input: { kind: "scale" },
        progress: { step: 2, total: 5 },
      };
      render(<PromptPanel prompt={prompt} onAnswer={() => {}} />);
      expect(invoke).toHaveBeenCalledWith("resize_panel", {
        height: PANEL_MAX_HEIGHT,
      });
    });

    it("does not invoke resize_panel when content already fits the window", () => {
      // Desired (300, already in-band) within 4px of the current window
      // height (302) — no native resize round-trip.
      vi.stubGlobal("innerHeight", 302);
      scrollHeightSpy.mockReturnValue(300);
      render(<PromptPanel prompt={{ ...base, id: "p_fit" }} onAnswer={() => {}} />);
      expect(invoke).not.toHaveBeenCalledWith(
        "resize_panel",
        expect.anything(),
      );
    });
  });
});

describe("free-form escape hatch", () => {
  it("every closed panel offers a free-form text/voice answer", () => {
    for (const kind of ["choice", "scale", "confirm"] as const) {
      const onAnswer = vi.fn();
      const { unmount } = render(
        <PromptPanel
          prompt={{ ...base, id: "p_free", input: { kind }, choices: ["a"] }}
          onAnswer={onAnswer}
        />,
      );
      fireEvent.change(screen.getByRole("textbox"), {
        target: { value: "in my own words" },
      });
      fireEvent.click(screen.getByRole("button", { name: /send/i }));
      expect(onAnswer).toHaveBeenCalledWith(
        "p_free",
        "in my own words",
        "voice_text",
      );
      unmount();
    }
  });});

describe("answer encoding through the real panel", () => {
  // The unit tests for RatingMatrix bind a value and assert the VIEW's
  // callback — they never exercise `String(raw)` in PromptPanel, which is what
  // actually reaches the agent. Task 7's worker found that the matrix answer
  // arrived as "[object Object]" while every view-level test still passed, so
  // this test exists to make that class of bug impossible to ship silently.
  it("delivers a matrix answer as JSON an agent can parse, not [object Object]", () => {
    const onAnswer = vi.fn();
    const prompt: Prompt = {
      ...base,
      id: "p_matrix",
      a2ui: [
        {
          version: "v0.9",
          createSurface: { surfaceId: "main", catalogId: "cenno:catalog/v1" },
        },
        {
          version: "v0.9",
          updateComponents: {
            surfaceId: "main",
            components: [
              { id: "root", component: "Column", children: ["m"] },
              {
                id: "m",
                component: "RatingMatrix",
                mode: "matrix",
                rows: [
                  { value: "pace", label: "Pace" },
                  { value: "useful", label: "Usefulness" },
                ],
                min: 1,
                max: 3,
                value: { path: "/items" },
                selectAction: {
                  event: {
                    name: "submit-matrix",
                    context: { value: { path: "/items" }, via: "choice" },
                  },
                },
              },
            ],
          },
        },
        {
          version: "v0.9",
          updateDataModel: { surfaceId: "main", path: "/items", value: {} },
        },
      ],
    };
    render(<PromptPanel prompt={prompt} onAnswer={onAnswer} />);

    // Second numeral of the second row = "useful" 3.
    fireEvent.click(screen.getAllByRole("radio", { name: "3" })[1]);
    // Rating a row must NOT answer: the panel stays open for the other rows.
    expect(onAnswer).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onAnswer).toHaveBeenCalledTimes(1);
    const [, answer, via] = onAnswer.mock.calls[0];
    expect(via).toBe("choice");
    expect(answer).not.toContain("[object Object]");
    expect(JSON.parse(answer)).toEqual({ useful: 3 });
  });

  // Rating one row and then another is the whole point of the component. If
  // Done's single `setValue(all)` does not land before `selectAction` resolves
  // its {path} context, the answer carries only the LAST row — the panel looks
  // right and quietly loses every earlier rating.
  it("delivers every rated row, not just the last one", () => {
    const onAnswer = vi.fn();
    const prompt: Prompt = {
      ...base,
      id: "p_matrix2",
      a2ui: [
        {
          version: "v0.9",
          createSurface: { surfaceId: "main", catalogId: "cenno:catalog/v1" },
        },
        {
          version: "v0.9",
          updateComponents: {
            surfaceId: "main",
            components: [
              { id: "root", component: "Column", children: ["m"] },
              {
                id: "m",
                component: "RatingMatrix",
                mode: "matrix",
                rows: [
                  { value: "pace", label: "Pace" },
                  { value: "useful", label: "Usefulness" },
                ],
                min: 1,
                max: 3,
                value: { path: "/items" },
                selectAction: {
                  event: {
                    name: "submit-matrix",
                    context: { value: { path: "/items" }, via: "choice" },
                  },
                },
              },
            ],
          },
        },
        {
          version: "v0.9",
          updateDataModel: { surfaceId: "main", path: "/items", value: {} },
        },
      ],
    };
    render(<PromptPanel prompt={prompt} onAnswer={onAnswer} />);

    fireEvent.click(screen.getAllByRole("radio", { name: "1" })[0]); // pace 1
    fireEvent.click(screen.getAllByRole("radio", { name: "3" })[1]); // useful 3
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(JSON.parse(onAnswer.mock.calls[0][1])).toEqual({ pace: 1, useful: 3 });
  });
});

describe("multi-selection flattening", () => {
  // Taking ctx.value[0] discarded every selection but the first: a
  // multipleSelection panel answered "a" whether one option was picked or
  // three. The guard rejects commas in option VALUES for exactly this reason
  // (a2ui_guard.rs: check_no_comma_values), so the join here is unambiguous.
  const multiPrompt = (values: string[], seed: string[]): Prompt => ({
    ...base,
    id: "p_multi",
    a2ui: [
      {
        version: "v0.9",
        createSurface: { surfaceId: "main", catalogId: "cenno:catalog/v1" },
      },
      {
        version: "v0.9",
        updateComponents: {
          surfaceId: "main",
          components: [
            { id: "root", component: "Column", children: ["p"] },
            {
              id: "p",
              component: "ChoicePicker",
              displayStyle: "checkbox",
              variant: "multipleSelection",
              options: values.map((v) => ({ label: v, value: v })),
              value: { path: "/pick" },
              selectAction: {
                event: {
                  name: "submit-pick",
                  context: { value: { path: "/pick" }, via: "choice" },
                },
              },
            },
          ],
        },
      },
      {
        version: "v0.9",
        updateDataModel: {
          surfaceId: "main",
          path: "/pick",
          value: seed,
        },
      },
    ],
  });

  it("joins several selections instead of keeping only the first", () => {
    const onAnswer = vi.fn();
    render(<PromptPanel prompt={multiPrompt(["a", "b", "c"], ["a"])} onAnswer={onAnswer} />);
    // First is pre-seeded by the data model; add the other two.
    fireEvent.click(screen.getByRole("checkbox", { name: "b" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "c" }));
    const [, answer, via] = onAnswer.mock.calls.at(-1)!;
    expect(via).toBe("choice");
    expect(answer.split(",").sort()).toEqual(["a", "b", "c"]);
  });

  it("still answers a single selection as a bare token, not a 1-item join", () => {
    const onAnswer = vi.fn();
    render(<PromptPanel prompt={multiPrompt(["only"], [])} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "only" }));
    expect(onAnswer.mock.calls.at(-1)![1]).toBe("only");
  });
});
