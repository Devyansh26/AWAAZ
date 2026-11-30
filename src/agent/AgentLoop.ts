import type { AgentSettings } from '../data/AgentConfig';
import type {
  ActionResult,
  NativeBridge,
  ScreenSnapshot,
} from '../native/types';
import { AbortedError, isAborted } from '../util/async';
import { logger } from '../util/logger';
import type { LlmClient } from './LlmClient';
import { LlmError } from './LlmClient';
import { Planner } from './Planner';
import { buildStepMessages } from './PromptBuilder';
import { SafetyPolicy } from './SafetyPolicy';
import { Scratchpad } from './Scratchpad';
import { TOOL_DEFINITIONS, parseToolCall } from './ToolDefinitions';
import type {
  AgentAction,
  HistoryEntry,
  RunResult,
  StagedAction,
  SubGoal,
  SubGoalProgress,
  SubGoalState,
} from './types';

/**
 * Hooks the loop uses to tell the world what it is doing.
 *
 * The loop itself knows nothing about overlays, speech or storage — it reports, and the
 * caller decides what that means. That keeps the whole brain testable with a fake phone
 * and a scripted model.
 */
export interface AgentCallbacks {
  /** The plan, whenever it is created or revised. */
  onPlan?(plan: readonly SubGoalProgress[], summary: string): void;
  /** A one-line description of what the agent is doing right now. */
  onStatus?(status: string): void;
  /** Every action and its outcome. */
  onStep?(entry: HistoryEntry): void;
  /**
   * Everything staged, ready for one confirmation.
   *
   * @returns true to commit, false to cancel the whole run
   */
  onConfirm?(
    staged: readonly StagedAction[],
    summary: string,
  ): Promise<boolean>;
  /** A question the agent cannot continue without. */
  onAsk?(question: string): void;
}

/** Everything the loop needs. All injected, so none of it has to be real in a test. */
export interface AgentLoopDeps {
  readonly bridge: NativeBridge;
  readonly llm: LlmClient;
  readonly settings: AgentSettings;
  readonly callbacks?: AgentCallbacks;
}

/** Identical failed actions before the loop decides it is stuck. */
const LOOP_DETECTION_THRESHOLD = 3;

/** How long to let a screen settle before reading it. */
const SETTLE_TIMEOUT_MS = 1200;

/**
 * The agent.
 *
 * Two layers. The **planner** turns one sentence into an ordered list of sub-goals, once.
 * Then for each sub-goal an **observe-act-verify loop** runs: read the screen, ask the
 * model for exactly one action, check it against the safety policy, perform it, record
 * what happened, read the screen again.
 *
 * Anything irreversible is prepared but not performed. The run gathers those up and, at
 * the end, asks for a single confirmation covering all of them — which is the whole point
 * of the product and the reason the loop does not simply let the model tap Send.
 *
 * Every run ends in exactly one terminal state: finished, failed, needsUser or cancelled.
 * There is no path out of here that leaves the user wondering.
 */
export class AgentLoop {
  private readonly planner: Planner;
  private readonly safety: SafetyPolicy;
  private readonly scratchpad = new Scratchpad();
  private readonly history: HistoryEntry[] = [];
  private readonly staged: StagedAction[] = [];

  private progress: SubGoalProgress[] = [];
  private language = 'en';
  private steps = 0;

  constructor(private readonly deps: AgentLoopDeps) {
    this.planner = new Planner(deps.llm);
    this.safety = new SafetyPolicy(deps.settings);
  }

  /**
   * Runs [task] to completion.
   *
   * Never throws: every failure, including a dead model or a revoked permission, comes
   * back as a [RunResult] the caller can show and speak.
   */
  async run(task: string, signal?: AbortSignal): Promise<RunResult> {
    const startedAt = Date.now();
    try {
      return await this.execute(task, signal);
    } catch (error) {
      if (isAborted(error) || signal?.aborted) {
        return this.result('cancelled', 'Stopped.', startedAt);
      }
      const message =
        error instanceof LlmError
          ? error.message
          : `Something went wrong: ${
              error instanceof Error ? error.message : String(error)
            }`;
      logger.error('Agent run failed', error);
      return this.result('failed', message, startedAt);
    }
  }

