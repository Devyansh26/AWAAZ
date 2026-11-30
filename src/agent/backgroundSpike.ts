import type { SpikeRecord } from '../data/spikeLog';
import { writeSpikeRecord } from '../data/spikeLog';
import type { NativeBridge } from '../native/types';
import { delay, isAborted } from '../util/async';
import { logger } from '../util/logger';

/**
 * De-risks the central architectural bet (section 0 of the brief): can a JavaScript loop
 * keep reading the screen while the user is inside *another* app?
 *
 * Awaaz's brain is TypeScript, hosted in a Headless JS task. If Android freezes that
 * runtime whenever the RN activity leaves the foreground, the agent loop has to move into
 * Kotlin. So before any of it is built, this spike polls `getSnapshot` for a minute and
 * measures what actually happens.
 *
 * It judges three things, because "it kept running" is not enough:
 *  - **liveness**: did we get roughly the expected number of ticks?
 *  - **smoothness**: was any single gap between ticks far longer than the interval? A
 *    frozen-then-resumed runtime shows up here even when the totals look fine.
 *  - **reach**: did we see packages other than Awaaz's own, i.e. did it really read other
 *    apps while they owned the screen?
 */

/** Default spike shape; the Debug/Home control can override both. */
export const SPIKE_DEFAULT_DURATION_MS = 60_000;
export const SPIKE_DEFAULT_INTERVAL_MS = 1_000;

/** A gap larger than this means the runtime was suspended, not merely slow. */
const GAP_TOLERANCE_MS = 2_500;

/** Fraction of the expected ticks that must land for the loop to count as healthy. */
const MIN_TICK_RATIO = 0.8;

export interface SpikeOptions {
  readonly durationMs?: number;
  readonly intervalMs?: number;
}

/**
 * Runs the spike to completion, persisting progress after every tick so the UI can show
 * it live and so a crash still leaves evidence behind.
 *
 * @param bridge the native bridge (a fake in tests)
 * @param options duration and polling interval
 * @param signal aborts the spike when the user presses Stop
 * @returns the final record, including the verdict
 */
export async function runBackgroundSpike(
  bridge: NativeBridge,
  options: SpikeOptions = {},
  signal?: AbortSignal,
): Promise<SpikeRecord> {
  const targetDurationMs = options.durationMs ?? SPIKE_DEFAULT_DURATION_MS;
  const intervalMs = options.intervalMs ?? SPIKE_DEFAULT_INTERVAL_MS;
  const startedAt = Date.now();

  let iterations = 0;
  let failures = 0;
  let longestGapMs = 0;
  let lastTickAt = startedAt;
  let lastError: string | null = null;
  const packagesSeen = new Set<string>();

  const snapshot = (
    state: SpikeRecord['state'],
    verdict: string | null,
  ): SpikeRecord => ({
    state,
    startedAt,
    updatedAt: Date.now(),
    targetDurationMs,
    intervalMs,
    elapsedMs: Date.now() - startedAt,
    iterations,
    failures,
    longestGapMs,
    packagesSeen: [...packagesSeen],
    lastError,
    verdict,
  });

  logger.info(
    `Background spike starting: ${targetDurationMs}ms at ${intervalMs}ms intervals`,
  );
  writeSpikeRecord(snapshot('running', null));

  // Ticks are scheduled against a fixed cadence rather than "sleep the interval after
  // each snapshot": otherwise the time spent reading the screen is added to every period
  // and the tick count drifts low even on a perfectly healthy runtime.
  let tick = 0;
  while (tick * intervalMs < targetDurationMs) {
    if (signal?.aborted) {
      const stopped = snapshot(
        'stopped',
        'Stopped by the user before completing.',
      );
      writeSpikeRecord(stopped);
      return stopped;
    }

    const now = Date.now();
    if (tick > 0) {
      longestGapMs = Math.max(longestGapMs, now - lastTickAt);
    }
    lastTickAt = now;

    try {
      const screen = await bridge.getSnapshot();
      iterations += 1;
      if (screen.packageName) {
        packagesSeen.add(screen.packageName);
      }
    } catch (error) {
      if (isAborted(error)) {
        const stopped = snapshot(
          'stopped',
          'Stopped by the user before completing.',
        );
        writeSpikeRecord(stopped);
        return stopped;
      }
      failures += 1;
      lastError = error instanceof Error ? error.message : String(error);
    }

    writeSpikeRecord(snapshot('running', null));

    // Skip over any slots the runtime slept through instead of firing a catch-up burst,
    // so the tick count stays an honest measure of how often the loop actually ran.
    const elapsed = Date.now() - startedAt;
    tick = Math.max(tick + 1, Math.ceil(elapsed / intervalMs));
    const sleepFor = startedAt + tick * intervalMs - Date.now();
    if (sleepFor <= 0) {
      continue;
    }
    try {
      await delay(sleepFor, signal);
    } catch (error) {
      if (!isAborted(error)) {
        throw error;
      }
      const stopped = snapshot(
        'stopped',
        'Stopped by the user before completing.',
      );
      writeSpikeRecord(stopped);
      return stopped;
    }
  }

  const result = judge(snapshot('running', null));
  writeSpikeRecord(result);
  logger.info(`Background spike ${result.state}: ${result.verdict ?? ''}`);
  return result;
}

/**
 * Turns the raw counters into a pass/fail verdict.
 *
 * Exported for the unit tests, which drive it with hand-written records rather than
 * waiting a real minute.
 */
export function judge(record: SpikeRecord): SpikeRecord {
  const expectedTicks = Math.max(
    1,
    Math.floor(record.targetDurationMs / record.intervalMs),
  );
  const tickRatio = record.iterations / expectedTicks;
  const gapLimit = Math.max(record.intervalMs * 3, GAP_TOLERANCE_MS);
  const reachedOtherApps = record.packagesSeen.some(
    pkg => pkg !== 'com.awaaz.app' && pkg !== '',
  );

  const problems: string[] = [];
  if (tickRatio < MIN_TICK_RATIO) {
    problems.push(
      `only ${
        record.iterations
      }/${expectedTicks} snapshots landed (${Math.round(tickRatio * 100)}%)`,
    );
  }
  if (record.longestGapMs > gapLimit) {
    problems.push(
      `the loop stalled for ${record.longestGapMs}ms once (limit ${gapLimit}ms)`,
    );
  }
  if (record.failures > record.iterations) {
    problems.push(`${record.failures} snapshot calls failed`);
  }

  if (problems.length > 0) {
    return {
      ...record,
      state: 'failed',
      verdict: `Headless JS is not reliable enough here: ${problems.join(
        '; ',
      )}.`,
    };
  }

  const reachNote = reachedOtherApps
    ? `read ${record.packagesSeen.length} app(s) while they were in front`
    : 'only ever saw Awaaz itself — re-run while switching to another app to confirm reach';
  return {
    ...record,
    state: 'passed',
    verdict: `Loop survived ${Math.round(record.elapsedMs / 1000)}s with ${
      record.iterations
    } snapshots, worst gap ${record.longestGapMs}ms; ${reachNote}.`,
  };
}
