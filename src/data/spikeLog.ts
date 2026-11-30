import { readJson, writeJson } from './storage';

/**
 * Storage for the Milestone 1 background-execution spike.
 *
 * The spike runs inside the Headless JS task while the user is in other apps, so it cannot
 * push results into a React component — it writes them here, and the Home screen polls.
 * MMKV is visible to both JS runtimes, so this works whether the task shares the UI
 * runtime or got its own.
 */

const KEY = 'spike:lastRun';

export type SpikeState = 'running' | 'passed' | 'failed' | 'stopped';

/** What the spike observed. The verdict answers section 0's go/no-go question. */
export interface SpikeRecord {
  readonly state: SpikeState;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly targetDurationMs: number;
  readonly intervalMs: number;
  readonly elapsedMs: number;
  /** Successful `getSnapshot` calls. */
  readonly iterations: number;
  readonly failures: number;
  /** Largest observed delay between two ticks — the real test for a frozen runtime. */
  readonly longestGapMs: number;
  /** Foreground packages seen, proving the loop read other apps' screens. */
  readonly packagesSeen: readonly string[];
  readonly lastError: string | null;
  /** Filled in when the run ends. */
  readonly verdict: string | null;
}

/** The most recent spike run, or null if it has never been run on this device. */
export function readSpikeRecord(): SpikeRecord | null {
  return readJson<SpikeRecord | null>(KEY, null);
}

/** Overwrites the stored record. */
export function writeSpikeRecord(record: SpikeRecord): void {
  writeJson(KEY, record);
}

/** Clears the stored record. */
export function clearSpikeRecord(): void {
  writeJson(KEY, null);
}