  private async execute(
    task: string,
    signal?: AbortSignal,
  ): Promise<RunResult> {
    const startedAt = Date.now();

    this.status('Planning…');
    const plan = await this.planner.plan(task, signal);
    this.language = plan.language || 'en';
    this.progress = plan.subGoals.map(subGoal => ({
      subGoal,
      state: 'pending',
    }));
    this.deps.callbacks?.onPlan?.(this.progress, plan.summary || task);

    let replans = 0;
    const maxReplans = 2;

    while (true) {
      this.throwIfAborted(signal);

      const next = this.nextSubGoal();
      if (!next) {
        break;
      }

      this.setState(next.id, 'active');
      const outcome = await this.runSubGoal(task, next, signal);

      if (outcome.kind === 'done') {
        this.setState(next.id, 'done', outcome.summary);
        continue;
      }
      if (outcome.kind === 'finished') {
        this.setState(next.id, 'done', outcome.summary);
        return await this.settleRun(outcome.summary, startedAt, signal);
      }
      if (outcome.kind === 'asked') {
        this.setState(next.id, 'failed', 'waiting for the user');
        this.deps.callbacks?.onAsk?.(outcome.question);
        return this.result('needsUser', outcome.question, startedAt);
      }
      if (outcome.kind === 'cancelled') {
        this.setState(next.id, 'failed', 'stopped');
        return this.result('cancelled', outcome.reason, startedAt);
      }

      // Failed. Replan once or twice, then give up honestly.
      this.setState(next.id, 'failed', outcome.reason);
      if (replans >= maxReplans) {
        return this.result(
          'failed',
          `I could not finish this: ${outcome.reason}`,
          startedAt,
        );
      }
      replans++;
      this.status('Rethinking the plan…');
      try {
        const revised = await this.planner.replan(
          task,
          this.progress,
          outcome.reason,
          this.scratchpad,
          signal,
        );
        this.adoptRevisedPlan(revised.subGoals);
        this.deps.callbacks?.onPlan?.(this.progress, revised.summary || task);
      } catch (error) {
        logger.warn('Replan failed', error);
        return this.result(
          'failed',
          `I could not finish this: ${outcome.reason}`,
          startedAt,
        );
      }
    }

    // Every sub-goal is accounted for without an explicit finish().
    const anyFailed = this.progress.some(entry => entry.state === 'failed');
    const summary = anyFailed
      ? 'I finished what I could, but some steps did not work.'
      : 'Done.';
    return await this.settleRun(summary, startedAt, signal);
  }

  // --- One sub-goal -------------------------------------------------------------

