import { create } from 'zustand';
import type { AgentSettings } from './AgentConfig';
import { AWAAZ_SERVER_URL, DEFAULT_SETTINGS } from './AgentConfig';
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
  // Language used to be chosen here. A leftover must not look like it still is.
  delete (stored as { sttLocale?: string }).sttLocale;
  const merged = { ...DEFAULT_SETTINGS, ...stored };
  return {
    ...merged,
    // The server URL is compiled in, so the constant always wins over whatever is on disk.
    // Without this, moving the server would mean a stale tunnel URL saved by an earlier
    // build kept being called, with no screen left that could correct it.
    proxyBaseUrl: AWAAZ_SERVER_URL,
    // 150 was the old default, saved along with everything else. Prompts that size were a
    // large part of every step's delay.
    maxNodesPerSnapshot:
      merged.maxNodesPerSnapshot === 150
        ? DEFAULT_SETTINGS.maxNodesPerSnapshot
        : merged.maxNodesPerSnapshot,
    sttEngine: merged.sttEngine === 'vexyl' ? 'vexyl' : 'android',
  };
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
