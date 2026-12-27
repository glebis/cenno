/**
 * SettingsWindow — cenno's main window (opened from the tray "cenno settings…").
 *
 * Three tabs:
 *   - Settings    — Voice/TTS (engine, voice, test), behavior toggles, defaults
 *   - Integration — the MCP config snippet to wire cenno into an agent
 *   - About       — what cenno is, links (GitHub/LinkedIn/repo)
 *
 * Voice/TTS and defaults persist to ~/.cenno/config.json via the
 * `save_config_file` command; `tts_speak` reads that file fresh each call, so
 * changes take effect on the next spoken prompt without a restart. Behavior
 * toggles (launch-at-login, dock) apply immediately via dedicated commands.
 *
 * This is a first prototype — structure and wiring over polish.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AA_CONTRAST,
  agentColorOverride,
  contrastRatio,
  defaultAgentColor,
  isHexColor,
} from "./panelColor";
import { SCHEMES } from "./flipdot/schemes";
import { playSample } from "./flipdot/sound";
import { CONFIG_CHANGED_EVENT, resolveBoard, type BoardConfig, type RawBoardConfig } from "./userConfig";
import "./SettingsWindow.css";
import {
  DEFAULT_REOPEN_SHORTCUT,
  comboFromKeyEvent,
  comboGlyphs,
} from "./shortcutRecorder";

type Tab = "settings" | "integration" | "about";

/** Mirror of Rust supertonic::ModelStatus. */
interface ModelStatus {
  present: boolean;
  dir: string;
  custom: boolean;
  missing: string[];
  total_bytes: number;
}

/** Mirror of Rust routing::DeviceMode. */
type DeviceMode = "off" | "fallback" | "mirror";

/** Mirror of the Rust Config (snake_case keys). Unknown blocks are preserved
 *  verbatim on the object so a round-trip save never drops them. */
interface RawConfig {
  panel?: unknown;
  defaults?: { timeout_s?: number; flow?: string };
  agent_colors?: Record<string, string>;
  tts?: {
    enabled?: boolean;
    min_urgency?: string;
    voice?: string;
    engine?: string;
    model_path?: string;
    output_device?: string;
  };
  routing?: {
    enabled?: boolean;
    iphone?: DeviceMode;
    ipad?: DeviceMode;
    watch?: DeviceMode;
    grace_s?: number;
    allow_agent_hint?: boolean;
  };
  shortcuts?: { reopen?: string };
  board?: RawBoardConfig;
  widgets?: unknown;
}

const FLOWS = ["question", "mood", "ema", "reminder", "ambient"] as const;
const DEVICES = [
  { key: "iphone", label: "iPhone" },
  { key: "ipad", label: "iPad" },
  { key: "watch", label: "Apple Watch" },
] as const;
const URGENCIES = ["low", "normal", "high"] as const;