  private async runSubGoal(
    task: string,
    subGoal: SubGoal,
    signal?: AbortSignal,
  ): Promise<SubGoalOutcome> {
    let stepsHere = 0;
    let lastError: string | undefined;
    let screenshot: string | undefined;
    const recentFailures: string[] = [];

    while (stepsHere < this.deps.settings.maxStepsPerGoal) {
      this.throwIfAborted(signal);
      if (this.steps >= this.deps.settings.maxStepsTotal) {
        return {
          kind: 'failed',
          reason: `I used all ${this.deps.settings.maxStepsTotal} steps I am allowed for one task.`,
        };
      }

      const snapshot = await this.readScreen();
      if (this.safety.isPackageBlocked(snapshot.packageName)) {
        return {
          kind: 'failed',
          reason: `${snapshot.packageName} is on the blocked list, so I stopped here.`,
        };
      }

      const decision = await this.decide(
        task,
        subGoal,
        snapshot,
        lastError,
        screenshot,
        signal,
      );
      lastError = undefined;
      screenshot = undefined;

      if (!decision.ok) {
        // One malformed reply is a formatting slip; two in a row is a broken deployment.
        if (lastError) {
          return { kind: 'failed', reason: decision.error };
        }
        lastError = decision.error;
        continue;
      }

      const action = decision.action;
      stepsHere++;
      this.steps++;

      const terminal = await this.handleTerminalAction(
        action,
        subGoal,
        snapshot,
        signal,
      );
      if (terminal) {
        return terminal;
      }

      if (action.kind === 'request_screenshot') {
        // Vision fallback is a setting because it costs real tokens.
        if (!this.deps.settings.visionFallback) {
          this.record(subGoal.id, 'request_screenshot', snapshot.packageName, {
            success: false,
            message:
              'Screenshots are turned off in settings. Work from the node list.',
          });
          continue;
        }
        this.record(subGoal.id, 'request_screenshot', snapshot.packageName, {
          success: true,
          message: 'Screenshot attached to the next step.',
        });
        continue;
      }

      const verdict = this.safety.evaluate(action, snapshot, subGoal);
      if (verdict.kind === 'block') {
        this.record(subGoal.id, describe(action), snapshot.packageName, {
          success: false,
          message: verdict.reason,
          errorType: 'BLOCKED',
        });
        continue;
      }
      if (verdict.kind === 'stage') {
        // The model tried to commit something. Capture it instead and tell it so.
        this.stage(subGoal.id, snapshot, {
          description: `${describe(action)} on "${snapshot.packageName}"`,
          howToCommit: verdict.reason,
          ...(action.kind === 'click' || action.kind === 'long_click'
            ? { nodeId: action.args.nodeId }
            : {}),
        });
        this.record(subGoal.id, describe(action), snapshot.packageName, {
          success: false,
          message: `Held back: ${verdict.reason} It is staged for the user to confirm.`,
        });
        return { kind: 'done', summary: 'Prepared, waiting for confirmation.' };
      }

      if (this.safety.isDryRun) {
        this.record(subGoal.id, describe(action), snapshot.packageName, {
          success: true,
          message: 'Dry run: not performed.',
        });
        continue;
      }

      const result = await this.perform(action, snapshot);
      this.record(subGoal.id, describe(action), snapshot.packageName, result);

      if (!result.success) {
        const signature = `${describe(action)}:${
          result.errorType ?? result.message
        }`;
        recentFailures.push(signature);
        if (isStuck(recentFailures)) {
          return {
            kind: 'failed',
            reason: `I tried "${describe(
              action,
            )}" ${LOOP_DETECTION_THRESHOLD} times and it kept failing: ${
              result.message
            }`,
          };
        }
      } else {
        recentFailures.length = 0;
      }
    }

    return {
      kind: 'failed',
      reason: `I could not finish "${subGoal.goal}" within ${this.deps.settings.maxStepsPerGoal} steps.`,
    };
  }

  /** Handles the actions that end a sub-goal or the run. */
  private async handleTerminalAction(
    action: AgentAction,
    subGoal: SubGoal,
    snapshot: ScreenSnapshot,
    signal?: AbortSignal,
  ): Promise<SubGoalOutcome | null> {
    switch (action.kind) {
      case 'goal_done':
        this.record(subGoal.id, 'goal_done', snapshot.packageName, {
          success: true,
          message: action.args.summary,
        });
        return { kind: 'done', summary: action.args.summary };

      case 'finish':
        this.record(subGoal.id, 'finish', snapshot.packageName, {
          success: true,
          message: action.args.summary,
        });
        return { kind: 'finished', summary: action.args.summary };

      case 'fail':
        this.record(subGoal.id, 'fail', snapshot.packageName, {
          success: false,
          message: action.args.reason,
        });
        return { kind: 'failed', reason: action.args.reason };

      case 'ask_user':
        this.record(subGoal.id, 'ask_user', snapshot.packageName, {
          success: true,
          message: action.args.question,
        });
        return { kind: 'asked', question: action.args.question };

      case 'remember':
        this.scratchpad.remember(action.args.key, action.args.value);
        this.record(
          subGoal.id,
          `remember(${action.args.key})`,
          snapshot.packageName,
          {
            success: true,
            message: action.args.value,
          },
        );
        return null;

      case 'stage_action': {
        this.stage(subGoal.id, snapshot, {
          description: action.args.description,
          howToCommit: action.args.howToCommit,
          ...(action.args.nodeId !== undefined
            ? { nodeId: action.args.nodeId }
            : {}),
        });
        this.record(subGoal.id, 'stage_action', snapshot.packageName, {
          success: true,
          message: action.args.description,
        });
        void signal;
        return { kind: 'done', summary: action.args.description };
      }

      default:
        return null;
    }
  }

  // --- Talking to the model ------------------------------------------------------

