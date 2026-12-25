// Site build: stands in for cenno's Rust side while the full-screen interview
// runs in a browser. It asks a fixed set of questions, keeps the answers in
// memory, and hands them to the landing page. Nothing is sent or stored.
import type { PromptEvent } from "@app/promptEvent";
import { VOICE_EVENT } from "@app/voice";

type Handler = (event: { payload: unknown }) => void;

const params = new URLSearchParams(location.search);
const TITLE = "Evening check-in";

type Question = { title: string; kind: string; choices?: string[]; flow: PromptEvent["request"]["flow"] };
const QUESTIONS: Question[] = [
  { title: "How rested did you feel this morning?", kind: "scale", flow: "ema" },
  { title: "What took most of your energy today?", kind: "choice", choices: ["Deep work", "Meetings", "People", "Worry"], flow: "question" },
  { title: "Did you get outside in daylight?", kind: "confirm", flow: "reminder" },
  { title: "What would you like to remember from today?", kind: "text", flow: "ambient" },
];

const listeners = new Map<string, Set<Handler>>();
const answers: { answer: string; via: string; elapsed_s: number }[] = [];
let index = 0;
let askedAt = performance.now();
let closed = false;

function emit(name: string, payload: unknown): void {
  listeners.get(name)?.forEach((handler) => handler({ payload }));
}

function current(): PromptEvent | null {
  const q = QUESTIONS[index];
  if (!q) return null;
  const total = QUESTIONS.length;
  return {
    id: `demo_${index}`,
    remaining_s: 600,
    request: {
      title: q.title,
      body_md: "",
      input: { kind: q.kind },
      choices: q.choices,
      flow: q.flow,
      agent: "claude-code",
      progress: { step: index + 1, total },
    },
    seq: { index, total, last: index === total - 1, run: "demo", title: TITLE, full_screen: false },
  };
}

function answer(args: { id: string; answer: string; via: string }): boolean {
  if (args.id !== `demo_${index}`) return false;
  answers.push({
    answer: args.answer,
    via: args.via,
    elapsed_s: Math.round((performance.now() - askedAt) / 100) / 10,
  });
  tell();
  index++;
  askedAt = performance.now();
  const next = current();
  if (next) setTimeout(() => emit("interview-prompt", next), 0);
  return true;
}

/** Told after every answer: the browser can leave full screen at any moment. */
function tell(): void {
  if (window.parent === window) return;
  window.parent.postMessage({ type: "cenno-interview", answers, total: QUESTIONS.length, closed }, location.origin);
}

function close(): void {
  if (closed) return;
  closed = true;
  if (window.parent === window) location.assign("/#fullscreen");
  else tell();
}

export async function invoke<T>(command: string, args?: unknown): Promise<T> {
  const reply = (value: unknown) => value as T;
  switch (command) {
    case "get_user_config":
      // The app validates these, so a made-up look falls back to the default.
      return reply({ board: { style: params.get("look"), scheme: params.get("scheme"), sound: "off" } });
    case "interview_current":
      return reply(current());
    case "answer_prompt":
      return reply(answer(args as Parameters<typeof answer>[0]));
    case "interview_close":
      return reply(close());
    case "voice_start":
      setTimeout(() => emit(VOICE_EVENT, { type: "error", message: "Dictation works in the app, not in this demo." }), 0);
      return reply(null);
    default:
      // keepalive, mark_shown, interview_ready, …: nothing to do in a browser.
      return reply(null);
  }
}

export type UnlistenFn = () => void;

export async function listen(name: string, handler: Handler): Promise<UnlistenFn> {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name)!.add(handler);
  return () => listeners.get(name)?.delete(handler);
}
