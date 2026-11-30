import type { HistoryEntry, RunOutcome, SubGoalProgress } from '../agent/types';
import type { Timings } from '../agent/timings';
import type { RunSource } from '../native/types';
import { readJson, writeJson } from './storage';

const KEY = 'runs:v1';

/** How many runs are kept. Enough to review a demo, small enough to stay fast. */
const MAX_RUNS = 40;

/** One completed run, as the Home and Logs screens show it. */
export interface RunRecord {
  readonly id: string;
  /** What the user said or typed. */
  readonly task: string;
  /** How the task arrived. */
  readonly source: RunSource;
  readonly outcome: RunOutcome;
  /** The closing message, in the user's language. */
  readonly message: string;
  readonly plan: readonly SubGoalProgress[];
  readonly history: readonly HistoryEntry[];
  readonly facts: Readonly<Record<string, string>>;
  readonly steps: number;
  readonly startedAt: number;
  readonly endedAt: number;
  /** The language the run was answered in. */
  readonly language?: string;
  readonly timings?: Timings;
  /** What was heard and how it was understood. Shown in Logs; never leaves the device. */
  readonly voice?: readonly VoiceLogEntry[];
}

export interface VoiceLogEntry {
  readonly heard: string;
  readonly meaning: string;
}

/** Every stored run, newest first. */
export function readRuns(): RunRecord[] {
  return readJson<RunRecord[]>(KEY, []);
}

/**
 * Stores a finished run.
 *
 * Written from the Headless JS task, read by the UI — which may be a different JS runtime
 * entirely, so this goes through MMKV rather than any in-memory store.
 */
export function appendRun(record: RunRecord): void {
  const runs = readRuns();
  writeJson(KEY, [record, ...runs].slice(0, MAX_RUNS));
}

/** The most recent run, or null on a fresh install. */
export function latestRun(): RunRecord | null {
  return readRuns()[0] ?? null;
}

export function clearRuns(): void {
  writeJson(KEY, []);
}

/** Mints an id that sorts by time and does not collide across runtimes. */
export function newRunId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * The whole run as plain text, for the Copy button.
 *
 * Worth having because the most useful bug report for an agent is the full trace: what it
 * planned, what it saw, what it tapped and what came back.
 */
export function formatRunAsText(run: RunRecord): string {
  const duration = Math.round((run.endedAt - run.startedAt) / 1000);
  const lines: string[] = [
    `Awaaz run ${new Date(run.startedAt).toLocaleString()}`,
    `Task (${run.source}): ${run.task}`,
    `Outcome: ${run.outcome} after ${run.steps} steps in ${duration}s`,
    `Result: ${run.message}`,
    ...(run.language ? [`Language: ${run.language}`] : []),
    '',
    'PLAN',
    ...run.plan.map(
      entry =>
        `  [${entry.state}] ${entry.subGoal.id}. ${entry.subGoal.goal}` +
        `${entry.subGoal.sensitive ? ' (sensitive)' : ''}` +
        `${entry.summary ? ` — ${entry.summary}` : ''}`,
    ),
  ];

  const facts = Object.entries(run.facts);
  if (facts.length > 0) {
    lines.push(
      '',
      'FACTS',
      ...facts.map(([key, value]) => `  ${key}: ${value}`),
    );
  }

  if (run.voice?.length) {
    lines.push(
      '',
      'HEARD',
      ...run.voice.map(entry => `  "${entry.heard}" -> ${entry.meaning}`),
    );
  }
  if (run.timings) {
    lines.push(
      '',
      'TIMINGS',
      ...Object.entries(run.timings).map(
        ([stage, value]) =>
          `  ${stage}: ${value}${stage === 'modelCalls' ? '' : ' ms'}`,
      ),
    );
  }

  lines.push(
    '',
    'STEPS',
    ...run.history.map(
      entry =>
        `  ${entry.step}. [${entry.packageName}] ${entry.action} -> ` +
        `${entry.success ? 'ok' : 'FAILED'}: ${entry.result}`,
    ),
  );

  return lines.join('\n');
}
