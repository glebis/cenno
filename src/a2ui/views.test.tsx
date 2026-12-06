import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { clearImageCache } from "./image";
import {
  TextView,
  ScaleView,
  ChipsView,
  CheckListView,
  ChoicePickerView,
  TextFieldView,
  ButtonView,
  DotsView,
  SliderView,
  DateTimeView,
  ImageView,
  TableView,
  MatrixView,
  StepScoreView,
  isStepScoreComplete,
  ImageChoiceView,
  imageChoiceColumns,
} from "./views";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

describe("TextView", () => {
  it("renders markdown strong", () => {
    render(<TextView markdown="is **bold**" role="body" />);
    expect(screen.getByText("bold").tagName).toBe("STRONG");
  });

  it("opens markdown links externally instead of navigating the panel", () => {
    // A plain <a href> click would replace the whole webview with the
    // linked page (Task 9 visual QA caught the panel turning into
    // example.com). Default must be prevented and the opener plugin used.
    render(<TextView markdown="see [the plan](https://example.com/plan)" />);
    const link = screen.getByRole("link", { name: "the plan" });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(openUrl).toHaveBeenCalledWith("https://example.com/plan");
  });

  it("renders GFM pipe tables as real table elements", () => {
    // Without remark-gfm a pipe table is emitted as literal text — the agent
    // benchmark summary in a panel came out as one run-on paragraph of pipes.
    const md = [
      "| tool | ok/runs | median s |",
      "| --- | ---: | ---: |",
      "| agent_browser | 120/120 | 1.33 |",
      "| ardia_cli | 120/120 | 0.72 |",
    ].join("\n");
    render(<TextView markdown={md} />);
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getByText("agent_browser").tagName).toBe("TD");
    expect(within(table).getAllByRole("columnheader")).toHaveLength(3);
  });

  it("renders GFM task lists and strikethrough", () => {
    render(<TextView markdown={"- [x] done\n- ~~dropped~~"} />);
    expect(screen.getByRole("checkbox", { hidden: true })).toBeTruthy();
    expect(screen.getByText("dropped").tagName).toBe("DEL");
  });
});

describe("ScaleView", () => {
  it("renders n targets and reports selection", () => {
    const onSelect = vi.fn();
    render(
      <ScaleView
        min={1}
        max={7}
        minLabel="not at all"
        maxLabel="completely"
        onSelect={onSelect}
      />,
    );
    expect(screen.getAllByRole("button")).toHaveLength(7);
    expect(screen.getByText("not at all")).toBeTruthy();
    expect(screen.getByText("completely")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    expect(onSelect).toHaveBeenCalledWith(5);
  });

  it("names the group from range and end labels", () => {
    render(
      <ScaleView
        min={1}
        max={7}
        minLabel="not at all"
        maxLabel="completely"
        onSelect={() => {}}
      />,
    );
    expect(
      screen.getByRole("group", { name: "1 (not at all) to 7 (completely)" }),
    ).toBeTruthy();
  });

  it("names the group from the range alone without end labels", () => {
    render(<ScaleView min={1} max={5} onSelect={() => {}} />);
    expect(screen.getByRole("group", { name: "1 to 5" })).toBeTruthy();
  });
});

describe("ChipsView", () => {
  const choices = [
    { label: "Deep work", value: "deep_work" },
    { label: "Meetings", value: "meetings" },
    { label: "Email", value: "email" },
    { label: "Wandering", value: "wandering" },
  ];

  it("renders choices as buttons and reports the chosen value", () => {
    const onSelect = vi.fn();
    render(<ChipsView choices={choices} onSelect={onSelect} />);
    expect(screen.getAllByRole("button")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Deep work" }));
    expect(onSelect).toHaveBeenCalledWith("deep_work");
  });

  it("shows pressed state on every selected chip (multi-select)", () => {
    render(
      <ChipsView
        choices={choices}
        selected={["deep_work", "email"]}
        onSelect={() => {}}
      />,
    );
    expect(screen.getAllByRole("button", { pressed: true })).toHaveLength(2);
    const pressed = (name: string) =>
      screen.getByRole("button", { name }).getAttribute("aria-pressed");
    expect(pressed("Deep work")).toBe("true");
    expect(pressed("Email")).toBe("true");
    expect(pressed("Meetings")).toBe("false");
    expect(pressed("Wandering")).toBe("false");
  });

  const moods = [
    { label: "Awful", value: "awful" },
    { label: "Bad", value: "bad" },
    { label: "Okay", value: "okay" },
    { label: "Good", value: "good" },
    { label: "Great", value: "great" },
  ];

  it("words variant: renders bare-word buttons WITHOUT the pill chip class", () => {
    render(<ChipsView choices={moods} variant="words" onSelect={() => {}} />);
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(5);
    for (const b of buttons) {
      expect(b.className).toContain("cenno-word");
      expect(b.className).not.toContain("cenno-chip");
    }
  });

  it("words variant: clicking a word still reports the option value", () => {
    const onSelect = vi.fn();
    render(<ChipsView choices={moods} variant="words" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "Great" }));
    expect(onSelect).toHaveBeenCalledWith("great");
  });

  it("words variant: multi-select aria-pressed still works", () => {
    render(
      <ChipsView
        choices={moods}
        variant="words"
        selected={["okay"]}
        onSelect={() => {}}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Okay" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "Bad" }).getAttribute("aria-pressed"),
    ).toBe("false");
  });
});