/** `<input type="color">` requires #rrggbb; expand a config-supplied #rgb. */
function toPickerHex(hex: string): string {
  const value = hex.trim();
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    const h = value.slice(1);
    return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`.toLowerCase();
  }
  return value.toLowerCase();
}

// Supertonic voice styles shipped with the model (voice_styles/*.json).
const SUPERTONIC_VOICES: { id: string; label: string }[] = [
  { id: "F1", label: "F1 — female, warm" },
  { id: "F2", label: "F2 — female, bright" },
  { id: "F3", label: "F3 — female, calm (default)" },
  { id: "F4", label: "F4 — female, soft" },
  { id: "F5", label: "F5 — female, clear" },
  { id: "M1", label: "M1 — male, warm" },
  { id: "M2", label: "M2 — male, bright" },
  { id: "M3", label: "M3 — male, calm" },
  { id: "M4", label: "M4 — male, soft" },
  { id: "M5", label: "M5 — male, clear" },
];

const MCP_SNIPPET = `{
  "mcpServers": {
    "cenno": {
      "command": "/Applications/cenno.app/Contents/MacOS/cenno",
      "args": ["--mcp-stdio"]
    }
  }
}`;

const SKILL_INSTALL =
  "npx skills add https://github.com/glebis/cenno/tree/main/skills/cenno";

export default function SettingsWindow() {
  const [tab, setTab] = useState<Tab>("settings");
  const [cfg, setCfg] = useState<RawConfig | null>(null);
  const [launchAtLogin, setLaunchAtLogin] = useState(false);
  const [hideFromDock, setHideFromDock] = useState(false);
  const [agents, setAgents] = useState<string[]>([]);
  // null until Rust answers, so the "not available" note never flashes.
  const [icloud, setIcloud] = useState<boolean | null>(null);
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState(false);

  // Load current on-disk config + OS toggle state on mount.
  useEffect(() => {
    invoke<RawConfig>("read_config_file")
      .then(setCfg)
      .catch(() => setCfg({}));
    invoke<boolean>("get_launch_at_login")
      .then(setLaunchAtLogin)
      .catch(() => {});
    invoke<string[]>("list_agents")
      .then(setAgents)
      .catch(() => setAgents([]));
    invoke<boolean>("icloud_available")
      .then(setIcloud)
      .catch(() => setIcloud(false));
  }, []);

  // Persist the whole config (preserving unknown blocks) and flash "Saved".
  async function persist(next: RawConfig) {
    setCfg(next);
    try {
      await invoke("save_config_file", { config: next });
      // Tell the panel window to re-read colors / default flow.
      void emit(CONFIG_CHANGED_EVENT).catch(() => {});
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1400);
    } catch (e) {
      console.error("cenno: save_config_file failed", e);
    }
  }

  const tts = cfg?.tts ?? {};
  const engine = tts.engine === "supertonic" ? "supertonic" : "system";

  function patchTts(p: Partial<NonNullable<RawConfig["tts"]>>) {
    if (!cfg) return;
    persist({ ...cfg, tts: { ...cfg.tts, ...p } });
  }
  function patchDefaults(p: Partial<NonNullable<RawConfig["defaults"]>>) {
    if (!cfg) return;
    persist({ ...cfg, defaults: { ...cfg.defaults, ...p } });
  }
  function patchBoard(p: RawBoardConfig) {
    if (!cfg) return;
    persist({ ...cfg, board: { ...cfg.board, ...p } });
  }
  function patchRouting(p: Partial<NonNullable<RawConfig["routing"]>>) {
    if (!cfg) return;
    persist({ ...cfg, routing: { ...cfg.routing, ...p } });
  }
  function patchShortcuts(p: Partial<NonNullable<RawConfig["shortcuts"]>>) {
    if (!cfg) return;
    persist({ ...cfg, shortcuts: { ...cfg.shortcuts, ...p } });
  }

  // Set (or clear, with undefined) one agent's explicit color. Keys are
  // matched case-insensitively so a recased agent name can't orphan an entry.
  function setAgentColor(agent: string, color: string | undefined) {
    if (!cfg) return;
    const key = agent.trim().toLowerCase();
    const next: Record<string, string> = {};
    for (const [name, value] of Object.entries(cfg.agent_colors ?? {})) {
      if (name.trim().toLowerCase() !== key) next[name] = value;
    }
    if (color && isHexColor(color)) next[agent] = color;
    persist({ ...cfg, agent_colors: next });
  }

  async function testVoice() {
    setTesting(true);
    try {
      await invoke("tts_speak", {
        text: "Hi — this is how cenno will sound when it reads a prompt aloud.",
        voice: engine === "supertonic" ? tts.voice ?? "F3" : tts.voice ?? null,
      });
    } catch (e) {
      console.error("cenno: tts_speak failed", e);
    } finally {
      setTesting(false);
    }
  }

  async function toggleLaunchAtLogin(enabled: boolean) {
    setLaunchAtLogin(enabled);
    try {
      await invoke("set_launch_at_login", { enabled });
    } catch (e) {
      console.error(e);
      setLaunchAtLogin(!enabled);
    }
  }

  async function toggleDock(hidden: boolean) {
    setHideFromDock(hidden);
    try {
      await invoke("set_dock_visible", { visible: !hidden });
    } catch (e) {
      console.error(e);
      setHideFromDock(!hidden);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1400);
    } catch {
      /* clipboard blocked — no-op for the prototype */
    }
  }

  return (
    <div className="sw">
      <header className="sw__top">
        <div className="sw__brand">
          <CennoMark />
          <span className="sw__title">cenno</span>
        </div>
        <nav className="sw__tabs">
          {(["settings", "integration", "about"] as Tab[]).map((t) => (
            <button
              key={t}
              className={`sw__tab${tab === t ? " sw__tab--active" : ""}`}
              onClick={() => setTab(t)}
            >
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </nav>
        <span className={`sw__saved${saved ? " sw__saved--on" : ""}`}>Saved ✓</span>
      </header>

      <main className="sw__body">
        {tab === "settings" && (
          <SettingsTab
            cfg={cfg}
            tts={tts}
            engine={engine}
            testing={testing}
            launchAtLogin={launchAtLogin}
            hideFromDock={hideFromDock}
            agents={agents}
            onPatchTts={patchTts}
            onPatchDefaults={patchDefaults}
            onPatchShortcuts={patchShortcuts}
            onPatchBoard={patchBoard}
            icloud={icloud}
            onPatchRouting={patchRouting}
            onSetAgentColor={setAgentColor}
            onTest={testVoice}
            onToggleLaunch={toggleLaunchAtLogin}
            onToggleDock={toggleDock}
          />
        )}
        {tab === "integration" && (
          <IntegrationTab onCopy={copy} />
        )}
        {tab === "about" && <AboutTab onOpen={openUrl} />}
      </main>
    </div>
  );
}

/* ─────────────────────────── Settings tab ─────────────────────────── */

function SettingsTab(props: {
  cfg: RawConfig | null;
  tts: NonNullable<RawConfig["tts"]>;
  engine: "system" | "supertonic";
  testing: boolean;
  launchAtLogin: boolean;
  hideFromDock: boolean;
  agents: string[];
  onPatchTts: (p: Partial<NonNullable<RawConfig["tts"]>>) => void;
  onPatchDefaults: (p: Partial<NonNullable<RawConfig["defaults"]>>) => void;
  onPatchShortcuts: (p: Partial<NonNullable<RawConfig["shortcuts"]>>) => void;
  onPatchBoard: (p: RawBoardConfig) => void;
  icloud: boolean | null;
  onPatchRouting: (p: Partial<NonNullable<RawConfig["routing"]>>) => void;
  onSetAgentColor: (agent: string, color: string | undefined) => void;
  onTest: () => void;
  onToggleLaunch: (v: boolean) => void;
  onToggleDock: (v: boolean) => void;
}) {
  const { cfg, tts, engine } = props;
  if (!cfg) return <p className="sw__muted">Loading…</p>;
  const board = resolveBoard(cfg.board);
  const enabled = tts.enabled === true;
  const reopenShortcut = cfg.shortcuts?.reopen ?? "";

  return (
    <>
      <section className="sw__section">
        <h2>Voice — read prompts aloud</h2>
        <p className="sw__muted">
          Sound-out speaks a prompt when it arrives. Off by default.
        </p>

        <Toggle
          label="Speak prompts aloud"
          checked={enabled}
          onChange={(v) => props.onPatchTts({ enabled: v })}
        />

        <div className={`sw__sub${enabled ? "" : " sw__sub--off"}`}>
          <Field label="Engine">
            <select
              value={engine}
              onChange={(e) => props.onPatchTts({ engine: e.target.value })}
            >
              <option value="system">System (macOS, fast)</option>
              <option value="supertonic">Supertonic (on-device neural)</option>
            </select>
          </Field>

          {engine === "supertonic" && (
            <>
              <Field label="Voice">
                <select
                  value={tts.voice ?? "F3"}
                  onChange={(e) => props.onPatchTts({ voice: e.target.value })}
                >
                  {SUPERTONIC_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </Field>
              <SupertonicModel
                customPath={tts.model_path ?? ""}
                onPatchTts={props.onPatchTts}
              />
            </>
          )}

          <Field label="Read aloud when urgency is at least">
            <select
              value={tts.min_urgency ?? "high"}
              onChange={(e) => props.onPatchTts({ min_urgency: e.target.value })}
            >
              {URGENCIES.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </Field>

          <OutputDevicePicker
            value={tts.output_device ?? ""}
            onChange={(v) => props.onPatchTts({ output_device: v || undefined })}
          />

          <button className="sw__btn" onClick={props.onTest} disabled={props.testing}>
            {props.testing ? "Speaking…" : "▶ Test voice"}
          </button>
        </div>
      </section>

      <section className="sw__section">
        <h2>Full screen and boards</h2>
        <p className="sw__muted">
          Question runs can be answered full screen. You always start that
          yourself, from the small panel.
        </p>
        <Field label="Offer full screen">
          <select value={board.fullScreen} onChange={(e) => props.onPatchBoard({ full_screen: e.target.value })}>
            <option value="suggested">When the agent suggests it</option>
            <option value="every">For every run of questions</option>
            <option value="never">Never, only with the button in the panel</option>
          </select>
        </Field>
        {board.fullScreen !== "never" && (
          <Toggle
            label="Not during calls or over full-screen apps"
            checked={board.holdWhenBusy}
            onChange={(v) => props.onPatchBoard({ hold_when_busy: v })}
          />
        )}
        <Field label="Look">
          <select value={board.style} onChange={(e) => props.onPatchBoard({ style: e.target.value })}>
            <option value="flip-dot">Flip-dot: turning discs</option>
            <option value="split-flap">Split-flap: falling letters</option>
            <option value="plain">Plain: the small panel, enlarged</option>
          </select>
        </Field>
        {board.style !== "plain" && (
          <>
            <Field label="Colours">
              <select value={board.scheme} onChange={(e) => props.onPatchBoard({ scheme: e.target.value })}>
                {Object.entries(SCHEMES).map(([name, s]) => (
                  <option key={name} value={name}>{s.label}</option>
                ))}
              </select>
            </Field>
            <Field label="Sound of the board">
              <select value={board.sound} onChange={(e) => props.onPatchBoard({ sound: e.target.value })}>
                <option value="off">Off</option>
                <option value="full-screen">In full screen only</option>
                <option value="everywhere">In full screen and the small panel</option>
              </select>
            </Field>
            {board.sound !== "off" && <BoardVolume board={board} onChange={(volume) => props.onPatchBoard({ volume })} />}
            <Toggle
              label="Use the board in the small panel too"
              checked={board.panel}
              onChange={(v) => props.onPatchBoard({ panel: v })}
            />
          </>
        )}
      </section>

      <section className="sw__section">
        <h2>Behavior</h2>
        <Toggle
          label="Launch at login"
          checked={props.launchAtLogin}
          onChange={props.onToggleLaunch}
        />
        <Toggle
          label="Hide from Dock (menu-bar only)"
          checked={props.hideFromDock}
          onChange={props.onToggleDock}
        />
        <p className="sw__hint">
          Dock change applies now; persistence across restarts is coming.
        </p>
      </section>

      <DevicesSection
        routing={cfg.routing ?? {}}
        icloud={props.icloud}
        onPatch={props.onPatchRouting}
      />

      <section className="sw__section">
        <h2>Shortcut — reopen a pending prompt</h2>
        <p className="sw__muted">
          A global hotkey (and the “Show pending prompt” tray item) brings a
          dismissed or hidden prompt back — with whatever you’d typed restored.
        </p>
        <ShortcutRecorder
          value={reopenShortcut}
          onChange={(combo) => props.onPatchShortcuts({ reopen: combo || undefined })}
        />
      </section>

      <section className="sw__section">
        <h2>Defaults</h2>
        <Field label="Default flow (when an agent doesn't set one)">
          <select
            value={cfg.defaults?.flow ?? ""}
            onChange={(e) =>
              props.onPatchDefaults({ flow: e.target.value || undefined })
            }
          >
            <option value="">None — use per-agent colors</option>
            {FLOWS.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </Field>
        <p className="sw__hint">
          A default flow applies to every agent and takes precedence over the
          per-agent colors below.
        </p>
      </section>

      <section className="sw__section">
        <h2>Panel colors — per agent</h2>
        <p className="sw__muted">
          Used when an agent sends no flow, so different agents look different
          at a glance. Known agents start near their mark; unknown agents get a
          stable color. An explicit color here also overrides a flow the agent
          picks.
        </p>
        {props.agents.length === 0 ? (
          <p className="sw__muted">
            No agents yet — they appear here after an agent has asked through
            cenno.
          </p>
        ) : (
          <ul className="sw__agents">
            {props.agents.map((agent) => (
              <AgentColorRow
                key={agent}
                agent={agent}
                override={agentColorOverride(agent, cfg.agent_colors)}
                onSet={(color) => props.onSetAgentColor(agent, color)}
              />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/* ─────────────────────── Per-agent color row ─────────────────────── */

// Native color pickers fire onChange continuously while dragging; persist
// only once the value has settled so the config isn't rewritten per tick.
const COLOR_SAVE_DEBOUNCE_MS = 400;

function AgentColorRow({
  agent,
  override,
  onSet,
}: {
  agent: string;
  override: string | null;
  onSet: (color: string | undefined) => void;
}) {
  const saved = toPickerHex(override ?? defaultAgentColor(agent) ?? "#1E4FD8");
  // Local draft so the swatch tracks the drag instantly; null = show saved.
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<string | null>(null);
  const onSetRef = useRef(onSet);
  onSetRef.current = onSet;

  // Flush a pending save on unmount (e.g. switching tabs mid-drag) so a
  // picked color is never silently dropped.
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      if (pending.current !== null) onSetRef.current(pending.current);
    },
    [],
  );

  const shown = draft ?? saved;
  const lowContrast = contrastRatio(shown) < AA_CONTRAST;

  return (
    <li className="sw__agent">
      <span className="sw__agent-name">{agent}</span>
      <input
        className="sw__color"
        type="color"
        aria-label={`Panel color for ${agent}`}
        value={shown}
        onChange={(e) => {
          const color = e.target.value;
          setDraft(color);
          pending.current = color;
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => {
            pending.current = null;
            onSetRef.current(color);
            setDraft(null);
          }, COLOR_SAVE_DEBOUNCE_MS);
        }}
      />
      <button
        className="sw__btn sw__btn--ghost sw__btn--mini"
        disabled={!override && draft === null}
        onClick={() => {
          window.clearTimeout(timer.current);
          pending.current = null;
          setDraft(null);
          onSet(undefined);
        }}
      >
        Reset to default
      </button>
      {lowContrast && (
        <span className="sw__agent-warn" role="status">
          Too light — white text will be hard to read.
        </span>
      )}
    </li>
  );
}

/* ─────────────────────── Output device picker ─────────────────────── */

function OutputDevicePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const [devices, setDevices] = useState<string[]>([]);

  useEffect(() => {
    invoke<string[]>("list_audio_outputs")
      .then(setDevices)
      .catch(() => setDevices([]));
  }, []);

  // A previously-saved device that isn't currently present (unplugged) should
  // still appear, so the user sees what's configured rather than a silent reset.
  const options = value && !devices.includes(value) ? [value, ...devices] : devices;

  return (
    <Field label="Output device (Supertonic voice)">
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">System default output</option>
        {options.map((d) => (
          <option key={d} value={d}>
            {d}
            {value === d && !devices.includes(d) ? " (not connected)" : ""}
          </option>
        ))}
      </select>
    </Field>
  );
}

/* ─────────────────────── Supertonic model block ───────────────────── */

function SupertonicModel({
  customPath,
  onPatchTts,
}: {
  customPath: string;
  onPatchTts: (p: Partial<NonNullable<RawConfig["tts"]>>) => void;
}) {
  const [status, setStatus] = useState<ModelStatus | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const refresh = useCallback(() => {
    invoke<ModelStatus>("tts_model_status").then(setStatus).catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const un = listen<{ status: string; pct?: number; message?: string }>(
      "tts-download-progress",
      (e) => {
        const p = e.payload;
        if (p.status === "downloading") {
          setPct(p.pct ?? 0);
          setErr(null);
        } else if (p.status === "done") {
          setPct(100);
          window.setTimeout(() => {
            setPct(null);
            refresh();
          }, 600);
        } else if (p.status === "error") {
          setErr(p.message ?? "download failed");
          setPct(null);
        }
      },
    );
    return () => {
      un.then((f) => f());
    };
  }, [refresh]);

  const downloading = pct !== null;
  const sizeGb = status ? (status.total_bytes / 1e9).toFixed(2) : "0.40";

  async function download() {
    setErr(null);
    setPct(0);
    try {
      await invoke("tts_download_model");
    } catch {
      /* the error arrives via the progress event */
    }
  }

  async function deleteModel() {
    setErr(null);
    try {
      await invoke("tts_delete_model");
      refresh();
    } catch (e) {
      setErr(typeof e === "string" ? e : "delete failed");
    }
  }

  return (
    <div className="sw__model">
      <div className="sw__model-status">
        {status?.present ? (
          <span className="sw__ok">
            ✓ Voice model installed{status.custom ? " (custom path)" : ` · ${sizeGb} GB`}
          </span>
        ) : (
          <span className="sw__warn">
            Model not installed — Supertonic falls back to the system voice until
            you download it.
          </span>
        )}
      </div>

      {!status?.present && !downloading && !status?.custom && (
        <button className="sw__btn" onClick={download}>
          Download voice model (~{sizeGb} GB)
        </button>
      )}

      {status?.present && !status.custom && !downloading && (
        <div className="sw__model-actions">
          <button className="sw__btn sw__btn--ghost" onClick={deleteModel}>
            Delete model
          </button>
          <button className="sw__btn sw__btn--ghost" onClick={download}>
            Re-download
          </button>
        </div>
      )}

      {downloading && (
        <div className="sw__progress" role="progressbar" aria-valuenow={pct ?? 0}>
          <div className="sw__progress-bar" style={{ width: `${pct ?? 0}%` }} />
          <span className="sw__progress-pct">{pct ?? 0}%</span>
        </div>
      )}

      {err && <p className="sw__err">Download failed: {err}</p>}

      <Field label="Custom model path (optional)">
        <input
          type="text"
          placeholder="default: ~/.cenno/models/supertonic-3"
          defaultValue={customPath}
          onBlur={(e) => {
            const v = e.target.value.trim();
            onPatchTts({ model_path: v || undefined });
            window.setTimeout(refresh, 150);
          }}
        />
      </Field>
    </div>
  );
}

/** Opt-in switch for answering on other devices through the user's iCloud. */
export function DevicesSection({
  routing,
  icloud,
  onPatch,
}: {
  routing: NonNullable<RawConfig["routing"]>;
  icloud: boolean | null;
  onPatch: (p: Partial<NonNullable<RawConfig["routing"]>>) => void;
}) {
  const enabled = routing.enabled === true;
  return (
    <section className="sw__section">
      <h2>iPhone, iPad and Watch</h2>
      <p className="sw__muted">
        Answer from the Cenno Companion app. Questions travel through your own
        private iCloud and are deleted from it once answered or expired.
        Passwords and keys always stay on this Mac.
      </p>
      <Toggle
        label="Send questions to my other devices"
        checked={enabled}
        disabled={icloud !== true && !enabled}
        onChange={(v) => onPatch({ enabled: v })}
      />
      {icloud === false && (
        <p className="sw__hint">
          This copy of cenno was built without iCloud access, so nothing is sent.
        </p>
      )}
      <div className={`sw__sub${enabled && icloud ? "" : " sw__sub--off"}`}>
        {DEVICES.map(({ key, label }) => (
          <Field key={key} label={label}>
            <select
              value={routing[key] ?? (key === "iphone" ? "fallback" : "off")}
              onChange={(e) => onPatch({ [key]: e.target.value as DeviceMode })}
            >
              <option value="off">Never</option>
              <option value="fallback">If I haven’t answered on this Mac</option>
              <option value="mirror">Right away</option>
            </select>
          </Field>
        ))}
      </div>
    </section>
  );
}

/* ───────────────────────── Integration tab ────────────────────────── */

function IntegrationTab({ onCopy }: { onCopy: (t: string) => void }) {
  return (
    <>
      <section className="sw__section">
        <h2>Add cenno to your agent</h2>
        <p className="sw__muted">
          Drop this into your MCP config (e.g. Claude Desktop / Claude Code).
          cenno exposes an <code>ask_user</code> tool.
        </p>
        <CodeBlock text={MCP_SNIPPET} onCopy={onCopy} />
      </section>

      <section className="sw__section">
        <h2>Or install the cenno skill</h2>
        <p className="sw__muted">
          Teaches your agent to ask well — right input kinds, flows, graceful
          timeouts — and can wire cenno into a project for you.
        </p>
        <CodeBlock text={SKILL_INSTALL} onCopy={onCopy} />
      </section>

      <section className="sw__section">
        <h2>Try it from the shell</h2>
        <CodeBlock text="cenno --mcp-stdio" onCopy={onCopy} />
      </section>
    </>
  );
}

/* ───────────────────────────── About tab ──────────────────────────── */

function AboutTab({ onOpen }: { onOpen: (url: string) => Promise<void> }) {
  return (
    <>
      <section className="sw__section">
        <h2>What is cenno?</h2>
        <p className="sw__muted">
          cenno is a macOS menu-bar app that lets MCP-capable AI agents ask you
          questions through small floating panels — without stealing keyboard
          focus. The agent calls <code>ask_user</code>, a panel slides in, and
          your answer comes back as structured data. Every exchange is recorded
          locally.
        </p>
      </section>

      <section className="sw__section">
        <h2>Links</h2>
        <ul className="sw__links">
          <li>
            <button className="sw__link" onClick={() => onOpen("https://github.com/glebis/cenno")}>
              cenno on GitHub →
            </button>
          </li>
          <li>
            <button className="sw__link" onClick={() => onOpen("https://github.com/glebis")}>
              github.com/glebis →
            </button>
          </li>
          <li>
            <button
              className="sw__link"
              onClick={() => onOpen("https://www.linkedin.com/in/glebkalinin/")}
            >
              linkedin.com/in/glebkalinin →
            </button>
          </li>
        </ul>
      </section>

      <footer className="sw__footer">
        Made by Gleb Kalinin · cenno
      </footer>
    </>
  );
}

/* ───────────────────────────── Primitives ─────────────────────────── */

// The cenno wordmark glyph from the site: an arc over a dot (a head nodding).
function CennoMark() {
  return (
    <svg className="sw__mark" width="18" height="20" viewBox="0 0 22 20" aria-hidden="true">
      <path
        d="M 5.6874 7.5765 A 5.5 5.5 0 0 1 16.3126 7.5765"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
      />
      <circle cx="11" cy="16.25" r="2.75" fill="currentColor" />
    </svg>
  );
}

/** Loudness of the board. Letting go of the slider saves it and plays a line. */
function BoardVolume({ board, onChange }: { board: BoardConfig; onChange: (volume: number) => void }) {
  const [volume, setVolume] = useState(board.volume);
  const listen = () => playSample(volume, board.style === "split-flap" ? "flap" : "disc");
  const commit = () => {
    if (volume === board.volume) return;
    onChange(volume);
    listen();
  };
  return (
    <>
      <Field label={`Volume: ${Math.round(volume * 100)}%`}>
        <input
          type="range"
          aria-label="Volume of the board"
          min={0.05}
          max={1}
          step={0.05}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          onPointerUp={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
      </Field>
      <p><button type="button" className="sw__btn" onClick={listen}>▶ Listen</button></p>
    </>
  );
}

function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="sw__toggle">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="sw__track">
        <span className="sw__knob" />
      </span>
      <span className="sw__toggle-label">{label}</span>
    </label>
  );
}

/**
 * Record / Reset control for the reopen-pending global hotkey.
 *
 * While recording, the live hotkey is unbound (so pressing the current combo
 * reaches this window instead of firing the global action) and every keydown
 * is swallowed. A captured combo is registered live FIRST and only persisted
 * if registration succeeds — a combo another app already owns is reported,
 * not silently saved as a dead hotkey.
 */
function ShortcutRecorder({
  value,
  onChange,
}: {
  value: string;
  onChange: (combo: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [held, setHeld] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Bind `combo` live, persisting it on success. On failure, restore the
  // previous binding and surface the error.
  const commit = useCallback(
    async (combo: string) => {
      try {
        await invoke("set_reopen_shortcut", { combo: combo || null });
        setError(null);
        onChange(combo);
      } catch (e) {
        setError(`${String(e)} — it may already be used by another app.`);
        invoke("set_reopen_shortcut", { combo: value || null }).catch(() => {});
      }
    },
    [onChange, value],
  );

  useEffect(() => {
    if (!recording) return;
    // Pause the live hotkey so its keystroke reaches us.
    invoke("set_reopen_shortcut", { combo: null }).catch(() => {});

    const stop = () => {
      setRecording(false);
      setHeld([]);
    };
    const cancel = () => {
      stop();
      invoke("set_reopen_shortcut", { combo: value || null }).catch(() => {});
    };
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      const r = comboFromKeyEvent(e);
      switch (r.kind) {
        case "pending":
          setHeld(r.held);
          return;
        case "invalid":
          setError(r.reason);
          return;
        case "cancel":
          setError(null);
          cancel();
          return;
        case "clear":
          stop();
          void commit("");
          return;
        case "combo":
          stop();
          void commit(r.combo);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const r = comboFromKeyEvent(e);
      setHeld(r.kind === "pending" ? r.held : []);
    };
    // Clicking away / switching apps abandons the recording.
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", cancel);
    };
  }, [recording, value, commit]);

  const shown = recording ? comboGlyphs(held.join("+")) : comboGlyphs(value);
  const isDefault = value === DEFAULT_REOPEN_SHORTCUT;

  return (
    <div className="sw__field">
      <span className="sw__field-label">Reopen shortcut</span>
      <div className="sw__shortcut">
        <div
          className={`sw__keys${recording ? " sw__keys--recording" : ""}`}
          aria-live="polite"
          aria-label={
            recording ? "Recording shortcut" : value ? `Shortcut ${value}` : "No shortcut"
          }
        >
          {shown.length > 0 ? (
            shown.map((g, i) => (
              <kbd key={i} className="sw__kbd">
                {g}
              </kbd>
            ))
          ) : (
            <span className="sw__keys-placeholder">
              {recording ? "Press a shortcut…" : "Disabled"}
            </span>
          )}
        </div>
        <button
          className={`sw__btn${recording ? "" : " sw__btn--ghost"}`}
          onClick={() => {
            setError(null);
            setRecording((r) => !r);
          }}
        >
          {recording ? "Cancel" : "Record"}
        </button>
        <button
          className="sw__btn sw__btn--ghost"
          disabled={recording || isDefault}
          onClick={() => void commit(DEFAULT_REOPEN_SHORTCUT)}
          title={`Reset to ${comboGlyphs(DEFAULT_REOPEN_SHORTCUT).join("")}`}
        >
          Reset
        </button>
      </div>
      <p className={`sw__hint${error ? " sw__hint--error" : ""}`} role={error ? "alert" : undefined}>
        {error ??
          (recording
            ? "Press the new combo (with ⌘, ⌃ or ⌥). Esc cancels, ⌫ disables it."
            : "Applies immediately.")}
      </p>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="sw__field">
      <span className="sw__field-label">{label}</span>
      {children}
    </label>
  );
}

function CodeBlock({ text, onCopy }: { text: string; onCopy: (t: string) => void }) {
  return (
    <div className="sw__code">
      <pre>{text}</pre>
      <button className="sw__copy" onClick={() => onCopy(text)}>
        Copy
      </button>
    </div>
  );
}
