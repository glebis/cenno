/**
 * Carries a half-typed answer from the interview window back to the panel.
 *
 * The two windows are separate webviews sharing one localStorage. The entry is
 * matched on prompt id AND content, read once, then removed.
 */
const KEY = "cenno-handover";

interface Asked {
  id: string;
  title: string;
}

export function stashHandover(prompt: Asked, text: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ id: prompt.id, title: prompt.title, text }));
  } catch {
    /* storage unavailable: the question itself still moves over */
  }
}

export function takeHandover(prompt: Asked): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    localStorage.removeItem(KEY);
    const v = JSON.parse(raw) as { id?: unknown; title?: unknown; text?: unknown };
    return v.id === prompt.id && v.title === prompt.title && typeof v.text === "string" ? v.text : null;
  } catch {
    return null;
  }
}
