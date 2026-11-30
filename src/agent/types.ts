import { z } from 'zod';
import { SYSTEM_CONTROLS } from '../native/types';
import { SCENARIO_KINDS } from './messages';
import type { NodeIdentity } from './screen';
import type { Timings } from './timings';

/**
 * Everything the model is allowed to say, as zod schemas.
 *
 * The model's output is untrusted input: it arrives as a JSON string that may be
 * truncated, may invent fields, may use the wrong types. Nothing reaches the phone
 * without passing through one of these.
 */

// --- The plan ------------------------------------------------------------------

export const subGoalSchema = z.object({
  id: z.number().int().positive(),
  /** What this step achieves, in one line of English. */
  goal: z.string().min(1).max(300),
  /** Best guess at which app does it; the agent may discover otherwise. */
  targetApp: z.string().max(80).optional().default(''),
  /** Sub-goals that must complete first. */
  dependsOn: z.array(z.number().int().positive()).optional().default([]),
  /** True when finishing this step sends, books, pays, posts or deletes something. */
  sensitive: z.boolean().optional().default(false),
  /** Selects the done-criteria and the spoken failure message. */
  kind: z.enum(SCENARIO_KINDS).optional().default('other'),
  /** Any one of these visible on screen proves success, e.g. "6:00". */
  expect: z.array(z.string().min(1).max(80)).max(6).optional().default([]),
  /** `toggle`: the state the user asked for. */
  wantOn: z.boolean().optional(),
  /** What to type into a search box or address bar. Always English, in Latin letters. */
  searchQueryEnglish: z.string().min(1).max(200).optional(),
  /** Who it is for, exactly as the user said it. */
  contactName: z.string().min(1).max(80).optional(),
  /** The same name in Latin letters: contacts may be saved either way. */
  contactNameLatin: z.string().min(1).max(80).optional(),
  /** Words dictated to a person, exactly as said. Absent when they must be composed. */
  messageBody: z.string().min(1).max(1000).optional(),
  /** The user asked for the message to be translated, so it differs from what they said. */
  messageTranslated: z.boolean().optional(),
});

export type SubGoal = z.infer<typeof subGoalSchema>;

export const planSchema = z.object({
  /** The language the user spoke. */
  detectedLanguage: z.string().max(40).optional().default(''),
  /** The language to answer in: the one spoken, unless they asked for another. */
  replyLanguage: z.string().max(40).optional().default(''),
  /** What the user wants, in English. */
  intentEnglish: z.string().max(400).optional().default(''),
  // For the common single-step request; copied into the sub-goal they belong to.
  searchQueryEnglish: z.string().min(1).max(200).optional(),
  appNameEnglish: z.string().min(1).max(80).optional(),
  contactName: z.string().min(1).max(80).optional(),
  messageBody: z.string().min(1).max(1000).optional(),
  subGoals: z.array(subGoalSchema).min(1).max(8),
});

export type Plan = z.infer<typeof planSchema>;

/** How a sub-goal is going. Drives the overlay checklist. */
export type SubGoalState = 'pending' | 'active' | 'done' | 'failed' | 'skipped';

export interface SubGoalProgress {
  readonly subGoal: SubGoal;
  readonly state: SubGoalState;
  /** What happened, once it is no longer pending. */
  readonly summary?: string;
}

// --- Tool arguments -------------------------------------------------------------

export const openAppArgs = z.object({
  app: z.string().min(1).max(80),
});

export const clickArgs = z.object({
  nodeId: z.number().int().nonnegative(),
});

export const typeTextArgs = z.object({
  nodeId: z.number().int().nonnegative(),
  text: z.string().max(2000),
  /** Press the keyboard's Search/Go/Send key afterwards. */
  submit: z.boolean().optional().default(false),
});

export const scrollArgs = z.object({
  direction: z.enum(['forward', 'backward']).optional().default('forward'),
});

export const swipeArgs = z.object({
  x1: z.number(),
  y1: z.number(),
  x2: z.number(),
  y2: z.number(),
  durationMs: z.number().int().min(50).max(3000).optional().default(300),
});

export const waitArgs = z.object({
  ms: z.number().int().min(0).max(15000).optional().default(1000),
});

export const rememberArgs = z.object({
  key: z.string().min(1).max(60),
  value: z.string().min(1).max(500),
});

