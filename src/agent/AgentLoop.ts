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
import { missingEvidence } from './doneCriteria';
import type { Messages } from './messages';
import { languageCode, llmErrorMessage, messagesFor } from './messages';
import { englishAppName, showsName } from './language';
import { Planner } from './Planner';
import { ProgressGuard, screenKey } from './ProgressGuard';
import { buildStepMessages } from './PromptBuilder';
import { isCommitLabel, SafetyPolicy } from './SafetyPolicy';
import type { NodeIdentity } from './screen';
import {
  draftsOf,
  findByIdentity,
  findInterruption,
  findResult,
  identityOf,
  isLoading,
  labelOf,
  labelsOf,
} from './screen';
import { Scratchpad } from './Scratchpad';
import { Stopwatch } from './timings';
import { textToType } from './typing';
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
  /** Gets the user's answer. Null or absent ends the run with the question instead. */
  onAnswer?(question: string): Promise<string | null>;
  /** Confirm-every-step mode: approves one action. Absent means refused. */
  onConfirmStep?(description: string): Promise<boolean>;
  /** A short sentence worth saying aloud while working. */
  onSay?(text: string): void;
  /**
   * Chooses the reply language once the plan reveals what the user spoke. Lets the caller
   * substitute one the phone can actually pronounce.
   */
  resolveLanguage?(language: string): Promise<string>;
}

/** Everything the loop needs. All injected, so none of it has to be real in a test. */
export interface AgentLoopDeps {
  readonly bridge: NativeBridge;
  readonly llm: LlmClient;
  readonly settings: AgentSettings;
  readonly callbacks?: AgentCallbacks;
  /** Language for anything said before the plan is known. */
  readonly initialLanguage?: string;
  /** The locale the recogniser believes it heard. Only a hint to the planner. */
  readonly languageHint?: string;
}

/** Identical failed actions before the loop decides it is stuck. */
const LOOP_DETECTION_THRESHOLD = 3;

/** Failures of any kind in a row before the sub-goal is abandoned. */
const MAX_CONSECUTIVE_FAILURES = 5;

/** Unusable replies in a row: one is a slip, two is a broken deployment. */
const MAX_BAD_REPLIES = 2;

/** Success claims the screen does not support before giving up. */
const MAX_UNPROVEN_CLAIMS = 3;

const MAX_QUESTIONS = 3;
const MAX_DISMISSALS = 4;
const LOADING_POLLS = 6;
const LAUNCH_POLLS = 12;
const UNCHANGED_POLLS = 2;
const ARRIVAL_POLLS = 6;

/** Longest wait for the next change while something is arriving. */
const POLL_MS = 400;

/** How long an action has to make something happen, and how long it may take to finish. */
const CHANGE_MS = 600;
const QUIET_MS = 120;
const SETTLE_MS = 600;

/** Tasks done in an app, where opening it first is always the right start. */
const OPENS_APP: ReadonlySet<SubGoal['kind']> = new Set([
  'play_media',
  'web_answer',
  'message',
  'call',
  'alarm',
  'ride',
  'other',
]);

/** Scrolls spent looking for a staged control that has moved out of view. */
const COMMIT_SCROLLS = 3;