  private async decide(
    task: string,
    subGoal: SubGoal,
    snapshot: ScreenSnapshot,
    lastError: string | undefined,
    screenshot: string | undefined,
    signal?: AbortSignal,
  ): Promise<ReturnType<typeof parseToolCall>> {
    const response = await this.deps.llm.complete({
      messages: buildStepMessages({
        task,
        language: this.language,
        subGoal,
        progress: this.progress,
        scratchpad: this.scratchpad,
        history: this.history,
        snapshot,
        ...(lastError ? { lastError } : {}),
        ...(screenshot ? { screenshot } : {}),
      }),
      tools: TOOL_DEFINITIONS,
      ...(signal ? { signal } : {}),
    });
    return parseToolCall(response.toolCall);
  }

  // --- Doing things --------------------------------------------------------------

  private async perform(
    action: AgentAction,
    snapshot: ScreenSnapshot,
  ): Promise<ActionResult> {
    const { bridge } = this.deps;
    switch (action.kind) {
      case 'open_app':
        this.status(`Opening ${action.args.app}…`);
        return bridge.openApp(action.args.app);
      case 'click':
        return bridge.click(snapshot.snapshotId, action.args.nodeId);
      case 'long_click':
        return bridge.longClick(snapshot.snapshotId, action.args.nodeId);
      case 'type_text':
        return bridge.typeText(
          snapshot.snapshotId,
          action.args.nodeId,
          action.args.text,
          action.args.submit,
        );
      case 'scroll':
        return bridge.scroll(action.args.direction);
      case 'swipe':
        return bridge.swipe(
          action.args.x1,
          action.args.y1,
          action.args.x2,
          action.args.y2,
          action.args.durationMs,
        );
      case 'back':
        return bridge.back();
      case 'home':
        return bridge.home();
      case 'wait':
        return bridge.wait(action.args.ms);
      default:
        return { success: false, message: `Cannot perform ${action.kind}.` };
    }
  }

  /** Reads the screen once it has settled. */
  private async readScreen(): Promise<ScreenSnapshot> {
    await this.deps.bridge
      .waitForUiChange(SETTLE_TIMEOUT_MS)
      .catch(() => undefined);
    return this.deps.bridge.getSnapshot({
      maxNodes: this.deps.settings.maxNodesPerSnapshot,
    });
  }

  // --- The confirmation ----------------------------------------------------------

  /**
   * Ends the run, committing anything staged after one confirmation.
   *
   * This is the single most important moment in the product: everything irreversible the
   * run prepared is described in one place, in the user's language, and nothing happens
   * until they tap Confirm.
   */
  private async settleRun(
    summary: string,
    startedAt: number,
    signal?: AbortSignal,
  ): Promise<RunResult> {
    if (this.staged.length === 0) {
      return this.result('finished', summary, startedAt);
    }

    const confirmSummary = this.staged.map(item => item.description).join('\n');

    this.status('Waiting for your confirmation…');
    const confirmed =
      (await this.deps.callbacks?.onConfirm?.(this.staged, confirmSummary)) ??
      false;

    if (!confirmed) {
      return this.result(
        'cancelled',
        'Cancelled — nothing was sent or booked.',
        startedAt,
      );
    }

    this.status('Confirming…');
    const failures: string[] = [];
    for (const item of this.staged) {
      this.throwIfAborted(signal);
      const result = await this.commit(item);
      this.record(
        item.subGoalId,
        `commit: ${item.description}`,
        item.packageName,
        result,
      );
      if (!result.success) {
        failures.push(`${item.description} (${result.message})`);
      }
    }

    if (failures.length > 0) {
      return this.result(
        'failed',
        `Some steps did not go through: ${failures.join('; ')}`,
        startedAt,
      );
    }
    return this.result('finished', summary, startedAt);
  }

  /**
   * Performs one staged action's final tap.
   *
   * The screen has almost certainly changed since it was staged, so the stored node id is
   * only a hint: the commit re-reads the screen and looks for the same control by label.
   */
  private async commit(item: StagedAction): Promise<ActionResult> {
    const snapshot = await this.readScreen();

    if (item.nodeId !== undefined && snapshot.snapshotId === item.snapshotId) {
      return this.deps.bridge.click(snapshot.snapshotId, item.nodeId);
    }

    const target = snapshot.nodes.find(
      node =>
        node.clickable &&
        matchesCommit(node.text ?? node.desc ?? '', item.howToCommit),
    );
    if (!target) {
      return {
        success: false,
        message: `I could not find the "${item.howToCommit}" control any more.`,
        errorType: 'NODE_NOT_FOUND',
      };
    }
    return this.deps.bridge.click(snapshot.snapshotId, target.id);
  }

