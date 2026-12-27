/**
 * userConfig — loads the optional external configuration from `~/.cenno`
 * (delivered by the Rust `get_user_config` / `get_user_tokens` commands) and
 * applies the parts the webview owns:
 *
 *   - design tokens: `~/.cenno/tokens.json` (W3C DTCG) is flattened to
 *     `--cenno-*` CSS variables and injected as a stylesheet that overrides the
 *     built-in theme.
 *   - custom widgets: declarative templates that compose built-in controls;
 *     the desugar layer expands them by name (see a2ui/desugar.ts).
 *   - prompt defaults: e.g. the default flow theme.
 *
 * Everything is optional and best-effort: outside Tauri (tests, plain browser)
 * the invokes fail and we fall back to built-in defaults.
 */
import { invoke } from "@tauri-apps/api/core";
import { schemeName, type SchemeName } from "./flipdot/schemes";

/** A custom widget template — the desugar `input` shape it expands to. */
export interface WidgetTemplate {
  childIds: string[];
  components: Array<{ id: string; component: string; [prop: string]: unknown }>;
  dataModel?: Record<string, unknown>;
}

/** Raw `tts` block from `~/.cenno/config.json` (snake_case from Rust). */
export interface RawTtsConfig {
  enabled?: boolean;
  min_urgency?: string;
  voice?: string;
  engine?: string;
  model_path?: string;
}

/** Raw `board` block from `~/.cenno/config.json`. */
export interface RawBoardConfig {
  style?: string;
  panel?: boolean;
  scheme?: string;
  sound?: string;
  volume?: number;
  full_screen?: string;
  hold_when_busy?: boolean;
}

/** Resolved settings of the mechanical boards (flip-dot, split-flap). */
export interface BoardConfig {
  /** "plain" has no board: full screen shows the small panel, enlarged. */
  style: "flip-dot" | "split-flap" | "plain";
  /** Show questions on a board in the small panel too (full screen always does). */
  panel: boolean;
  /** Colours of the board and the strips around it. */
  scheme: SchemeName;
  /** Where the board may be heard. */
  sound: "off" | "full-screen" | "everywhere";
  /** Loudness of the board, 0 to 1. */
  volume: number;
  /** Which runs are offered full screen: those an agent suggests, every one, or none. */
  fullScreen: "suggested" | "every" | "never";
  /** Offer nothing full screen during a call or over a full-screen app. */
  holdWhenBusy: boolean;
}

export const DEFAULT_VOLUME = 0.5;

export interface UserConfig {
  panel?: unknown;
  defaults?: { timeout_s?: number; flow?: string };
  /** Per-agent panel surface colors, keyed by the agent's reported name. */
  agent_colors?: Record<string, string>;
  widgets?: Record<string, WidgetTemplate>;
  tts?: RawTtsConfig;
  board?: RawBoardConfig;
  capture?: {
    enabled?: boolean;
    passive_sampling?: boolean;
    denylist_bundles?: string[];
    denylist_hosts?: string[];
    redaction?: boolean;
  };
}

/** Resolved voice-out config the player consumes (camelCase, defaults applied). */
export interface ResolvedTtsConfig {
  enabled: boolean;
  minUrgency: "low" | "normal" | "high";
  /** Optional on-device voice id / Supertonic style; undefined → engine default. */
  voice?: string;
  /** "system" (AVSpeech, default) or "supertonic". */
  engine: "system" | "supertonic";
  /** Optional custom Supertonic model dir; undefined → default cache. */
  modelPath?: string;
}

let cachedWidgets: Record<string, WidgetTemplate> = {};
let cachedDefaults: UserConfig["defaults"] = {};
let cachedAgentColors: Record<string, string> = {};
let cachedBoard: BoardConfig = resolveBoard(undefined);
// Opt-in, default off; default threshold "high" so only High-urgency speaks.
let cachedTts: ResolvedTtsConfig = { enabled: false, minUrgency: "high", engine: "system" };

export function getWidgets(): Record<string, WidgetTemplate> {
  return cachedWidgets;
}
export function getDefaults(): UserConfig["defaults"] {
  return cachedDefaults;
}
/** Explicit per-agent surface overrides from `~/.cenno/config.json`. */
export function getAgentColors(): Record<string, string> {
  return cachedAgentColors;
}
export function getBoard(): BoardConfig {
  return cachedBoard;
}
export function getTts(): ResolvedTtsConfig {
  return cachedTts;
}

/**
 * Re-read the tts block FRESH from disk (`read_config_file`, not the startup
 * snapshot `get_user_config`) and update the cache. The sound-out gate calls
 * this per prompt so enabling/retuning voice-out in settings takes effect on the
 * very next prompt — no app restart. (Mirrors `tts_speak`, which already reads
 * config fresh per call; without this the gate stayed pinned to launch-time
 * config and silently dropped every prompt after the user turned voice-out on.)
 * Best-effort: outside Tauri, or on any error, returns the last known config.
 */
