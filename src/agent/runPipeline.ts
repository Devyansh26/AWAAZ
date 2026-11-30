import { AZURE_API_KEY_SECRET, requiresApiKey } from '../data/AgentConfig';
import { appendRun, newRunId, type RunRecord } from '../data/runHistory';
import { loadSettings } from '../data/settingsStore';
import { AwaazNative } from '../native/AwaazNative';
import { onConfirmationResult, onStopRequested } from '../native/events';
import type { RunSource } from '../native/types';
import { AndroidSttEngine } from '../stt/SttEngine';
import { delay } from '../util/async';
import { logger } from '../util/logger';
import { AgentLoop } from './AgentLoop';
import { AzureLlmClient } from './AzureLlmClient';
import { LlmError } from './LlmClient';
import type { RunResult, StagedAction, SubGoalProgress } from './types';

/**
 * One complete run, from a spoken sentence to a spoken result.
 *
 * This is where the pieces meet: the overlay, the microphone, the agent, the confirmation
 * and the run history. It lives here rather than in a React component because it executes
 * inside the Headless JS task, while the user is looking at somebody else's app.
 *
 * The ordering at the start is not arbitrary. The overlay goes up **first** — an app with
 * a visible overlay window may start a foreground service from the background, which is
 * the only way the microphone service can start when the trigger came from another app.
 */

export interface PipelineOptions {
  /** How the run was triggered. Recorded in the history. */
  readonly source: RunSource;
  /** Skip listening and run this text instead. Used by the Home text box. */
  readonly task?: string;
}

/** Runs the whole pipeline. Never throws; always writes a history record. */
export async function runPipeline(
  options: PipelineOptions,
): Promise<RunRecord> {
  const settings = loadSettings();
  const stop = new AbortController();
  const startedAt = Date.now();

  const unsubscribeStop = onStopRequested(event => {
    logger.info(`Stop requested from ${event.source}`);
    stop.abort();
  });

  let task = options.task ?? '';
  let result: RunResult | null = null;

  try {
    // Overlay first — see the note above; this is what makes the service start legal.
    await AwaazNative.overlayShow().catch(error =>
      logger.warn('Overlay unavailable', error),
    );
    await AwaazNative.startPipelineService('Awaaz is working').catch(error =>
      logger.warn('Foreground service unavailable', error),
    );

    if (!task) {
      task = await listen(settings.sttLocale, stop.signal);
      if (!task) {
        return await finish(
          {
            outcome: 'cancelled',
            message: 'I did not catch that.',
            plan: [],
            history: [],
            facts: {},
            steps: 0,
            startedAt,
            endedAt: Date.now(),
          },
          task,
          options.source,
          settings.ttsEnabled,
          settings.sttLocale,
        );
      }
    }

    await setOverlay({ status: 'Thinking…', transcript: task });

    const llm = await buildClient(settings);
    const loop = new AgentLoop({
      bridge: AwaazNative,
      llm,
      settings,
      callbacks: {
        onPlan: plan => {
          void setOverlay({ plan: toOverlayPlan(plan) });
        },
        onStatus: status => {
          void setOverlay({ status });
        },
        onConfirm: (staged, summary) =>
          confirm(staged, summary, settings.ttsEnabled, settings.sttLocale),
      },
    });

    result = await loop.run(task, stop.signal);
  } catch (error) {
    const message =
      error instanceof LlmError
        ? error.message
        : `Something went wrong: ${
            error instanceof Error ? error.message : String(error)
          }`;
    logger.error('Pipeline failed', error);
    result = {
      outcome: 'failed',
      message,
      plan: [],
      history: [],
      facts: {},
      steps: 0,
      startedAt,
      endedAt: Date.now(),
    };
  } finally {
    unsubscribeStop();
  }

  return await finish(
    result,
    task,
    options.source,
    settings.ttsEnabled,
    settings.sttLocale,
  );
}

/** Listens once, showing the live transcript on the overlay. */
async function listen(locale: string, signal: AbortSignal): Promise<string> {
  await setOverlay({ status: 'Listening…', transcript: '' });
  const engine = new AndroidSttEngine();
  const heard = await engine.listen({
    locale,
    signal,
    onPartial: text => {
      void setOverlay({ transcript: text });
    },
  });
  if (heard.error) {
    await setOverlay({ status: heard.error.message });
  }
  return heard.text;
}

/**
 * Builds the model client, failing early and clearly when it cannot.
 *
 * A missing key is by far the most common first-run problem, and "no API key" is a far
 * more useful thing to hear than a 401 three steps into a run.
 */
async function buildClient(
  settings: ReturnType<typeof loadSettings>,
): Promise<AzureLlmClient> {
  if (!requiresApiKey(settings)) {
    return new AzureLlmClient(settings, null);
  }
  const key = await AwaazNative.getSecret(AZURE_API_KEY_SECRET);
  if (!key) {
    throw new LlmError(
      'auth',
      'No Azure API key yet. Open Awaaz → Settings and paste your key.',
    );
  }
  return new AzureLlmClient(settings, key);
}

/**
 * Shows the single confirmation card and waits for the tap.
 *
 * Read aloud as well as shown, because the user may not be looking at the phone — which
 * is the entire premise of a voice-first agent. A card that cannot be shown resolves
 * `false`: when in doubt, nothing is sent.
 */
function confirm(
  staged: readonly StagedAction[],
  summary: string,
  speakIt: boolean,
  locale: string,
): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    const unsubscribe = onConfirmationResult(event => {
      unsubscribe();
      clearTimeout(timer);
      resolve(event.confirmed);
    });

    // A card nobody answers must not hold the microphone service open forever.
    const timer = setTimeout(() => {
      unsubscribe();
      void AwaazNative.overlayHide();
      resolve(false);
    }, 2 * 60 * 1000);

    const title =
      staged.length === 1
        ? 'Confirm this?'
        : `Confirm ${staged.length} things?`;
    if (speakIt) {
      void AwaazNative.speak(`${title} ${summary}`, locale);
    }
    void AwaazNative.overlayShowConfirmation(title, summary);
  });
}

/** Speaks the result, records it, and tears the run down. */
async function finish(
  result: RunResult,
  task: string,
  source: PipelineOptions['source'],
  speakIt: boolean,
  locale: string,
): Promise<RunRecord> {
  const record: RunRecord = {
    id: newRunId(),
    task,
    source,
    outcome: result.outcome,
    message: result.message,
    plan: result.plan,
    history: result.history,
    facts: result.facts,
    steps: result.steps,
    startedAt: result.startedAt,
    endedAt: result.endedAt,
  };
  appendRun(record);

  if (speakIt && result.message) {
    await AwaazNative.speak(result.message, locale).catch(() => undefined);
  }

  await setOverlay({ status: result.message });
  // Leave the result up briefly so a user glancing over can read it.
  await delay(2_500);
  await AwaazNative.overlayHide().catch(() => undefined);
  await AwaazNative.stopPipelineService().catch(() => undefined);

  logger.info(`Run ${result.outcome}: ${result.message}`);
  return record;
}

async function setOverlay(state: {
  status?: string;
  transcript?: string;
  plan?: { text: string; state: string }[];
}): Promise<void> {
  await AwaazNative.overlayUpdate(state).catch(() => undefined);
}

function toOverlayPlan(
  plan: readonly SubGoalProgress[],
): { text: string; state: string }[] {
  return plan.map(entry => ({
    text: entry.subGoal.goal,
    state: entry.state,
  }));
}
