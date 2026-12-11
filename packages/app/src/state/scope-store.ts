import {
  TraceMemory,
  findSweep,
  type Sweep,
  type TraceChunk,
  type TriggerEdge,
} from '@circuit-sim/sim';
import { create } from 'zustand';

/**
 * The oscilloscopes of the bench as the Scope tab sees them (SPEC 13): what each has
 * recorded, and how the user has set its screen. The settings are a way of looking; they
 * are not part of the circuit and are not saved with the project.
 */

export interface ChannelSettings {
  readonly enabled: boolean;
  readonly voltsPerDivision: number;
  /** Where 0 V sits, in divisions above the middle of the screen. */
  readonly position: number;
}

export type TriggerMode = 'auto' | 'normal' | 'single';
export type CursorMode = 'off' | 'time' | 'voltage';

export interface ScopeSettings {
  readonly secondsPerDivision: number;
  readonly channels: Readonly<Record<string, ChannelSettings>>;
  readonly triggerSource: string;
  readonly triggerLevel: number;
  readonly triggerEdge: TriggerEdge;
  readonly triggerMode: TriggerMode;
  /** False when the screen is held still (Stop, or a single sweep that has been taken). */
  readonly running: boolean;
  readonly cursors: CursorMode;
  /** The two cursors, as fractions of the screen: across it for time, up it for voltage. */
  readonly cursorA: number;
  readonly cursorB: number;
  /** The channel whose scale the voltage cursors are read on. */
  readonly cursorChannel: string;
}

/** What a screen shows: a stretch of time, and the samples that lie in it. */
export interface Screen {
  readonly sweep: Sweep;
  readonly memory: TraceMemory;
}

export const CHANNEL_COLORS: Readonly<Record<string, string>> = {
  CH1: '#f9c513',
  CH2: '#29b6f6',
  CH3: '#ec407a',
  CH4: '#66bb6a',
};

export function defaultScopeSettings(names: readonly string[]): ScopeSettings {
  return {
    secondsPerDivision: 1e-3,
    channels: Object.fromEntries(
      names.map((name, index) => [name, { enabled: index < 2, voltsPerDivision: 1, position: 0 }]),
    ),
    triggerSource: names[0] ?? '',
    triggerLevel: 0,
    triggerEdge: 'rising',
    triggerMode: 'auto',
    running: true,
    cursors: 'off',
    cursorA: 0.3,
    cursorB: 0.7,
    cursorChannel: names[0] ?? '',
  };
}

interface ScopeState {
  /** Settings by the reference of the oscilloscope, e.g. "OSC1". */
  readonly settings: Readonly<Record<string, ScopeSettings>>;
  /** What each screen shows now. Replaced whenever a screen has something new to show. */
  readonly screens: Readonly<Record<string, Screen>>;
  /** The oscilloscope the Scope tab is showing, when the user chose one. */
  readonly selected: string | null;

  select(instanceId: string): void;
  update(instanceId: string, names: readonly string[], patch: Partial<ScopeSettings>): void;
  updateChannel(
    instanceId: string,
    names: readonly string[],
    channel: string,
    patch: Partial<ChannelSettings>,
  ): void;
}

/** What every oscilloscope has recorded, by its reference. Kept beside the store: it is large. */
const memories = new Map<string, TraceMemory>();

/** Works out what a screen shows from what was recorded. Undefined: it keeps what it shows. */
function screenOf(memory: TraceMemory, settings: ScopeSettings): Screen | undefined {
  const sweep = findSweep(memory, {
    secondsPerDivision: settings.secondsPerDivision,
    source: settings.triggerSource,
    level: settings.triggerLevel,
    edge: settings.triggerEdge,
    mode: settings.triggerMode === 'auto' ? 'auto' : 'normal',
  });
  if (sweep === undefined) return undefined;
  if (settings.triggerMode === 'single' && sweep.triggeredAt === undefined) return undefined;
  return { sweep, memory: memory.slice(sweep.from, sweep.to) };
}

export const useScopeStore = create<ScopeState>()((set, get) => {
  const settingsOf = (instanceId: string, names: readonly string[]): ScopeSettings =>
    get().settings[instanceId] ?? defaultScopeSettings(names);

  /** Redraws a screen from memory after its settings changed, if it is running. */
  const refresh = (instanceId: string, settings: ScopeSettings): void => {
    const memory = memories.get(instanceId);
    if (memory === undefined || !settings.running) return;
    const screen = screenOf(memory, settings);
    if (screen !== undefined) set({ screens: { ...get().screens, [instanceId]: screen } });
  };

  return {
    settings: {},
    screens: {},
    selected: null,

    select: (instanceId) => {
      set({ selected: instanceId });
    },

    update: (instanceId, names, patch) => {
      const next = { ...settingsOf(instanceId, names), ...patch };
      set({ settings: { ...get().settings, [instanceId]: next } });
      refresh(instanceId, next);
    },

    updateChannel: (instanceId, names, channel, patch) => {
      const current = settingsOf(instanceId, names);
      const before = current.channels[channel];
      if (before === undefined) return;
      const next = {
        ...current,
        channels: { ...current.channels, [channel]: { ...before, ...patch } },
      };
      set({ settings: { ...get().settings, [instanceId]: next } });
    },
  };
});

/**
 * Takes what the instruments recorded since the last frame, and brings every running
 * screen up to date.
 */
export function feedScopes(traces: Readonly<Record<string, TraceChunk>>): void {
  const state = useScopeStore.getState();
  let screens = state.screens;
  let settings = state.settings;
  for (const [instanceId, chunk] of Object.entries(traces)) {
    let memory = memories.get(instanceId);
    if (memory === undefined) {
      memory = new TraceMemory(chunk.names);
      memories.set(instanceId, memory);
    }
    memory.append(chunk);
    const current = settings[instanceId] ?? defaultScopeSettings(chunk.names);
    if (!current.running) continue;
    const screen = screenOf(memory, current);
    if (screen === undefined) continue;
    screens = { ...screens, [instanceId]: screen };
    // A single sweep has been taken: the screen holds it.
    if (current.triggerMode === 'single') {
      settings = { ...settings, [instanceId]: { ...current, running: false } };
    }
  }
  if (screens !== state.screens || settings !== state.settings) {
    useScopeStore.setState({ screens, settings });
  }
}

/** Forgets everything that was recorded: the circuit was reset. The settings stay. */
export function clearScopes(): void {
  memories.clear();
  if (Object.keys(useScopeStore.getState().screens).length > 0) {
    useScopeStore.setState({ screens: {} });
  }
}