  private stage(
    subGoalId: number,
    snapshot: ScreenSnapshot,
    details: { description: string; howToCommit: string; nodeId?: number },
  ): void {
    this.staged.push({
      subGoalId,
      snapshotId: snapshot.snapshotId,
      packageName: snapshot.packageName,
      ...details,
    });
  }

  // --- Bookkeeping ----------------------------------------------------------------

  private nextSubGoal(): SubGoal | null {
    const entry = this.progress.find(item => item.state === 'pending');
    return entry?.subGoal ?? null;
  }

  private setState(id: number, state: SubGoalState, summary?: string): void {
    this.progress = this.progress.map(entry =>
      entry.subGoal.id === id
        ? { ...entry, state, ...(summary !== undefined ? { summary } : {}) }
        : entry,
    );
    this.deps.callbacks?.onPlan?.(this.progress, '');
  }

  /** Keeps finished work and splices in the revised remainder. */
  private adoptRevisedPlan(subGoals: readonly SubGoal[]): void {
    const completed = this.progress.filter(entry => entry.state === 'done');
    const offset = completed.length;
    const revised: SubGoalProgress[] = subGoals.map((subGoal, index) => ({
      subGoal: { ...subGoal, id: offset + index + 1 },
      state: 'pending' as const,
    }));
    this.progress = [...completed, ...revised];
  }

  private record(
    subGoalId: number,
    action: string,
    packageName: string,
    result: ActionResult,
  ): void {
    const entry: HistoryEntry = {
      step: this.history.length + 1,
      subGoalId,
      action,
      result: result.message,
      success: result.success,
      packageName,
      at: Date.now(),
    };
    this.history.push(entry);
    this.deps.callbacks?.onStep?.(entry);
    logger.debug(
      `step ${entry.step}: ${action} -> ${result.success ? 'ok' : 'FAIL'}`,
    );
  }

  private status(status: string): void {
    this.deps.callbacks?.onStatus?.(status);
  }

  private throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw new AbortedError('Stopped.');
    }
  }

  private result(
    outcome: RunResult['outcome'],
    message: string,
    startedAt: number,
  ): RunResult {
    return {
      outcome,
      message,
      plan: this.progress,
      history: this.history,
      facts: this.scratchpad.toObject(),
      steps: this.steps,
      startedAt,
      endedAt: Date.now(),
    };
  }
}

/** How a single sub-goal ended. */
type SubGoalOutcome =
  | { kind: 'done'; summary: string }
  | { kind: 'finished'; summary: string }
  | { kind: 'failed'; reason: string }
  | { kind: 'asked'; question: string }
  | { kind: 'cancelled'; reason: string };

/** True when the same action has failed identically enough times to call it stuck. */
function isStuck(recentFailures: readonly string[]): boolean {
  if (recentFailures.length < LOOP_DETECTION_THRESHOLD) {
    return false;
  }
  const lastFew = recentFailures.slice(-LOOP_DETECTION_THRESHOLD);
  return lastFew.every(signature => signature === lastFew[0]);
}

/** Short description of an action, for history and logs. */
function describe(action: AgentAction): string {
  switch (action.kind) {
    case 'open_app':
      return `open_app("${action.args.app}")`;
    case 'click':
    case 'long_click':
      return `${action.kind}(${action.args.nodeId})`;
    case 'type_text':
      return `type_text(${action.args.nodeId}, "${truncate(action.args.text)}"${
        action.args.submit ? ', submit' : ''
      })`;
    case 'scroll':
      return `scroll(${action.args.direction})`;
    case 'swipe':
      return 'swipe';
    case 'wait':
      return `wait(${action.args.ms}ms)`;
    default:
      return action.kind;
  }
}

function truncate(text: string, max = 40): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Loose match between a control's label and the commit instruction the model gave. */
function matchesCommit(label: string, howToCommit: string): boolean {
  const normalisedLabel = label.toLowerCase().trim();
  if (normalisedLabel.length === 0) {
    return false;
  }
  const instruction = howToCommit.toLowerCase();
  return (
    instruction.includes(normalisedLabel) ||
    normalisedLabel.includes(instruction)
  );
}
