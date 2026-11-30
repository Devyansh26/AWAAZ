import { createMMKV } from 'react-native-mmkv';

/**
 * On-device storage for settings, run history and diagnostics.
 *
 * MMKV is used rather than AsyncStorage because the agent reads and writes from a Headless
 * JS task as well as from the UI: MMKV is synchronous and backed by a memory-mapped file,
 * so both JS runtimes see the same data without a round trip.
 *
 * Secrets never live here — the API key goes to the Keystore through
 * `AwaazNative.setSecret`. Nothing in this file leaves the device.
 */
export const storage = createMMKV({ id: 'awaaz' });

/** Reads and parses a JSON value, returning [fallback] when absent or corrupt. */
export function readJson<T>(key: string, fallback: T): T {
  const raw = storage.getString(key);
  if (raw === undefined) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    // A half-written or schema-changed value must never break startup.
    storage.remove(key);
    return fallback;
  }
}

/** Serialises [value] under [key]. */
export function writeJson(key: string, value: unknown): void {
  storage.set(key, JSON.stringify(value));
}
