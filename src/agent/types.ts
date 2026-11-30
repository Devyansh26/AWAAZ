import { z } from 'zod';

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
  /** What this step achieves, in one line. */
  goal: z.string().min(1).max(300),
  /** Best guess at which app does it; the agent may discover otherwise. */
  targetApp: z.string().max(80).optional().default(''),
  /** Sub-goals that must complete first. */
  dependsOn: z.array(z.number().int().positive()).optional().default([]),
  /** True when finishing this step sends, books, pays, posts or deletes something. */
  sensitive: z.boolean().optional().default(false),
});

export type SubGoal = z.infer<typeof subGoalSchema>;

export const planSchema = z.object({
  /** The language the user spoke, so replies come back in it. */
  language: z.string().max(40).optional().default('en'),
  /** One-line restatement of the whole task, for the overlay and the logs. */
  summary: z.string().max(300).optional().default(''),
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
  /** Shown to the user and spoken, in their language. */
  readonly message: string;
  readonly plan: readonly SubGoalProgress[];
  readonly history: readonly HistoryEntry[];
  readonly facts: Readonly<Record<string, string>>;
  readonly steps: number;
  readonly startedAt: number;
  readonly endedAt: number;
}