describe("CheckListView", () => {
  const choices = [
    { label: "Deep work", value: "deep" },
    { label: "Meetings", value: "meet" },
  ];

  it("renders radios with aria-checked for a single-select list", () => {
    render(
      <CheckListView
        choices={choices}
        selected={["meet"]}
        variant="single"
        onSelect={vi.fn()}
      />,
    );
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(radios[1].getAttribute("aria-checked")).toBe("true");
    expect(radios[0].getAttribute("aria-checked")).toBe("false");
  });

  it("reports the value, not the label, on click", () => {
    const onSelect = vi.fn();
    render(
      <CheckListView choices={choices} variant="single" onSelect={onSelect} />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Deep work" }));
    expect(onSelect).toHaveBeenCalledWith("deep");
  });

  it("renders checkboxes and toggles independently in multi-select", () => {
    const onSelect = vi.fn();
    render(
      <CheckListView
        choices={choices}
        selected={["deep"]}
        variant="multiple"
        onSelect={onSelect}
      />,
    );
    expect(
      screen.getAllByRole("checkbox")[0].getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("checkbox", { name: "Meetings" }));
    expect(onSelect).toHaveBeenCalledWith("meet");
  });

  it("moves selection with the arrow keys in a single-select list", () => {
    const onSelect = vi.fn();
    render(
      <CheckListView choices={choices} variant="single" onSelect={onSelect} />,
    );
    fireEvent.keyDown(screen.getByRole("radio", { name: "Deep work" }), {
      key: "ArrowDown",
    });
    expect(onSelect).toHaveBeenCalledWith("meet");
  });

  it("selects the focused row on Space and Enter", () => {
    const onSelect = vi.fn();
    render(
      <CheckListView choices={choices} variant="single" onSelect={onSelect} />,
    );
    const first = screen.getByRole("radio", { name: "Deep work" });
    fireEvent.keyDown(first, { key: " " });
    fireEvent.keyDown(first, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it("wraps arrow navigation at both ends", () => {
    const onSelect = vi.fn();
    render(
      <CheckListView choices={choices} variant="single" onSelect={onSelect} />,
    );
    // ArrowDown from the last row wraps to the first.
    fireEvent.keyDown(screen.getByRole("radio", { name: "Meetings" }), {
      key: "ArrowDown",
    });
    expect(onSelect).toHaveBeenLastCalledWith("deep");
    // ArrowUp from the first row wraps to the last.
    fireEvent.keyDown(screen.getByRole("radio", { name: "Deep work" }), {
      key: "ArrowUp",
    });
    expect(onSelect).toHaveBeenLastCalledWith("meet");
  });

  it("moves focus without selecting in a multi-select list", () => {
    const onSelect = vi.fn();
    render(
      <CheckListView
        choices={choices}
        variant="multiple"
        onSelect={onSelect}
      />,
    );
    const first = screen.getByRole("checkbox", { name: "Deep work" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(
      screen.getByRole("checkbox", { name: "Meetings" }),
    );
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps a single tab stop in a single-select list", () => {
    render(
      <CheckListView
        choices={choices}
        selected={["meet"]}
        variant="single"
        onSelect={vi.fn()}
      />,
    );
    expect(
      screen.getAllByRole("radio").map((r) => r.getAttribute("tabindex")),
    ).toEqual(["-1", "0"]);
  });

  it("falls back to the first row as the tab stop when nothing is selected", () => {
    render(
      <CheckListView choices={choices} variant="single" onSelect={vi.fn()} />,
    );
    expect(
      screen.getAllByRole("radio").map((r) => r.getAttribute("tabindex")),
    ).toEqual(["0", "-1"]);
  });

  it("keeps every row tabbable in a multi-select list", () => {
    render(
      <CheckListView
        choices={choices}
        variant="multiple"
        onSelect={vi.fn()}
      />,
    );
    expect(
      screen.getAllByRole("checkbox").map((r) => r.getAttribute("tabindex")),
    ).toEqual(["0", "0"]);
  });

  it("wraps the group in a radiogroup (single) or group (multiple)", () => {
    const { unmount } = render(
      <CheckListView
        choices={choices}
        variant="single"
        label="How was today?"
        onSelect={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("radiogroup", { name: "How was today?" }),
    ).toBeTruthy();
    unmount();
    render(
      <CheckListView
        choices={choices}
        variant="multiple"
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("group")).toBeTruthy();
  });

  it("keeps a 44px tap target per row", () => {
    const { container } = render(
      <CheckListView choices={choices} variant="single" onSelect={vi.fn()} />,
    );
    expect(container.querySelectorAll(".cenno-checklist__row")).toHaveLength(2);
  });
});

// displayStyle → view. `undefined` is what an omitted displayStyle parses to
// (`.optional()` wraps `.default("checkbox")`, so the schema default never
// materialises), and it must keep the shipped chip pills.
describe("ChoicePickerView (displayStyle)", () => {
  const choices = [
    { label: "Deep work", value: "deep" },
    { label: "Meetings", value: "meet" },
  ];

  it("keeps chips when displayStyle is omitted", () => {
    const { container } = render(
      <ChoicePickerView choices={choices} onSelect={vi.fn()} />,
    );
    expect(container.querySelector(".cenno-chips")).toBeTruthy();
    expect(container.querySelector(".cenno-checklist")).toBeNull();
  });

  it("keeps chips for an explicit displayStyle 'chips'", () => {
    const { container } = render(
      <ChoicePickerView
        choices={choices}
        displayStyle="chips"
        onSelect={vi.fn()}
      />,
    );
    expect(container.querySelector(".cenno-chips")).toBeTruthy();
    expect(container.querySelector(".cenno-checklist")).toBeNull();
  });

  it("renders the radio list for displayStyle 'checkbox'", () => {
    render(
      <ChoicePickerView
        choices={choices}
        displayStyle="checkbox"
        variant="mutuallyExclusive"
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getAllByRole("radio")).toHaveLength(2);
  });

  it("renders checkboxes for displayStyle 'checkbox' + multipleSelection", () => {
    render(
      <ChoicePickerView
        choices={choices}
        displayStyle="checkbox"
        variant="multipleSelection"
        selected={["deep"]}
        onSelect={vi.fn()}
      />,
    );
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    expect(boxes[0].getAttribute("aria-checked")).toBe("true");
  });

  it("keeps the words variant on chips even when displayStyle is 'checkbox'", () => {
    render(
      <ChoicePickerView
        choices={choices}
        displayStyle="checkbox"
        variant="words"
        onSelect={vi.fn()}
      />,
    );
    const first = screen.getAllByRole("button")[0];
    expect(first.className).toContain("cenno-word");
    expect(first.className).not.toContain("cenno-checklist__row");
  });
});

describe("TextFieldView", () => {
  it("submits on Enter, shows the mic when voice", () => {
    const onSubmit = vi.fn();
    const onMicToggle = vi.fn();
    render(
      <TextFieldView
        voice
        label="Your reply"
        onSubmit={onSubmit}
        onMicToggle={onMicToggle}
      />,
    );
    const mic = screen.getByRole("button", { name: "Dictate your answer" });
    expect(mic.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(mic);
    expect(onMicToggle).toHaveBeenCalledTimes(1);
    // the label is the input's accessible name (placeholder alone is fragile)
    const input = screen.getByRole("textbox", { name: "Your reply" });
    fireEvent.change(input, { target: { value: "deep work" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("deep work");
  });

  it("recording flips the mic state; the field stays editable", () => {
    render(
      <TextFieldView
        voice
        recording
        label="Your reply"
        onSubmit={vi.fn()}
        onMicToggle={vi.fn()}
      />,
    );
    const mic = screen.getByRole("button", { name: "Stop dictation" });
    expect(mic.getAttribute("aria-pressed")).toBe("true");
    expect(mic.className).toContain("cenno-field__mic--recording");
    const input = screen.getByRole("textbox", { name: "Your reply" });
    expect((input as HTMLInputElement).disabled).toBe(false);
  });

  it("voiceError renders the graceful error caption", () => {
    render(
      <TextFieldView
        voice
        voiceError="Microphone permission denied"
        label="Your reply"
        onSubmit={vi.fn()}
        onMicToggle={vi.fn()}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Microphone permission denied",
    );
  });

  it("mic without a toggle handler renders disabled", () => {
    render(<TextFieldView voice label="Your reply" onSubmit={vi.fn()} />);
    const mic = screen.getByRole("button", { name: "Dictate your answer" });
    expect((mic as HTMLButtonElement).disabled).toBe(true);
  });

  it("has no mic without voice and guards IME composition", () => {
    const onSubmit = vi.fn();
    render(<TextFieldView onSubmit={onSubmit} />);
    expect(
      screen.queryByRole("button", { name: "Dictate your answer" }),
    ).toBeNull();
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "おはよう" } });
    // Enter that confirms an IME composition must NOT submit
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("おはよう");
  });
});

describe("TextFieldView (secret)", () => {
  it("masks the value, suppresses the mic, and offers hold-to-reveal", () => {
    render(
      <TextFieldView
        obscured
        // voice is deliberately also passed: obscured must win, because a mic
        // would have a third-party speech service transcribe the credential.
        voice
        label="Paste your OpenAI key"
        onSubmit={vi.fn()}
      />,
    );
    const input = screen.getByRole("textbox", { name: "Paste your OpenAI key" });
    // Masked via the CSS class (`-webkit-text-security`), not an inline style:
    // React's CSSOM path drops unknown properties silently.
    expect(input.className).toContain("cenno-field__input--secret");
    expect(input.className).not.toContain("cenno-field__input--revealed");
    // No dictation affordance, even though `voice` was requested.
    expect(screen.queryByRole("button", { name: /dictat/i })).toBeNull();
    const reveal = screen.getByRole("button", {
      name: "Hold to show the value",
    });
    expect(reveal.getAttribute("aria-pressed")).toBe("false");
  });

  it("reveals only while held", () => {
    render(<TextFieldView obscured label="Key" onSubmit={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "Key" });
    const reveal = screen.getByRole("button", {
      name: "Hold to show the value",
    });
    fireEvent.mouseDown(reveal);
    expect(input.className).toContain("cenno-field__input--revealed");
    expect(
      screen.getByRole("button", { name: "Hide the value" }).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    fireEvent.mouseUp(reveal);
    expect(input.className).not.toContain("cenno-field__input--revealed");
  });

  it("reveals on Space held on the keyboard too", () => {
    render(<TextFieldView obscured label="Key" onSubmit={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "Key" });
    const reveal = screen.getByRole("button", {
      name: "Hold to show the value",
    });
    fireEvent.keyDown(reveal, { key: " " });
    expect(input.className).toContain("cenno-field__input--revealed");
    fireEvent.keyUp(reveal, { key: " " });
    expect(input.className).not.toContain("cenno-field__input--revealed");
  });

  it("re-masks if the pointer leaves or focus is lost while held", () => {
    render(<TextFieldView obscured label="Key" onSubmit={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "Key" });
    const reveal = screen.getByRole("button", {
      name: "Hold to show the value",
    });
    fireEvent.mouseDown(reveal);
    expect(input.className).toContain("cenno-field__input--revealed");
    fireEvent.mouseLeave(reveal);
    expect(input.className).not.toContain("cenno-field__input--revealed");
  });

  it("submits the typed credential on Enter", () => {
    const onSubmit = vi.fn();
    render(<TextFieldView obscured label="Key" onSubmit={onSubmit} />);
    const input = screen.getByRole("textbox", { name: "Key" });
    fireEvent.change(input, { target: { value: "sk-proj-abc123" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("sk-proj-abc123");
  });

  it("captions a format match", () => {
    render(
      <TextFieldView
        obscured
        label="Key"
        formatCheck={{ state: "match", message: "Looks like an OpenAI API key." }}
        onSubmit={vi.fn()}
      />,
    );
    const caption = screen.getByRole("status");
    expect(caption.textContent).toContain("Looks like an OpenAI API key.");
    expect(caption.className).not.toContain("warn");
  });

  it("captions a mismatch as a warning, and the field still submits", () => {
    const onSubmit = vi.fn();
    render(
      <TextFieldView
        obscured
        label="Key"
        formatCheck={{
          state: "mismatch",
          message: "Not the usual shape — saving anyway.",
        }}
        onSubmit={onSubmit}
      />,
    );
    const caption = screen.getByRole("status");
    expect(caption.className).toContain("cenno-field__format--warn");
    const input = screen.getByRole("textbox", { name: "Key" });
    fireEvent.change(input, { target: { value: "weird" } });
    fireEvent.keyDown(input, { key: "Enter" });
    // Warn, never block.
    expect(onSubmit).toHaveBeenCalledWith("weird");
  });

  it("says nothing for empty or unknown verdicts", () => {
    const { rerender } = render(
      <TextFieldView
        obscured
        label="Key"
        formatCheck={{ state: "empty", message: "" }}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    rerender(
      <TextFieldView
        obscured
        label="Key"
        formatCheck={{ state: "unknown", message: "" }}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("leaves an ordinary field unmasked with no reveal control", () => {
    render(<TextFieldView label="Your reply" onSubmit={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "Your reply" });
    expect(input.className).toBe("cenno-field__input");
    expect(input.className).not.toContain("--secret");
    expect(screen.queryByRole("button", { name: /show the value/i })).toBeNull();
  });
});

describe("ButtonView", () => {
  it("fires action", () => {
    const onClick = vi.fn();
    render(<ButtonView onClick={onClick}>Send</ButtonView>);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not fire when disabled", () => {
    const onClick = vi.fn();
    render(
      <ButtonView onClick={onClick} disabled>
        Send
      </ButtonView>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("quiet Send is text-only (no primary pill class) and still fires", () => {
    const onClick = vi.fn();
    render(
      <ButtonView variant="quiet" onClick={onClick}>
        Send
      </ButtonView>,
    );
    const btn = screen.getByRole("button", { name: "Send" });
    expect(btn.className).toContain("cenno-button--quiet");
    expect(btn.className).not.toContain("cenno-button--primary");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

// Adapters are covered by the Task 6 integration; this only proves the
// catalog module loads and registers the full component set.
describe("cennoCatalog", () => {
  it("exposes the cenno component set under cenno:catalog/v1", async () => {
    const { cennoCatalog } = await import("./catalog");
    expect(cennoCatalog.id).toBe("cenno:catalog/v1");
    expect([...cennoCatalog.components.keys()].sort()).toEqual([
      "Button",
      "ChoicePicker",
      "Column",
      "DateTimeInput",
      "Dots",
      "Image",
      "ImageChoice",
      "RatingMatrix",
      "Row",
      "Scale",
      "Slider",
      "StepScore",
      "Table",
      "Text",
      "TextField",
    ]);
  });
});

describe("SliderView", () => {
  it("renders a range input with bounds, step, and end labels", () => {
    render(
      <SliderView
        min={0}
        max={10}
        step={1}
        value={5}
        minLabel="little"
        maxLabel="a lot"
        onChange={() => {}}
        onCommit={() => {}}
      />,
    );
    const slider = screen.getByRole("slider");
    expect(slider.getAttribute("min")).toBe("0");
    expect(slider.getAttribute("max")).toBe("10");
    expect(slider.getAttribute("step")).toBe("1");
    expect((slider as HTMLInputElement).value).toBe("5");
    expect(screen.getByText("little")).toBeTruthy();
    expect(screen.getByText("a lot")).toBeTruthy();
  });

  it("names the slider from range and end labels when no label is given", () => {
    render(
      <SliderView
        min={0}
        max={10}
        minLabel="little"
        maxLabel="a lot"
        onChange={() => {}}
        onCommit={() => {}}
      />,
    );
    expect(
      screen.getByRole("slider", { name: "0 (little) to 10 (a lot)" }),
    ).toBeTruthy();
  });

  it("reports value changes while dragging without committing", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(
      <SliderView
        min={0}
        max={10}
        value={5}
        onChange={onChange}
        onCommit={onCommit}
      />,
    );
    fireEvent.change(screen.getByRole("slider"), { target: { value: "7" } });
    expect(onChange).toHaveBeenCalledWith(7);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("commits the current value on Enter (keyboard path)", () => {
    const onCommit = vi.fn();
    render(
      <SliderView
        min={0}
        max={10}
        value={5}
        onChange={() => {}}
        onCommit={onCommit}
      />,
    );
    const slider = screen.getByRole("slider");
    fireEvent.change(slider, { target: { value: "7" } });
    fireEvent.keyDown(slider, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(7);
  });

  it("does not commit on arrow keys (value still being chosen)", () => {
    const onCommit = vi.fn();
    render(
      <SliderView
        min={0}
        max={10}
        value={5}
        onChange={() => {}}
        onCommit={onCommit}
      />,
    );
    const slider = screen.getByRole("slider");
    // jsdom doesn't implement native range keyboard stepping; simulate the
    // value change the arrow press would cause, then the key events.
    fireEvent.change(slider, { target: { value: "6" } });
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("commits the settled value on pointer release", () => {
    const onCommit = vi.fn();
    render(
      <SliderView
        min={0}
        max={10}
        value={5}
        onChange={() => {}}
        onCommit={onCommit}
      />,
    );
    const slider = screen.getByRole("slider");
    fireEvent.change(slider, { target: { value: "7" } });
    fireEvent.pointerUp(slider);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(7);
  });
});

describe("DateTimeView", () => {
  it("renders a date input with bounds and reports changes", () => {
    const onChange = vi.fn();
    render(
      <DateTimeView
        kind="date"
        label="Remind me on"
        min="2026-06-10"
        max="2026-12-31"
        onChange={onChange}
        onSubmit={() => {}}
      />,
    );
    const input = screen.getByLabelText("Remind me on") as HTMLInputElement;
    expect(input.type).toBe("date");
    expect(input.getAttribute("min")).toBe("2026-06-10");
    expect(input.getAttribute("max")).toBe("2026-12-31");
    fireEvent.change(input, { target: { value: "2026-06-15" } });
    expect(onChange).toHaveBeenCalledWith("2026-06-15");
  });

  it("renders time and datetime-local kinds", () => {
    const { rerender } = render(
      <DateTimeView kind="time" label="t" onChange={() => {}} />,
    );
    expect((screen.getByLabelText("t") as HTMLInputElement).type).toBe("time");
    rerender(<DateTimeView kind="datetime" label="t" onChange={() => {}} />);
    expect((screen.getByLabelText("t") as HTMLInputElement).type).toBe(
      "datetime-local",
    );
  });

  it("submits the current value on Enter", () => {
    const onSubmit = vi.fn();
    render(
      <DateTimeView
        kind="date"
        label="Remind me on"
        value="2026-06-15"
        onChange={() => {}}
        onSubmit={onSubmit}
      />,
    );
    fireEvent.keyDown(screen.getByLabelText("Remind me on"), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("2026-06-15");
  });
});

const DATA_URI = "data:image/png;base64,iVBORw0KGgo=";

describe("ImageView", () => {
  it("renders the image with src, alt, fit, and variant", async () => {
    const { container } = render(
      <ImageView
        url={DATA_URI}
        description="two design options"
        fit="contain"
        variant="largeFeature"
      />,
    );
    const img = (await screen.findByRole("img", {
      name: "two design options",
    })) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(DATA_URI);
    // The variant now sizes the fixed BOX (was: the <img> itself), so the
    // panel cannot jump when the state changes.
    expect(container.querySelector(".cenno-image-box--largeFeature")).toBeTruthy();
    expect(img.style.objectFit).toBe("contain");
  });

  it("is hidden from assistive tech without a description", async () => {
    const { container } = render(<ImageView url={DATA_URI} />);
    await waitFor(() => expect(container.querySelector("img")).toBeTruthy());
    expect(screen.queryByRole("img")).toBeNull(); // alt="" → presentation
  });
});

describe("ImageView states", () => {
  beforeEach(() => {
    clearImageCache();
    vi.mocked(invoke).mockReset();
  });

  it("shows a placeholder while a local path resolves", async () => {
    vi.mocked(invoke).mockReturnValue(new Promise(() => {})); // never settles
    render(<ImageView url="/Users/x/a.png" />);
    expect(screen.getByTestId("image-loading")).toBeTruthy();
  });

  it("shows the image once a data: URI resolves", async () => {
    render(<ImageView url={DATA_URI} description="logo" />);
    const img = await screen.findByRole("img", { name: "logo" });
    expect(img.getAttribute("src")).toBe(DATA_URI);
  });

  it("names the reason when the path fails to load", async () => {
    vi.mocked(invoke).mockRejectedValue("file not found: /Users/x/a.png");
    render(<ImageView url="/Users/x/a.png" />);
    expect(await screen.findByText(/image failed to load — file not found/)).toBeTruthy();
  });

  it("says so when there is no image url at all", async () => {
    // Reachable from a payload whose `url` is not a string: catalog.tsx coerces
    // it to "" and this branch carries the message.
    render(<ImageView url="" />);
    expect(await screen.findByText(/image failed to load — no image URL/)).toBeTruthy();
  });

  it("keeps the description in the accessible name after a failure", async () => {
    // The visible text drops the description, so a screen-reader user would
    // otherwise not learn WHICH image failed.
    vi.mocked(invoke).mockRejectedValue("file not found: /Users/x/a.png");
    render(<ImageView url="/Users/x/a.png" description="floor plan" />);
    // The loading box is also role="img" ("Loading floor plan"), so wait for
    // the error state explicitly instead of matching whichever lands first.
    const box = await screen.findByTestId("image-error");
    expect(box.getAttribute("aria-label")).toContain("floor plan");
    expect(box.getAttribute("aria-label")).toContain("file not found");
  });

  it("rejects a remote URL in the panel instead of rendering blank", async () => {
    render(<ImageView url="https://example.com/a.png" />);
    expect(await screen.findByText(/remote images are not allowed/)).toBeTruthy();
  });

  it("falls back to the error state when a valid data: URI fails to decode", async () => {
    const { container } = render(<ImageView url="data:image/png;base64,AAAA" />);
    const img = await waitFor(() => {
      const el = container.querySelector("img");
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.error(img);
    expect(await screen.findByText(/image failed to load — failed to decode/)).toBeTruthy();
  });

  it("renders the SAME box in every state, so the panel cannot jump", async () => {
    // jsdom cannot measure layout, so this asserts the honest half: the box
    // element (class + testid) is identical in loading, ok and error. The
    // sizing half is CSS (`flex: none` on .cenno-image-box).
    const variants = ["icon", "avatar", "smallFeature", "mediumFeature", "largeFeature", "header"] as const;
    for (const variant of variants) {
      vi.mocked(invoke).mockReset();
      vi.mocked(invoke).mockReturnValue(new Promise(() => {})); // stays loading
      const loading = render(<ImageView url="/Users/x/a.png" variant={variant} />);
      const loadingBox = loading.container.querySelector(`.cenno-image-box--${variant}`);
      expect(loadingBox).toBeTruthy();
      const loadingClass = loadingBox!.className;
      loading.unmount();

      // The in-flight (never-settling) promise is cached per path, so the error
      // render would otherwise reuse it and hang in the loading state.
      clearImageCache();
      vi.mocked(invoke).mockReset();
      vi.mocked(invoke).mockRejectedValue("file not found: /Users/x/a.png");
      const err = render(<ImageView url="/Users/x/a.png" variant={variant} />);
      const errorBox = await err.findByTestId("image-error");
      expect(errorBox.className).toBe(loadingClass);
      err.unmount();
    }
  });
});

describe("TableView", () => {
  const columns = [
    { label: "Plan", align: "start" as const },
    { label: "Cost", align: "end" as const },
  ];
  const rows = [["free", "$0"], ["pro", "$20"]];

  // Reading a table often means reading down a column; a row-only wash gives
  // no help there. The class is set from header hover so the whole column
  // responds, and cleared when the pointer leaves the table.
  it("highlights the whole column while a header is hovered", () => {
    const { container } = render(
      <TableView columns={columns} rows={rows} />,
    );
    const head = screen.getByRole("columnheader", { name: "Cost" });
    fireEvent.mouseEnter(head);
    expect(container.querySelectorAll(".cenno-table .is-col-hover")).toHaveLength(
      rows.length + 1, // the header itself plus one cell per row
    );
    fireEvent.mouseLeave(screen.getByRole("table"));
    expect(container.querySelectorAll(".is-col-hover")).toHaveLength(0);
  });

  it("renders a real table with a header row and one row per record", () => {
    render(<TableView columns={columns} rows={rows} caption="Plans compared" />);
    expect(screen.getByRole("table", { name: "Plans compared" })).toBeTruthy();
    expect(screen.getAllByRole("columnheader")).toHaveLength(2);
    expect(screen.getAllByRole("row")).toHaveLength(3); // header + 2
  });

  it("applies per-column alignment so numbers line up", () => {
    render(<TableView columns={columns} rows={rows} />);
    expect(screen.getByRole("columnheader", { name: "Cost" }).className).toContain("is-end");
  });

  it("renders an em dash for a missing cell instead of a hole", () => {
    render(<TableView columns={columns} rows={[["free"]]} />);
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("wraps a long unbroken token instead of widening the panel", () => {
    const long = "a".repeat(80);
    const { container } = render(
      <TableView columns={[{ label: "Hash" }]} rows={[[long]]} />,
    );
    expect(container.querySelector(".cenno-table")?.className).toContain("cenno-table");
    expect(container.querySelector(".cenno-table__cell")?.getAttribute("style"))
      .toContain("break-word");
  });

  it("drops the header row when header is false, keeping the body", () => {
    render(<TableView header={false} columns={columns} rows={rows} />);
    expect(screen.queryAllByRole("columnheader")).toHaveLength(0);
    expect(screen.getAllByRole("row")).toHaveLength(2); // body only
  });

  it("marks a dense table so the rows tighten without losing the hairlines", () => {
    const { container } = render(<TableView columns={columns} rows={rows} dense />);
    expect(container.querySelector(".cenno-table")?.className).toContain("is-dense");
  });
});

describe("MatrixView", () => {
  const rows = [
    { value: "pace", label: "Pace" },
    { value: "useful", label: "Usefulness" },
  ];

  it("renders one row of numeral targets per item in matrix mode", () => {
    render(<MatrixView rows={rows} mode="matrix" min={1} max={3}
      onSelect={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getAllByRole("radiogroup")).toHaveLength(2);
    expect(screen.getAllByRole("radio")).toHaveLength(6);
  });

  it("reports the row value with the chosen number", () => {
    const onSelect = vi.fn();
    render(<MatrixView rows={rows} mode="matrix" min={1} max={3}
      onSelect={onSelect} onDone={vi.fn()} />);
    fireEvent.click(screen.getAllByRole("radio", { name: "3" })[1]);
    expect(onSelect).toHaveBeenCalledWith({ useful: 3 });
  });

  // The regression: tapping a row used to fire selectAction immediately, so the
  // panel closed on the FIRST vote and a 3-row evaluation could not be filled.
  it("does not answer until Done, and Done carries every rated row", () => {
    const onSelect = vi.fn();
    const onDone = vi.fn();
    render(<MatrixView rows={rows} mode="matrix" min={1} max={3}
      onSelect={onSelect} onDone={onDone} />);
    fireEvent.click(screen.getAllByRole("radio", { name: "3" })[0]);
    fireEvent.click(screen.getAllByRole("radio", { name: "2" })[1]);
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith({ pace: 3, useful: 2 });
  });

  // Rating every row on the same point is the common case; doing it row by
  // row is exactly the tedium the matrix exists to remove.
  it("a header click sets every row to that column", () => {
    const onDone = vi.fn();
    render(<MatrixView rows={rows} mode="matrix" min={1} max={3}
      onSelect={vi.fn()} onDone={onDone} />);
    fireEvent.click(screen.getByRole("button", { name: "Set every row to 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith({ pace: 2, useful: 2 });
  });

  it("a header click still leaves rows individually adjustable", () => {
    const onDone = vi.fn();
    render(<MatrixView rows={rows} mode="matrix" min={1} max={3}
      onSelect={vi.fn()} onDone={onDone} />);
    fireEvent.click(screen.getByRole("button", { name: "Set every row to 2" }));
    fireEvent.click(screen.getAllByRole("radio", { name: "3" })[1]);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith({ pace: 2, useful: 3 });
  });

  // The data model must never regress to "only the row just touched": a host
  // that never echoes an updateDataModel would then answer with the last tap
  // alone, losing every earlier rating.
  it("writes the whole accumulated map on each tap, not just the row touched", () => {
    const onSelect = vi.fn();
    render(<MatrixView rows={rows} mode="matrix" min={1} max={3}
      onSelect={onSelect} onDone={vi.fn()} />);
    fireEvent.click(screen.getAllByRole("radio", { name: "1" })[0]);
    fireEvent.click(screen.getAllByRole("radio", { name: "3" })[1]);
    expect(onSelect).toHaveBeenLastCalledWith({ pace: 1, useful: 3 });
  });

  // A payload may pre-seed `/items`, and a host that never echoes an
  // updateDataModel leaves that seed in `value` forever. If `value` won the
  // merge, the panel would answer with the seed and ignore every tap.
  it("a tap overrides a pre-seeded value the host never echoes", () => {
    const onDone = vi.fn();
    render(<MatrixView rows={rows} mode="matrix" min={1} max={3}
      value={{ pace: 1 }} onSelect={vi.fn()} onDone={onDone} />);
    fireEvent.click(screen.getAllByRole("radio", { name: "3" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith({ pace: 3 });
  });

  it("keeps Done disabled until at least one row is rated", () => {
    render(<MatrixView rows={rows} mode="matrix" min={1} max={3}
      onSelect={vi.fn()} onDone={vi.fn()} />);
    expect(
      (screen.getByRole("button", { name: "Done" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("submits a partial answer — rating some rows is a verdict", () => {
    const onDone = vi.fn();
    render(<MatrixView rows={rows} mode="matrix" min={1} max={3}
      value={{ pace: 2 }} onSelect={vi.fn()} onDone={onDone} />);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith({ pace: 2 });
  });

  it("sliders mode also waits for Done instead of answering on commit", () => {
    const onCommit = vi.fn();
    const onDone = vi.fn();
    render(<MatrixView rows={rows} mode="sliders" min={0} max={10}
      onSelect={vi.fn()} onCommit={onCommit} onDone={onDone} />);
    const sliders = screen.getAllByRole("slider");
    fireEvent.change(sliders[0], { target: { value: "7" } });
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith({ pace: 7 });
  });

  it("sliders mode shows an unrated row as unrated, not as the midpoint", () => {
    render(<MatrixView rows={rows} mode="sliders" min={1} max={5}
      onSelect={vi.fn()} onDone={vi.fn()} />);
    // Done is disabled until a row is rated, so a readout of "3" would make
    // the panel look answered when it is not.
    expect(screen.queryByText("3")).toBeNull();
    expect(screen.getAllByText("–")).toHaveLength(rows.length);
    fireEvent.change(screen.getAllByRole("slider")[0], { target: { value: "4" } });
    expect(screen.getByText("4")).toBeTruthy();
    expect(screen.getAllByText("–")).toHaveLength(rows.length - 1);
  });

  it("marks the bound values as checked", () => {
    render(<MatrixView rows={rows} mode="matrix" min={1} max={3}
      value={{ pace: 2 }} onSelect={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getAllByRole("radio")[1].getAttribute("aria-checked")).toBe("true");
  });

  it("renders a labelled slider per item in sliders mode", () => {
    const onSelect = vi.fn();
    render(<MatrixView rows={rows} mode="sliders" min={0} max={10}
      minLabel="low" maxLabel="high" onSelect={onSelect} onDone={vi.fn()} />);
    const sliders = screen.getAllByRole("slider");
    expect(sliders).toHaveLength(2);
    fireEvent.change(sliders[0], { target: { value: "7" } });
    expect(onSelect).toHaveBeenCalledWith({ pace: 7 });
  });

  it("shows end labels once, shared by every row", () => {
    render(<MatrixView rows={rows} mode="sliders" min={0} max={10}
      minLabel="not at all" maxLabel="completely" onSelect={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getAllByText("not at all")).toHaveLength(1);
    expect(screen.getAllByText("completely")).toHaveLength(1);
  });
});

describe("DotsView", () => {
  it("renders total dots with current active", () => {
    render(<DotsView step={2} total={3} />);
    const dots = screen.getAllByRole("listitem");
    expect(dots).toHaveLength(3);
    expect(dots[0].getAttribute("aria-current")).toBeNull();
    expect(dots[1].getAttribute("aria-current")).toBe("step");
    expect(dots[2].getAttribute("aria-current")).toBeNull();
  });
});

describe("imageChoiceColumns", () => {
  it("maps every count 1..10 to the documented column count", () => {
    const expected = [1, 2, 3, 2, 3, 3, 4, 4, 3, 5];
    for (let n = 1; n <= 10; n++) {
      expect(imageChoiceColumns(n)).toBe(expected[n - 1]);
    }
  });

  it("never returns a column count that orphans a single tile", () => {
    for (let n = 1; n <= 10; n++) {
      const cols = imageChoiceColumns(n);
      const lastRow = n % cols;
      expect(lastRow).not.toBe(1);
    }
  });
});

describe("ImageChoiceView", () => {
  const opts = [
    { value: "v1", label: "v1 · bold", image: "data:image/png;base64,AAAA" },
    { value: "v2", label: "v2 · quiet", image: "data:image/png;base64,BBBB" },
  ];

  beforeEach(() => {
    clearImageCache();
    vi.mocked(invoke).mockReset();
  });

  it("renders one radio per option with the label under the tile", () => {
    render(<ImageChoiceView options={opts} variant="mutuallyExclusive" onSelect={vi.fn()} />);
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.getByRole("radio", { name: /v1 · bold/ })).toBeTruthy();
  });

  it("reports the option value on click", () => {
    const onSelect = vi.fn();
    render(<ImageChoiceView options={opts} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("radio", { name: /v2/ }));
    expect(onSelect).toHaveBeenCalledWith("v2");
  });

  it("uses a square mark for multipleSelection", () => {
    const { container } = render(
      <ImageChoiceView options={opts} variant="multipleSelection" onSelect={vi.fn()} />,
    );
    expect(container.querySelectorAll(".cenno-ichoice__mark--square")).toHaveLength(2);
  });

  it("keeps a failed tile in the grid and selectable", async () => {
    vi.mocked(invoke).mockRejectedValue("file not found: /x/a.png");
    const onSelect = vi.fn();
    render(
      <ImageChoiceView
        options={[{ value: "broken", label: "broken", image: "/x/a.png" }]}
        onSelect={onSelect}
      />,
    );
    // The tile names the FILE and nothing else: the verdict is already carried
    // by the glyph, and stacking it pushed the one important line out of a
    // small box. The full loader string stays in `title`.
    expect(await screen.findByText("a.png")).toBeTruthy();
    expect(screen.queryByText(/file not found/)).toBeNull();
    const tile = screen.getByRole("radio", { name: /broken/ });
    expect(tile.querySelector(".cenno-ichoice__error")!.getAttribute("title")).toBe(
      "file not found: /x/a.png",
    );
    fireEvent.click(tile);
    expect(onSelect).toHaveBeenCalledWith("broken");
  });

  // A data: URI failure has no file to name, so the verdict is all a tile can
  // say — without it the tile would be a bare glyph.
  it("shows the verdict when a failure has no file name", async () => {
    vi.mocked(invoke).mockRejectedValue("could not decode: (no path) — the bytes are not an image");
    render(
      <ImageChoiceView
        options={[{ value: "bad", label: "bad", image: "/x/a.png" }]}
        onSelect={vi.fn()}
      />,
    );
    expect(
      await screen.findByText((_, el) => el?.className === "cenno-ichoice__error-status"
        && /could not decode/.test(el.textContent ?? "")),
    ).toBeTruthy();
  });

  it("applies the adaptive column count and 1fr tracks so tiles compress instead of collapsing", () => {
    const opts10 = Array.from({ length: 10 }, (_, i) => ({
      value: `v${i}`, image: "data:image/png;base64,AAAA",
    }));
    const { container } = render(<ImageChoiceView options={opts10} onSelect={vi.fn()} />);
    const grid = container.querySelector<HTMLElement>(".cenno-ichoice")!;
    expect(grid.style.getPropertyValue("--cenno-ichoice-cols")).toBe("5");
    expect(getComputedStyle(grid).gridTemplateColumns).toMatch(/1fr/);
  });
});

describe("StepScoreView", () => {
  const dimensions = [
    { value: "wait", label: "wait", max: 3 },
    { value: "sensitivity", label: "Sensitivity", max: 3, decisive: true },
    { value: "cap", label: "capacity", max: 3 },
  ];
  const flags = [
    { value: "necessary", label: "necessary" },
    { value: "policy_gate", label: "policy gate" },
  ];
  const answerAll = () => {
    for (const d of dimensions) {
      const group = screen.getByRole("radiogroup", { name: d.label });
      fireEvent.click(within(group).getByRole("radio", { name: "2" }));
    }
  };

  it("shows the step being scored", () => {
    render(<StepScoreView step="Review PRs" dimensions={dimensions}
      onSelect={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getByText("Review PRs")).toBeTruthy();
  });

  it("renders one 0..max radiogroup per dimension", () => {
    render(<StepScoreView step="s" dimensions={dimensions}
      onSelect={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getAllByRole("radiogroup")).toHaveLength(3);
    expect(screen.getAllByRole("radio")).toHaveLength(12);
  });

  // The decisive dimension is the one the diagnostic ranks on; it leads the
  // panel whatever order the payload lists it in.
  it("puts the decisive dimension first and marks it", () => {
    render(<StepScoreView step="s" dimensions={dimensions}
      onSelect={vi.fn()} onDone={vi.fn()} />);
    const groups = screen.getAllByRole("radiogroup");
    expect(groups[0].getAttribute("aria-label")).toBe("Sensitivity");
    expect(groups[0].closest(".is-decisive")).toBeTruthy();
    expect(groups[1].closest(".is-decisive")).toBeNull();
  });

  it("writes the whole draft on each tap, flags included as false", () => {
    const onSelect = vi.fn();
    render(<StepScoreView step="s" dimensions={dimensions} flags={flags}
      onSelect={onSelect} onDone={vi.fn()} />);
    const wait = screen.getByRole("radiogroup", { name: "wait" });
    fireEvent.click(within(wait).getByRole("radio", { name: "1" }));
    const cap = screen.getByRole("radiogroup", { name: "capacity" });
    fireEvent.click(within(cap).getByRole("radio", { name: "3" }));
    expect(onSelect).toHaveBeenLastCalledWith({
      wait: 1, cap: 3, necessary: false, policy_gate: false,
    });
  });

  it("toggles a flag chip and carries it in the answer", () => {
    const onDone = vi.fn();
    render(<StepScoreView step="s" dimensions={dimensions} flags={flags}
      onSelect={vi.fn()} onDone={onDone} />);
    const chip = screen.getByRole("button", { name: "policy gate" });
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    answerAll();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith({
      wait: 2, sensitivity: 2, cap: 2, necessary: false, policy_gate: true,
    });
  });

  it("does not answer from a tap — only Done completes the prompt", () => {
    const onDone = vi.fn();
    render(<StepScoreView step="s" dimensions={dimensions}
      onSelect={vi.fn()} onDone={onDone} />);
    answerAll();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("a tap overrides a pre-seeded value the host never echoes", () => {
    const onDone = vi.fn();
    render(<StepScoreView step="s" dimensions={dimensions}
      value={{ wait: 0, sensitivity: 3, cap: 1 }}
      onSelect={vi.fn()} onDone={onDone} />);
    const sens = screen.getByRole("radiogroup", { name: "Sensitivity" });
    expect(within(sens).getByRole("radio", { name: "3" }).getAttribute("aria-checked"))
      .toBe("true");
    fireEvent.click(within(sens).getByRole("radio", { name: "1" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith({ wait: 0, sensitivity: 1, cap: 1 });
  });

  // Two taps landing before React re-renders (fast taps, key repeat) must
  // both count; merging into the render's stale draft dropped the first.
  it("keeps every score when taps land in the same frame", () => {
    const onDone = vi.fn();
    render(<StepScoreView step="s" dimensions={dimensions}
      onSelect={vi.fn()} onDone={onDone} />);
    const radios = dimensions.map((d) =>
      within(screen.getByRole("radiogroup", { name: d.label })).getByRole("radio", { name: "1" }));
    act(() => radios.forEach((r) => r.click()));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith({ wait: 1, sensitivity: 1, cap: 1 });
  });

  it("uses the payload's done label (e.g. Next inside a sequence)", () => {
    render(<StepScoreView step="s" dimensions={dimensions} doneLabel="Next"
      onSelect={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Next" })).toBeTruthy();
  });
});

describe("isStepScoreComplete", () => {
  const dims = [
    { value: "sensitivity", label: "S", max: 3, decisive: true },
    { value: "wait", label: "W", max: 3 },
  ];

  it("is incomplete with nothing scored", () => {
    expect(isStepScoreComplete({}, dims)).toBe(false);
  });

  it("is complete once every dimension has a score", () => {
    expect(isStepScoreComplete({ sensitivity: 0, wait: 2 }, dims)).toBe(true);
  });

  it("ignores flags and stray keys when judging completeness", () => {
    expect(isStepScoreComplete({ necessary: true, bogus: 3 }, dims)).toBe(false);
  });
});
