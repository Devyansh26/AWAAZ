import { create } from 'zustand';
import type { AgentSettings } from './AgentConfig';
import { DEFAULT_SETTINGS } from './AgentConfig';
import { readJson, writeJson } from './storage';

const KEY = 'settings:v1';

/**
 * Reads the persisted settings, filling in anything a newer version added.
 *
 * Merging against the defaults rather than replacing them means an upgrade never leaves
 * the agent with a missing field, and an unknown stored key simply disappears.
 */
export function loadSettings(): AgentSettings {
  const stored = readJson<Partial<AgentSettings>>(KEY, {});
  return { ...DEFAULT_SETTINGS, ...stored };
}

/** Persists [settings] so the Headless JS task sees the same values the UI does. */
export function saveSettings(settings: AgentSettings): void {
  writeJson(KEY, settings);
}

interface SettingsStore {
  readonly settings: AgentSettings;
  /** Applies a partial change and persists it immediately. */
  readonly update: (patch: Partial<AgentSettings>) => void;
  readonly reset: () => void;
}

/**
 * Settings for the UI.
 *
 * The agent does **not** read this store: it runs in a Headless JS task that may be a
 * different JS runtime entirely, so it calls [loadSettings] at the start of each run and
 * gets whatever MMKV holds. That is also why every change is written through at once.
 */
export const useSettingsStore = create<SettingsStore>(set => ({
  settings: loadSettings(),

  update: patch =>
    set(state => {
      const next = { ...state.settings, ...patch };
      saveSettings(next);
      return { settings: next };
    }),

  reset: () => {
    saveSettings(DEFAULT_SETTINGS);
    return set({ settings: DEFAULT_SETTINGS });
  },
}));