/** How much of the staged screen must still be there for a commit to go ahead. */
const MIN_SCREEN_OVERLAP = 0.5;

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
  private language: string;
  private steps = 0;
  private questions = 0;
  private task = '';
  private intent = '';
  private readonly watch = new Stopwatch();

  /** When the last action was performed; the screen is settled relative to this. */
  private lastActAt = 0;

  constructor(private readonly deps: AgentLoopDeps) {
    this.language = deps.initialLanguage ?? 'en';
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
        return this.result('cancelled', this.say.stopped, startedAt);
      }
      if (error instanceof LlmError) {
        logger.info(`Model unavailable (${error.kind}): ${error.message}`);
        return this.result(
          'failed',
          llmErrorMessage(error.kind, this.say),
          startedAt,
        );
      }
      logger.error('Agent run failed', error);
      return this.result('failed', this.say.errors.other, startedAt);
    }
  }

  private async execute(
    task: string,
    signal?: AbortSignal,
  ): Promise<RunResult> {
    const startedAt = Date.now();

    this.status(this.say.thinking);
    this.watch.add('modelCalls', 1);
    const plan = await this.watch.time('plan', () =>
      this.planner.plan(task, signal, this.deps.languageHint),
    );
    this.intent = plan.intentEnglish;
    this.task = task;
    const spoken = languageCode(
      plan.replyLanguage || plan.detectedLanguage || this.language,
    );
    this.language =
      (await this.deps.callbacks?.resolveLanguage?.(spoken)) ?? spoken;
    this.progress = plan.subGoals.map(subGoal => ({
      subGoal,
      state: 'pending',
    }));
    this.deps.callbacks?.onPlan?.(this.progress, plan.intentEnglish || task);

    let replans = 0;
    const maxReplans = 1;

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
        // A model that says finish while work is outstanding has forgotten the plan.
        if (this.nextSubGoal()) {
          continue;
        }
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
      if (replans >= maxReplans || outcome.noReplan) {
        return this.result(
          'failed',
          this.failureMessage(next, outcome),
          startedAt,
        );
      }
      replans++;
      this.status(this.say.replanning);
      try {
        const revised = await this.planner.replan(
          task,
          this.progress,
          outcome.reason,
          this.scratchpad,
          signal,
        );
        this.adoptRevisedPlan(revised.subGoals);
        this.deps.callbacks?.onPlan?.(
          this.progress,
          revised.intentEnglish || task,
        );
      } catch (error) {
        logger.warn('Replan failed', error);
        return this.result(
          'failed',
          this.failureMessage(next, outcome),
          startedAt,
        );
      }
    }

    // Every sub-goal is accounted for without an explicit finish().
    const anyFailed = this.progress.some(entry => entry.state === 'failed');
    const last = this.progress.filter(entry => entry.summary).at(-1)?.summary;
    const summary = anyFailed
      ? this.say.partlyDone
      : this.staged.length > 0
      ? this.say.done
      : last ?? this.say.done;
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
    let badReplies = 0;
    let unproven = 0;
    let dismissals = 0;
    let failuresInARow = 0;
    let controlVerified = false;
    const recentFailures: string[] = [];
    const guard = new ProgressGuard();
    let previous: { action: AgentAction; snapshot: ScreenSnapshot } | null =
      null;
    let openedResult = false;
    /** Polls left to wait for results or a player before asking the model. */
    let patience = 0;
    const readOnly = subGoal.kind === 'describe_screen';

    if (!readOnly) {
      await this.leaveBlockedApp();
      await this.openTargetApp(subGoal, guard, signal);
    }

    while (stepsHere < this.deps.settings.maxStepsPerGoal) {
      this.throwIfAborted(signal);
      if (this.steps >= this.deps.settings.maxStepsTotal) {
        return {
          kind: 'failed',
          reason: `I used all ${this.deps.settings.maxStepsTotal} steps I am allowed for one task.`,
        };
      }

      const last = previous;
      const snapshot = await this.watch.time('observe', async () => {
        let seen = await this.readScreen(signal);
        // Nothing yet is not the same as nothing: give a slow app a moment more.
        for (
          let i = 0;
          i < UNCHANGED_POLLS && last && sameScreen(last.snapshot, seen);
          i++
        ) {
          this.throwIfAborted(signal);
          await this.nextChange();
          seen = await this.snapshot();
        }
        return seen;
      });
      if (previous) {
        guard.observed(previous.action, previous.snapshot, snapshot);
        previous = null;
      }
      if (this.safety.isPackageBlocked(snapshot.packageName)) {
        return {
          kind: 'failed',
          reason: `${snapshot.packageName} is on the blocked list, so I stopped here.`,
          spoken: this.say.blockedApp,
        };
      }

      if (
        !readOnly &&
        this.deps.settings.runMode === 'normal' &&
        dismissals < MAX_DISMISSALS &&
        (await this.dismissInterruption(subGoal, snapshot))
      ) {
        dismissals++;
        continue;
      }

      // Finding and playing the result needs no model: the screen says what to do next.
      if (subGoal.kind === 'play_media' && !this.safety.isDryRun) {
        if (
          openedResult &&
          missingEvidence(subGoal, {
            snapshot,
            summary: '',
            controlVerified: false,
            staged: false,
          }) === null
        ) {
          const summary = this.say.playing(
            subGoal.expect?.[0] ?? subGoal.searchQueryEnglish ?? '',
          );
          this.record(subGoal.id, 'playback started', snapshot.packageName, {
            success: true,
            message: summary,
          });
          return { kind: 'done', summary };
        }
        const pick =
          openedResult || !guard.lastQuery
            ? undefined
            : findResult(
                snapshot,
                [...(subGoal.expect ?? []), guard.lastQuery],
                guard.lastQuery,
              );
        const tap: AgentAction | null = pick
          ? { kind: 'click', args: { nodeId: pick.id } }
          : null;
        if (
          tap &&
          this.deps.settings.runMode === 'normal' &&
          this.safety.evaluate(tap, snapshot, subGoal).kind === 'allow'
        ) {
          openedResult = true;
          const result = await this.perform(tap, snapshot, signal);
          this.record(
            subGoal.id,
            `open result "${truncate(pick ? labelOf(pick) : '')}"`,
            snapshot.packageName,
            result,
          );
          if (result.success) {
            guard.did(tap, snapshot);
            guard.note('A search result was opened.');
            previous = { action: tap, snapshot };
            patience = ARRIVAL_POLLS;
            stepsHere++;
            this.steps++;
            continue;
          }
        }
      }

      // What was asked for is still arriving; the model could only say "wait".
      if (subGoal.kind === 'play_media' && patience > 0) {
        patience--;
        await this.watch.time('observe', () => this.nextChange());
        continue;
      }

      let decision: ReturnType<typeof parseToolCall>;
      try {
        decision = await this.decide(
          task,
          subGoal,
          snapshot,
          lastError,
          screenshot,
          guard.done,
          signal,
        );
      } catch (error) {
        if (
          !(error instanceof LlmError) ||
          (error.kind !== 'malformedResponse' &&
            error.kind !== 'toolsUnsupported')
        ) {
          throw error;
        }
        if (badReplies + 1 >= MAX_BAD_REPLIES) {
          throw error;
        }
        decision = { ok: false, error: error.message };
      }
      screenshot = undefined;

      // Bad replies spend the budget too: every one is a request someone pays for.
      stepsHere++;
      this.steps++;
      if (!decision.ok) {
        badReplies++;
        if (badReplies >= MAX_BAD_REPLIES) {
          return { kind: 'failed', reason: decision.error };
        }
        lastError = decision.error;
        continue;
      }
      badReplies = 0;
      lastError = undefined;

      this.throwIfAborted(signal);
      const action = this.inTheRightLanguage(
        decision.action,
        subGoal,
        snapshot,
      );

      if (action.kind === 'goal_done' || action.kind === 'finish') {
        const missing = this.safety.isDryRun
          ? null
          : missingEvidence(subGoal, {
              snapshot,
              summary: action.args.summary,
              controlVerified,
              staged: this.staged.some(item => item.subGoalId === subGoal.id),
            });
        if (missing) {
          unproven++;
          this.record(subGoal.id, action.kind, snapshot.packageName, {
            success: false,
            message: `Not done yet: ${missing}`,
          });
          if (unproven >= MAX_UNPROVEN_CLAIMS) {
            return { kind: 'failed', reason: missing };
          }
          continue;
        }
      }

      const terminal = this.handleTerminalAction(action, subGoal, snapshot);
      if (terminal?.kind === 'asked' && this.questions < MAX_QUESTIONS) {
        this.questions++;
        const answer = await this.deps.callbacks?.onAnswer?.(terminal.question);
        this.throwIfAborted(signal);
        if (answer) {
          this.scratchpad.remember(
            `user's answer to "${truncate(terminal.question)}"`,
            answer,
          );
          continue;
        }
      }
      if (terminal) {
        return terminal;
      }
      if (action.kind === 'remember' || action.kind === 'stage_action') {
        continue;
      }

      if (action.kind === 'request_screenshot') {
        screenshot = await this.captureScreenshot(subGoal, snapshot);
        continue;
      }

      const repeated = guard.refuse(action, snapshot);
      if (repeated) {
        this.record(
          subGoal.id,
          describe(action, snapshot),
          snapshot.packageName,
          { success: false, message: repeated },
        );
        const moved = await this.escalate(guard, subGoal, snapshot, signal);
        if (!moved) {
          return {
            kind: 'failed',
            reason: repeated,
            spoken: this.say.stuck,
            noReplan: true,
          };
        }
        continue;
      }

      const verdict = this.safety.evaluate(action, snapshot, subGoal);
      if (verdict.kind === 'block') {
        this.record(
          subGoal.id,
          describe(action, snapshot),
          snapshot.packageName,
          {
            success: false,
            message: verdict.reason,
            errorType: 'BLOCKED',
          },
        );
        recentFailures.push(`${action.kind}:BLOCKED`);
        failuresInARow++;
        if (failuresInARow >= MAX_CONSECUTIVE_FAILURES) {
          return { kind: 'failed', reason: verdict.reason };
        }
        continue;
      }
      if (verdict.kind === 'stage') {
        // The model tried to commit something. Capture it instead and tell it so.
        const node =
          action.kind === 'click' || action.kind === 'long_click'
            ? snapshot.nodes.find(n => n.id === action.args.nodeId)
            : undefined;
        const label = node ? labelOf(node) || node.hint || '' : '';
        this.stage(subGoal.id, snapshot, {
          // Read aloud, so in the user's own words: goals are English. The field contents
          // are what is really about to be committed.
          description: [this.task, ...draftsOf(snapshot), label]
            .filter(Boolean)
            .join(': '),
          howToCommit: label || verdict.reason,
          ...(node ? { nodeId: node.id } : {}),
        });
        this.record(
          subGoal.id,
          describe(action, snapshot),
          snapshot.packageName,
          {
            success: false,
            message: `Held back: ${verdict.reason} It is staged for the user to confirm.`,
          },
        );
        return { kind: 'done', summary: 'Prepared, waiting for confirmation.' };
      }

      if (this.safety.isDryRun) {
        this.record(
          subGoal.id,
          describe(action, snapshot),
          snapshot.packageName,
          {
            success: true,
            message: 'Dry run: not performed.',
          },
        );
        continue;
      }

      let current = snapshot;
      if (this.safety.confirmsEveryStep) {
        const approved =
          (await this.deps.callbacks?.onConfirmStep?.(
            describeForUser(action, snapshot),
          )) ?? false;
        this.throwIfAborted(signal);
        if (!approved) {
          return { kind: 'cancelled', reason: this.say.stopped };
        }
        current = await this.readScreen(signal);
      }

      const result = await this.performWithRetry(
        action,
        snapshot,
        current,
        subGoal,
        signal,
      );
      this.record(
        subGoal.id,
        describe(action, snapshot),
        snapshot.packageName,
        result,
      );

      if (!result.success) {
        failuresInARow++;
        const signature = `${describe(action, snapshot)}:${
          result.errorType ?? result.message
        }`;
        recentFailures.push(signature);
        if (isStuck(recentFailures)) {
          return {
            kind: 'failed',
            reason: `I tried "${describe(
              action,
              snapshot,
            )}" ${LOOP_DETECTION_THRESHOLD} times and it kept failing: ${
              result.message
            }`,
          };
        }
        if (failuresInARow >= MAX_CONSECUTIVE_FAILURES) {
          return {
            kind: 'failed',
            reason: `${MAX_CONSECUTIVE_FAILURES} steps in a row failed. The last: ${result.message}`,
          };
        }
        continue;
      }

      failuresInARow = 0;
      recentFailures.length = 0;
      if (action.kind === 'system_control') {
        controlVerified = result.verified === true;
      }
      guard.did(action, snapshot);
      if (action.kind === 'type_text' && action.args.submit) {
        patience = ARRIVAL_POLLS;
      }
      if (action.kind === 'click' && guard.lastQuery) {
        // Opened by the model rather than by us; either way something was opened.
        openedResult = true;
      }
      previous = { action, snapshot };
    }

    return {
      kind: 'failed',
      reason: `I could not finish "${subGoal.goal}" within ${this.deps.settings.maxStepsPerGoal} steps.`,
    };
  }

  /**
   * Steps out of a blocked app before starting, without reading it to the model.
   *
   * A run typed on Home begins with Awaaz itself in front, which it never operates.
   */
  private async leaveBlockedApp(): Promise<void> {
    if (this.safety.isDryRun) {
      return;
    }
    const snapshot = await this.deps.bridge.getSnapshot({ maxNodes: 1 });
    if (this.safety.isPackageBlocked(snapshot.packageName)) {
      await this.deps.bridge.home();
    }
  }

  /** Waves off an ad, rating prompt or permission dialog. True when it acted. */
  private async dismissInterruption(
    subGoal: SubGoal,
    snapshot: ScreenSnapshot,
  ): Promise<boolean> {
    const interruption = findInterruption(snapshot);
    if (!interruption) {
      return false;
    }
    let result: ActionResult;
    if (interruption.kind === 'back') {
      result = await this.deps.bridge.back();
    } else {
      const action: AgentAction = {
        kind: 'click',
        args: { nodeId: interruption.nodeId },
      };
      if (this.safety.evaluate(action, snapshot, subGoal).kind !== 'allow') {
        return false;
      }
      result = await this.deps.bridge.click(
        snapshot.snapshotId,
        interruption.nodeId,
      );
    }
    this.record(
      subGoal.id,
      `dismiss ${interruption.what}`,
      snapshot.packageName,
      result,
    );
    return result.success;
  }

  private async captureScreenshot(
    subGoal: SubGoal,
    snapshot: ScreenSnapshot,
  ): Promise<string | undefined> {
    let refusal: string | null = null;
    let image: string | null = null;
    if (!this.deps.settings.visionFallback) {
      // Vision fallback is a setting because it costs real tokens.
      refusal = 'Screenshots are turned off. Work from the node list.';
    } else if (snapshot.nodes.some(node => node.password)) {
      refusal = 'This screen has a password field, so no picture is taken.';
    } else {
      image = await this.deps.bridge.takeScreenshot().catch(() => null);
      refusal = image ? null : 'No screenshot could be taken.';
    }
    this.record(subGoal.id, 'request_screenshot', snapshot.packageName, {
      success: refusal === null,
      message: refusal ?? 'Screenshot attached to the next step.',
    });
    return image ?? undefined;
  }

  /**
   * Performs an action, retrying once if the screen moved underneath it.
   *
   * The retry re-finds the same control on a fresh reading and puts it through the safety
   * policy again, because what surrounds it may have changed.
   */
  private async performWithRetry(
    action: AgentAction,
    planned: ScreenSnapshot,
    current: ScreenSnapshot,
    subGoal: SubGoal,
    signal?: AbortSignal,
  ): Promise<ActionResult> {
    let result: ActionResult =
      planned === current
        ? await this.perform(action, current, signal)
        : { success: false, message: '', errorType: 'STALE_SNAPSHOT' };
    if (
      result.success ||
      !['STALE_SNAPSHOT', 'NODE_DETACHED'].includes(result.errorType ?? '')
    ) {
      return result;
    }
    const fresh = planned === current ? await this.readScreen(signal) : current;
    const moved = relocate(action, planned, fresh);
    if (
      !moved ||
      fresh.packageName !== planned.packageName ||
      this.safety.evaluate(moved, fresh, subGoal).kind !== 'allow'
    ) {
      return {
        success: false,
        message: 'The screen changed before that could be done.',
        errorType: 'STALE_SNAPSHOT',
      };
    }
    result = await this.perform(moved, fresh, signal);
    return result;
  }

  /** Handles the actions that end a sub-goal or the run. */
  private handleTerminalAction(
    action: AgentAction,
    subGoal: SubGoal,
    snapshot: ScreenSnapshot,
  ): SubGoalOutcome | null {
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
        return {
          kind: 'failed',
          reason: action.args.reason,
          spoken: action.args.reason,
        };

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
        const { nodeId } = action.args;
        if (
          nodeId !== undefined &&
          !snapshot.nodes.some(n => n.id === nodeId)
        ) {
          this.record(subGoal.id, 'stage_action', snapshot.packageName, {
            success: false,
            message: `Node ${nodeId} is not on this screen.`,
          });
          return null;
        }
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
    done: readonly string[],
    signal?: AbortSignal,
  ): Promise<ReturnType<typeof parseToolCall>> {
    const request = {
      messages: buildStepMessages({
        intent: this.intent,
        done,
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
    };
    this.watch.add('modelCalls', 1);
    const response = await this.watch.time('model', () =>
      this.deps.llm.complete(request),
    );
    return parseToolCall(response.toolCall);
  }

  // --- Doing things --------------------------------------------------------------

  /** English for searches and app names, the user's own words for messages. */
  private inTheRightLanguage(
    action: AgentAction,
    subGoal: SubGoal,
    snapshot: ScreenSnapshot,
  ): AgentAction {
    if (action.kind === 'open_app') {
      return {
        kind: 'open_app',
        args: { app: englishAppName(action.args.app) },
      };
    }
    if (action.kind !== 'type_text') {
      return action;
    }
    const { nodeId, text, submit } = action.args;
    return {
      kind: 'type_text',
      args: {
        nodeId,
        submit,
        text: textToType(text, nodeId, submit, subGoal, snapshot),
      },
    };
  }

  /** Opens the planned app without asking the model, which would only say the same. */
  private async openTargetApp(
    subGoal: SubGoal,
    guard: ProgressGuard,
    signal?: AbortSignal,
  ): Promise<void> {
    if (
      !subGoal.targetApp ||
      !OPENS_APP.has(subGoal.kind ?? 'other') ||
      this.deps.settings.runMode !== 'normal'
    ) {
      return;
    }
    this.lastActAt = Date.now();
    const result = await this.watch.time('act', () =>
      this.openApp(subGoal.targetApp, signal),
    );
    this.record(subGoal.id, `open_app("${subGoal.targetApp}")`, '', result);
    if (result.success) {
      guard.note(`${subGoal.targetApp} opened.`);
    }
  }

  /**
   * Breaks a loop the model cannot see. False when there is nothing left to try.
   *
   * Going back or restarting could lose something prepared for confirmation, so a sensitive
   * sub-goal is only ever told and scrolled.
   */
  private async escalate(
    guard: ProgressGuard,
    subGoal: SubGoal,
    snapshot: ScreenSnapshot,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const step = guard.escalate();
    if (step === 'give_up') {
      return false;
    }
    const careful = subGoal.sensitive || subGoal.kind === 'describe_screen';
    if (
      step === 'tell' ||
      this.deps.settings.runMode !== 'normal' ||
      (careful && step !== 'scroll') ||
      subGoal.kind === 'describe_screen'
    ) {
      return true;
    }
    this.lastActAt = Date.now();
    const result =
      step === 'scroll'
        ? await this.deps.bridge.scroll('forward')
        : step === 'back'
        ? await this.deps.bridge.back()
        : await this.openApp(subGoal.targetApp || snapshot.packageName, signal);
    if (step === 'relaunch') {
      guard.restarted();
    }
    this.record(subGoal.id, `unstick: ${step}`, snapshot.packageName, result);
    return true;
  }

  private async perform(
    action: AgentAction,
    snapshot: ScreenSnapshot,
    signal?: AbortSignal,
  ): Promise<ActionResult> {
    this.lastActAt = Date.now();
    return this.watch.time('act', () =>
      this.dispatch(action, snapshot, signal),
    );
  }

  private async dispatch(
    action: AgentAction,
    snapshot: ScreenSnapshot,
    signal?: AbortSignal,
  ): Promise<ActionResult> {
    const { bridge } = this.deps;
    switch (action.kind) {
      case 'open_app':
        return this.openApp(action.args.app, signal);
      case 'system_control':
        return bridge.systemControl(action.args.control);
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

  /** Opens an app and waits until it is really in front. */
  private async openApp(
    app: string,
    signal?: AbortSignal,
  ): Promise<ActionResult> {
    const result = await this.deps.bridge.openApp(app);
    if (!result.success) {
      return result;
    }
    const announcement = this.say.opening(result.label ?? app);
    this.status(announcement);
    this.deps.callbacks?.onSay?.(announcement);
    if (!result.packageName) {
      return result;
    }
    for (let i = 0; i < LAUNCH_POLLS; i++) {
      this.throwIfAborted(signal);
      const { packageName } = await this.deps.bridge.getSnapshot({
        maxNodes: 1,
      });
      // A permission prompt over the app still means the app launched.
      if (
        packageName === result.packageName ||
        /permissioncontroller/.test(packageName)
      ) {
        return result;
      }
      await this.nextChange();
    }
    return {
      success: false,
      message: `${result.label ?? app} did not come to the front.`,
      errorType: 'TIMEOUT',
    };
  }

  /** Reads the screen once it has settled and finished loading. */
  private async readScreen(signal?: AbortSignal): Promise<ScreenSnapshot> {
    // Relative to the last action, so a screen that has already settled costs nothing.
    await this.deps.bridge
      .awaitSettled(
        this.lastActAt,
        this.lastActAt ? CHANGE_MS : 0,
        QUIET_MS,
        SETTLE_MS,
      )
      .catch(() => undefined);
    let snapshot = await this.snapshot();
    for (let i = 0; i < LOADING_POLLS && isLoading(snapshot); i++) {
      this.throwIfAborted(signal);
      await this.nextChange();
      snapshot = await this.snapshot();
    }
    return snapshot;
  }

  /** Waits for something to happen, but not for long. */
  private async nextChange(): Promise<void> {
    await this.deps.bridge
      .awaitSettled(Date.now(), POLL_MS, 0, 0)
      .catch(() => undefined);
  }

  private snapshot(): Promise<ScreenSnapshot> {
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

    this.status(this.say.confirmTitle);
    const confirmed =
      (await this.deps.callbacks?.onConfirm?.(this.staged, confirmSummary)) ??
      false;

    this.throwIfAborted(signal);
    if (!confirmed) {
      return this.result('cancelled', this.say.nothingSent, startedAt);
    }

    this.status(this.say.committing);
    const failures: string[] = [];
    for (const item of this.staged) {
      this.throwIfAborted(signal);
      const result = await this.commit(item, signal);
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
      return this.result('failed', this.say.commitFailed, startedAt);
    }
    return this.result('finished', summary, startedAt);
  }

  /**
   * Performs one staged action's final tap.
   *
   * The user approved a particular thing on a particular screen, so every part of that has
   * to still be true: the app, the surroundings, the typed text, any price named in the
   * description, and the control itself. Anything else commits nothing.
   */
  private async commit(
    item: StagedAction,
    signal?: AbortSignal,
  ): Promise<ActionResult> {
    let snapshot = await this.readScreen(signal);
    if (snapshot.packageName !== item.packageName) {
      const opened = await this.openApp(item.packageName, signal);
      if (!opened.success) {
        return opened;
      }
      snapshot = await this.readScreen(signal);
    }

    const refuse = (message: string): ActionResult => ({
      success: false,
      message,
      errorType: 'BLOCKED',
    });
    if (
      snapshot.packageName !== item.packageName ||
      this.safety.isPackageBlocked(snapshot.packageName)
    ) {
      return refuse('The app that was prepared is not in front.');
    }

    let target = findTarget(item, snapshot);
    for (let i = 0; i < COMMIT_SCROLLS && !target; i++) {
      this.throwIfAborted(signal);
      if (!snapshot.scrollableHint) {
        break;
      }
      this.lastActAt = Date.now();
      await this.deps.bridge.scroll('forward');
      snapshot = await this.readScreen(signal);
      if (snapshot.packageName !== item.packageName) {
        return refuse('The app that was prepared is not in front.');
      }
      target = findTarget(item, snapshot);
    }
    if (!target) {
      return {
        success: false,
        message: `I could not find the "${item.howToCommit}" control any more.`,
        errorType: 'NODE_NOT_FOUND',
      };
    }

    const changed = whatChanged(item, snapshot);
    if (changed) {
      return refuse(changed);
    }

    this.throwIfAborted(signal);
    this.lastActAt = Date.now();
    const result = await this.deps.bridge.click(snapshot.snapshotId, target.id);
    if (!['STALE_SNAPSHOT', 'NODE_DETACHED'].includes(result.errorType ?? '')) {
      return result;
    }
    // Neither error taps anything, so one retry cannot commit twice.
    snapshot = await this.readScreen(signal);
    target = findTarget(item, snapshot);
    if (
      !target ||
      snapshot.packageName !== item.packageName ||
      whatChanged(item, snapshot)
    ) {
      return refuse('The screen changed before it could be confirmed.');
    }
    this.throwIfAborted(signal);
    return this.deps.bridge.click(snapshot.snapshotId, target.id);
  }

  private stage(
    subGoalId: number,
    snapshot: ScreenSnapshot,
    details: { description: string; howToCommit: string; nodeId?: number },
  ): void {
    const node = snapshot.nodes.find(n => n.id === details.nodeId);
    const subGoal = this.progress.find(
      entry => entry.subGoal.id === subGoalId,
    )?.subGoal;
    this.staged.push({
      labels: labelsOf(snapshot),
      drafts: draftsOf(snapshot),
      ...(node ? { target: identityOf(node, snapshot) } : {}),
      subGoalId,
      snapshotId: snapshot.snapshotId,
      packageName: snapshot.packageName,
      ...details,
      description: this.describeCommit(subGoal, snapshot, details.description),
    });
  }

  /**
   * What the user is asked to confirm.
   *
   * For a message or a call, built here from what is on the screen rather than trusted to the
   * model: the saved name that is really open, and the words that will really be sent.
   */
  private describeCommit(
    subGoal: SubGoal | undefined,
    snapshot: ScreenSnapshot,
    description: string,
  ): string {
    const name = subGoal?.contactName;
    if (!subGoal || !name) {
      return description;
    }
    const shown = snapshot.nodes
      .filter(node => !node.editable)
      .map(labelOf)
      .find(label => label.length <= 60 && showsName(label, name));
    // The name they said is not on this screen, so it must not be claimed. What the model
    // says it prepared is at least about this screen.
    if (!shown) {
      return description;
    }
    if (subGoal.kind === 'call') {
      return this.say.callTo(shown);
    }
    const draft = draftsOf(snapshot).at(-1);
    if (subGoal.kind !== 'message' || !draft) {
      return description;
    }
    // Snapshots shorten long text; the rest of a dictated message is known.
    const body =
      draft.endsWith('…') &&
      subGoal.messageBody?.replace(/\s+/g, ' ').startsWith(draft.slice(0, -1))
        ? subGoal.messageBody
        : draft;
    return this.say.messageTo(shown, body);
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
    // Past every id used so far: staged actions refer to sub-goals by id.
    const offset = Math.max(0, ...this.progress.map(e => e.subGoal.id));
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

  private get say(): Messages {
    return messagesFor(this.language);
  }

  /**
   * What the user hears when a sub-goal fails.
   *
   * The technical reason stays in the history. English keeps it too, since it is already
   * in the listener's language.
   */
  private failureMessage(
    subGoal: SubGoal,
    outcome: { reason: string; spoken?: string },
  ): string {
    const general = this.say.scenario[subGoal.kind ?? 'other'];
    const detail =
      languageCode(this.language) === 'en'
        ? outcome.reason
        : outcome.spoken ?? '';
    const unsent = this.staged.length > 0 ? this.say.nothingSent : '';
    return [general, detail, unsent].filter(Boolean).join(' ');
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
      language: this.language,
      plan: this.progress,
      history: this.history,
      facts: this.scratchpad.toObject(),
      timings: this.watch.snapshot(),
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
  /** `spoken` is set when the reason is already in the user's language. */
  | { kind: 'failed'; reason: string; spoken?: string; noReplan?: boolean }
  | { kind: 'asked'; question: string }
  | { kind: 'cancelled'; reason: string };

function sameScreen(a: ScreenSnapshot, b: ScreenSnapshot): boolean {
  return screenKey(a) === screenKey(b);
}

/** True when the same action has failed identically enough times to call it stuck. */
function isStuck(recentFailures: readonly string[]): boolean {
  if (recentFailures.length < LOOP_DETECTION_THRESHOLD) {
    return false;
  }
  const lastFew = recentFailures.slice(-LOOP_DETECTION_THRESHOLD);
  return lastFew.every(signature => signature === lastFew[0]);
}

/** Short description of an action, for history and logs. */
function describe(action: AgentAction, snapshot: ScreenSnapshot): string {
  switch (action.kind) {
    case 'open_app':
      return `open_app("${action.args.app}")`;
    case 'click':
    case 'long_click':
      return `${action.kind}(${action.args.nodeId})`;
    case 'type_text':
      // Never keep what was aimed at a password field, even though it was refused.
      if (snapshot.nodes.find(n => n.id === action.args.nodeId)?.password) {
        return `type_text(${action.args.nodeId}, hidden)`;
      }
      return `type_text(${action.args.nodeId}, "${truncate(action.args.text)}"${
        action.args.submit ? ', submit' : ''
      })`;
    case 'scroll':
      return `scroll(${action.args.direction})`;
    case 'swipe':
      return 'swipe';
    case 'system_control':
      return `system_control(${action.args.control})`;
    case 'wait':
      return `wait(${action.args.ms}ms)`;
    default:
      return action.kind;
  }
}

function truncate(text: string, max = 40): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** An action in words a person can approve: labels, never node numbers. */
function describeForUser(
  action: AgentAction,
  snapshot: ScreenSnapshot,
): string {
  const label = (nodeId: number): string => {
    const node = snapshot.nodes.find(n => n.id === nodeId);
    return node ? labelOf(node) || node.hint || '' : '';
  };
  switch (action.kind) {
    case 'open_app':
      return action.args.app;
    case 'click':
    case 'long_click':
      return label(action.args.nodeId) || action.kind;
    case 'type_text':
      return action.args.text;
    default:
      return action.kind.replace('_', ' ');
  }
}

/** The same action on a fresh reading, or null when its control cannot be found. */
function relocate(
  action: AgentAction,
  from: ScreenSnapshot,
  to: ScreenSnapshot,
): AgentAction | null {
  if (
    action.kind !== 'click' &&
    action.kind !== 'long_click' &&
    action.kind !== 'type_text'
  ) {
    return action;
  }
  const old = from.nodes.find(n => n.id === action.args.nodeId);
  const now = old ? findByIdentity(identityOf(old, from), to) : undefined;
  if (!now) {
    return null;
  }
  return action.kind === 'type_text'
    ? { kind: 'type_text', args: { ...action.args, nodeId: now.id } }
    : { kind: action.kind, args: { nodeId: now.id } };
}

/** The staged control on this screen. Ambiguity counts as not found. */
function findTarget(
  item: StagedAction,
  snapshot: ScreenSnapshot,
): { readonly id: number } | undefined {
  if (item.target) {
    return findByIdentity(item.target as NodeIdentity, snapshot);
  }
  const wanted = ` ${item.howToCommit.toLowerCase()} `;
  const matches = snapshot.nodes.filter(node => {
    const label = labelOf(node).toLowerCase();
    return (
      node.clickable &&
      isCommitLabel(label) &&
      new RegExp(`[^\\p{L}]${escapeRegExp(label)}[^\\p{L}]`, 'u').test(wanted)
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Why this is no longer the screen the user approved, or null when it is. */
function whatChanged(
  item: StagedAction,
  snapshot: ScreenSnapshot,
): string | null {
  const labels = labelsOf(snapshot);
  const present = new Set(labels);
  const kept = item.labels.filter(label => present.has(label)).length;
  if (
    item.labels.length > 0 &&
    kept / item.labels.length < MIN_SCREEN_OVERLAP
  ) {
    return 'This is not the screen that was prepared.';
  }
  const drafts = draftsOf(snapshot);
  if (item.drafts.some(draft => !drafts.includes(draft))) {
    return 'The text that was prepared has changed.';
  }
  const prices = (texts: readonly string[]): Set<string> =>
    new Set(
      texts.flatMap(text =>
        (text.match(/(?:₹|rs\.?)\s*[\d,]+(?:\.\d+)?/gi) ?? []).map(price =>
          price.replace(/[^\d.]/g, '').replace(/^\./, ''),
        ),
      ),
    );
  const before = prices(item.labels);
  const now = prices(labels);
  for (const price of prices([item.description])) {
    if (before.has(price) && !now.has(price)) {
      return 'The price has changed.';
    }
  }
  return null;
}