export const askUserArgs = z.object({
  question: z.string().min(1).max(300),
});

export const stageActionArgs = z.object({
  /** What will happen, phrased for the user in their language. */
  description: z.string().min(1).max(400),
  /** The exact final tap, so the agent can commit it after confirmation. */
  howToCommit: z.string().min(1).max(300),
  /** Node that commits it, when one is on screen right now. */
  nodeId: z.number().int().nonnegative().optional(),
});

export const goalDoneArgs = z.object({
  summary: z.string().min(1).max(300),
});

export const failArgs = z.object({
  reason: z.string().min(1).max(300),
});

export const finishArgs = z.object({
  /** Said aloud and shown when the run ends. Short, in the user's language. */
  summary: z.string().min(1).max(400),
});

/** Device state no app screen exposes; everything here is reversible. */
export const systemControlArgs = z.object({
  control: z.enum(SYSTEM_CONTROLS),
});

export const requestScreenshotArgs = z.object({
  reason: z.string().max(200).optional().default(''),
});

// --- The decision the loop acts on -----------------------------------------------

/** One validated tool call, ready to execute. */
export type AgentAction =
  | { kind: 'open_app'; args: z.infer<typeof openAppArgs> }
  | { kind: 'click'; args: z.infer<typeof clickArgs> }
  | { kind: 'long_click'; args: z.infer<typeof clickArgs> }
  | { kind: 'type_text'; args: z.infer<typeof typeTextArgs> }
  | { kind: 'scroll'; args: z.infer<typeof scrollArgs> }
  | { kind: 'swipe'; args: z.infer<typeof swipeArgs> }
  | { kind: 'back'; args: Record<string, never> }
  | { kind: 'home'; args: Record<string, never> }
  | { kind: 'wait'; args: z.infer<typeof waitArgs> }
  | { kind: 'system_control'; args: z.infer<typeof systemControlArgs> }
  | { kind: 'request_screenshot'; args: z.infer<typeof requestScreenshotArgs> }
  | { kind: 'remember'; args: z.infer<typeof rememberArgs> }
  | { kind: 'ask_user'; args: z.infer<typeof askUserArgs> }
  | { kind: 'stage_action'; args: z.infer<typeof stageActionArgs> }
  | { kind: 'goal_done'; args: z.infer<typeof goalDoneArgs> }
  | { kind: 'fail'; args: z.infer<typeof failArgs> }
  | { kind: 'finish'; args: z.infer<typeof finishArgs> };

export type AgentActionKind = AgentAction['kind'];

/** An action prepared up to the point of no return, awaiting one confirmation. */
export interface StagedAction {
  readonly subGoalId: number;
  readonly description: string;
  readonly howToCommit: string;
  readonly nodeId?: number;
  /** Snapshot the commit node belongs to; a later screen invalidates it. */
  readonly snapshotId: number;
  readonly packageName: string;
  /** The control itself, so the commit taps that one and nothing similar. */
  readonly target?: NodeIdentity;
  /** What else was on screen; the commit refuses to act on a different one. */
  readonly labels: readonly string[];
  /** Field contents being committed. They must be unchanged. */
  readonly drafts: readonly string[];
}

/** One entry in the compressed history the model sees each step. */
export interface HistoryEntry {
  readonly step: number;
  readonly subGoalId: number;
  readonly action: string;
  readonly result: string;
  readonly success: boolean;
  readonly packageName: string;
  readonly at: number;
}

/** How a run ended. Every run reaches exactly one of these. */
export type RunOutcome =
  /** The agent called `finish`. */
  | 'finished'
  /** The agent gave up, or the plan could not be rescued. */
  | 'failed'
  /** The agent needs an answer before it can continue. */
  | 'needsUser'
  /** The user pressed Stop, or declined the confirmation. */
  | 'cancelled';

export interface RunResult {
  readonly outcome: RunOutcome;
  readonly timings?: Timings;
  /** Language the replies are in, for choosing a voice. */
  readonly language: string;
  /** Shown to the user and spoken, in their language. */
  readonly message: string;
  readonly plan: readonly SubGoalProgress[];
  readonly history: readonly HistoryEntry[];
  readonly facts: Readonly<Record<string, string>>;
  readonly steps: number;
  readonly startedAt: number;
  readonly endedAt: number;
}