export async function readFreshTts(): Promise<ResolvedTtsConfig> {
  try {
    const config = await invoke<UserConfig>("read_config_file");
    cachedTts = resolveTts(config.tts);
  } catch {
    /* not in Tauri, or command missing → keep the cached value */
  }
  return cachedTts;
}

export function resolveBoard(raw: RawBoardConfig | undefined): BoardConfig {
  return {
    style: raw?.style === "split-flap" || raw?.style === "plain" ? raw.style : "flip-dot",
    panel: raw?.panel === true,
    scheme: schemeName(raw?.scheme),
    sound: raw?.sound === "full-screen" || raw?.sound === "everywhere" ? raw.sound : "off",
    volume: typeof raw?.volume === "number" ? Math.min(1, Math.max(0, raw.volume)) : DEFAULT_VOLUME,
    fullScreen: raw?.full_screen === "every" || raw?.full_screen === "never" ? raw.full_screen : "suggested",
    holdWhenBusy: raw?.hold_when_busy !== false,
  };
}

function resolveTts(raw: RawTtsConfig | undefined): ResolvedTtsConfig {
  const min = (raw?.min_urgency ?? "high").toLowerCase();
  const minUrgency = min === "low" || min === "normal" ? min : "high";
  const voice = raw?.voice && raw.voice.trim() ? raw.voice : undefined;
  const engine = raw?.engine === "supertonic" ? "supertonic" : "system";
  const modelPath = raw?.model_path && raw.model_path.trim() ? raw.model_path : undefined;
  return { enabled: raw?.enabled === true, minUrgency, voice, engine, modelPath };
}

/** Convert a kebab/camel segment list into a `--cenno-…` variable name. */
function tokenVarName(path: string[]): string {
  const kebab = path.map((seg) =>
    seg.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase(),
  );
  return `--cenno-${kebab.join("-")}`;
}

/** Walk a DTCG token tree, emitting `--cenno-…: value;` for every `$value` leaf. */
function flattenTokens(
  node: unknown,
  path: string[],
  out: string[],
): void {
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  if ("$value" in obj) {
    const v = obj.$value;
    const value = Array.isArray(v)
      ? v.map((x) => (/\s/.test(String(x)) ? `'${x}'` : String(x))).join(", ")
      : String(v);
    out.push(`${tokenVarName(path)}: ${value};`);
    return;
  }
  for (const key of Object.keys(obj)) {
    if (key.startsWith("$")) continue;
    flattenTokens(obj[key], [...path, key], out);
  }
}

/** Build the override stylesheet text from a DTCG token document. */
export function tokensToCss(tokens: unknown): string {
  const decls: string[] = [];
  flattenTokens(tokens, [], decls);
  if (decls.length === 0) return "";
  return `:root {\n  ${decls.join("\n  ")}\n}`;
}

function injectTokenStyles(css: string): void {
  if (!css) return;
  const id = "cenno-user-tokens";
  let el = document.getElementById(id) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = id;
    // Appended last so it overrides the built-in tokens.css/theme.css.
    document.head.appendChild(el);
  }
  el.textContent = css;
}

/**
 * Broadcast by the settings window after every successful save, so the panel
 * picks up per-agent colors and the default flow without a restart.
 */
export const CONFIG_CHANGED_EVENT = "cenno://config-changed";

/**
 * Re-read the settings-window-editable parts of `~/.cenno/config.json` from
 * disk (`get_user_config` is the launch snapshot). Never throws.
 */
export async function refreshUserConfig(): Promise<void> {
  try {
    const config = await invoke<UserConfig>("read_config_file");
    cachedDefaults = config.defaults ?? {};
    cachedAgentColors = config.agent_colors ?? {};
    cachedBoard = resolveBoard(config.board);
  } catch {
    /* keep the previous values */
  }
}

/**
 * Fetch and apply external config. Safe to call once at startup; never throws.
 */
export async function loadUserConfig(): Promise<void> {
  try {
    const config = await invoke<UserConfig>("get_user_config");
    cachedWidgets = config.widgets ?? {};
    cachedDefaults = config.defaults ?? {};
    cachedAgentColors = config.agent_colors ?? {};
    cachedBoard = resolveBoard(config.board);
    cachedTts = resolveTts(config.tts);
  } catch {
    /* not in Tauri, or command missing → built-in defaults */
  }
  try {
    const tokens = await invoke<unknown>("get_user_tokens");
    if (tokens) injectTokenStyles(tokensToCss(tokens));
  } catch {
    /* no user tokens → built-in theme stands alone */
  }
}
