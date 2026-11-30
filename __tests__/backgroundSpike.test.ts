import {
  judge,
  runBackgroundSpike,
  SPIKE_DEFAULT_DURATION_MS,
} from '../src/agent/backgroundSpike';
import { readSpikeRecord, type SpikeRecord } from '../src/data/spikeLog';
import { storage } from '../src/data/storage';
import { FakeNativeBridge } from './fakes/FakeNativeBridge';

function record(overrides: Partial<SpikeRecord> = {}): SpikeRecord {
  return {
    state: 'running',
    startedAt: 0,
    updatedAt: 60_000,
    targetDurationMs: 60_000,
    intervalMs: 1_000,
    elapsedMs: 60_000,
    iterations: 60,
    failures: 0,
    longestGapMs: 1_050,
    packagesSeen: ['com.android.chrome'],
    lastError: null,
    verdict: null,
    ...overrides,
  };
}

describe('judge', () => {
  it('passes a loop that ticked on schedule and saw another app', () => {
    const result = judge(record());

    expect(result.state).toBe('passed');
    expect(result.verdict).toContain('60 snapshots');
    expect(result.verdict).toContain('read 1 app(s)');
  });

  it('passes but flags that only Awaaz itself was seen', () => {
    const result = judge(record({ packagesSeen: ['com.awaaz.app'] }));

    expect(result.state).toBe('passed');
    expect(result.verdict).toContain('only ever saw Awaaz itself');
  });

  it('fails when too few ticks landed', () => {
    const result = judge(record({ iterations: 20 }));

    expect(result.state).toBe('failed');
    expect(result.verdict).toContain('20/60 snapshots landed');
  });

  it('fails when the runtime stalled, even if the totals look fine', () => {
    const result = judge(record({ longestGapMs: 18_000 }));

    expect(result.state).toBe('failed');
    expect(result.verdict).toContain('stalled for 18000ms');
  });

  it('fails when most snapshot calls errored', () => {
    const result = judge(
      record({ iterations: 55, failures: 56, longestGapMs: 1_000 }),
    );

    expect(result.state).toBe('failed');
    expect(result.verdict).toContain('56 snapshot calls failed');
  });

  it('scales the gap limit with the polling interval', () => {
    const slowPolling = judge(
      record({
        intervalMs: 5_000,
        iterations: 12,
        targetDurationMs: 60_000,
        longestGapMs: 14_000,
      }),
    );
    const fastPolling = judge(
      record({ intervalMs: 1_000, longestGapMs: 14_000 }),
    );

    expect(slowPolling.state).toBe('passed');
    expect(fastPolling.state).toBe('failed');
  });
});

describe('runBackgroundSpike', () => {
  beforeEach(() => {
    // react-native-mmkv swaps in an in-memory store under Jest; clear it between tests.
    storage.clearAll();
  });

  it('polls the screen for the requested duration and records what it saw', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [{ packageName: 'com.android.chrome' }];

    const result = await runBackgroundSpike(bridge, {
      durationMs: 400,
      intervalMs: 40,
    });

    expect(result.state).toBe('passed');
    expect(result.iterations).toBeGreaterThanOrEqual(9);
    expect(result.packagesSeen).toEqual(['com.android.chrome']);
    expect(bridge.callsTo('getSnapshot').length).toBe(result.iterations);
  });

  it('persists progress so the UI can poll it from the other JS runtime', async () => {
    const bridge = new FakeNativeBridge();

    await runBackgroundSpike(bridge, { durationMs: 200, intervalMs: 40 });

    const stored = readSpikeRecord();
    expect(stored?.state).toBe('passed');
    expect(stored?.iterations).toBeGreaterThan(0);
  });

  it('counts snapshot failures without giving up', async () => {
    const bridge = new FakeNativeBridge();
    bridge.snapshotError = new Error('E_NO_ACCESSIBILITY');

    const result = await runBackgroundSpike(bridge, {
      durationMs: 200,
      intervalMs: 40,
    });

    expect(result.failures).toBe(1);
    expect(result.lastError).toBe('E_NO_ACCESSIBILITY');
    expect(result.iterations).toBeGreaterThan(0);
  });

  it('stops immediately when the user aborts', async () => {
    const bridge = new FakeNativeBridge();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 40);

    const result = await runBackgroundSpike(
      bridge,
      { durationMs: 5_000, intervalMs: 20 },
      controller.signal,
    );

    expect(result.state).toBe('stopped');
    expect(result.elapsedMs).toBeLessThan(5_000);
    expect(result.verdict).toContain('Stopped by the user');
  });

  it('defaults to a one-minute run', () => {
    expect(SPIKE_DEFAULT_DURATION_MS).toBe(60_000);
  });
});
