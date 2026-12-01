import { AccessibilityInfo } from 'react-native';
import {
  AZURE_API_KEY_SECRET,
  PROXY_TOKEN_SECRET,
  requiresApiKey,
  VEXYL_API_KEY_SECRET,
  type AgentSettings,
} from '../data/AgentConfig';
import {
  appendRun,
  newRunId,
  type RunRecord,
  type VoiceLogEntry,
} from '../data/runHistory';
import { loadSettings } from '../data/settingsStore';
import { AwaazNative } from '../native/AwaazNative';
import {
  onCallButton,
  onConfirmationResult,
  onStopRequested,
  onTtsStart,
} from '../native/events';
import type {
  BubbleState,
  CallAction,
  OverlayState,
  RunSource,
} from '../native/types';
import {
  AndroidSttEngine,
  FallbackSttEngine,
  type SttEngine,
  type SttResult,
} from '../stt/SttEngine';
import { StopListener } from '../stt/StopListener';
import { vexylProtocol } from '../stt/vexyl/protocol';
import { VexylSttEngine } from '../stt/vexyl/VexylSttEngine';
import { delay } from '../util/async';
import { logger } from '../util/logger';
import { AgentLoop } from './AgentLoop';
import { AzureLlmClient } from './AzureLlmClient';
import { matchCallCommand } from './callCommands';
import { askToConfirm, type Heard } from './confirmation';
import { LlmError } from './LlmClient';
import type { Messages } from './messages';
import {
  deviceLanguage,
  detectLanguage,
  FIRST_LOCALE,
  LISTEN_LOCALES,
} from './language';
import {
  languageCode,
  llmErrorMessage,
  messagesFor,
  speechLocale,
  voiceFor,
} from './messages';
import type { Timings } from './timings';
import type { RunOutcome, RunResult } from './types';
import { isStopCommand } from './voiceIntent';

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
  /** When the user triggered it, device clock. */
  readonly triggeredAt?: number;
}

/** A run is in progress in this runtime. A second trigger must not start another. */
let active = false;

export function isPipelineActive(): boolean {
  return active;
}

/** Runs the whole pipeline. Never throws; always writes a history record. */
export async function runPipeline(
  options: PipelineOptions,
): Promise<RunRecord> {
  active = true;
  try {
    return await new Pipeline(options).run();
  } finally {
    active = false;
  }
}

/** How long the bubble stays after the result has been spoken. */
const RESULT_VISIBLE_MS = 900;

/** Longest wait for one sentence; a wedged speech engine must not wedge the run. */
const SPEECH_TIMEOUT_MS = 30_000;

/** Tried when the first locale heard nothing useful. */
const SECOND_LOCALE = 'en-IN';

/** Below this, the recogniser is guessing and another locale may do better. */
const SURE_ENOUGH = 0.4;

/** How long the in-call buttons stay up. */
const CALL_BUTTONS_MS = 30_000;

/**
 * The call's microphone is native and muted on a watchdog, so one listen must end before it
 * fires and unmutes the user mid-sentence.
 */
const CALL_LISTEN_MS = 12_000;

/** Why voice could not be used in a call, for the Logs screen. */
const CALL_FAULTS: Record<string, string> = {
  CALL_SILENT: 'case B: Android silences every audio source during this call',
  CALL_UNSUPPORTED: 'case C: this Android cannot feed the recogniser our audio',
  CANNOT_MUTE: 'case D: the call could not be muted, so nothing was captured',
};

class Pipeline {
  private readonly settings = loadSettings();
  private readonly stop = new AbortController();
  private readonly startedAt = Date.now();
  private engine: SttEngine = new AndroidSttEngine();
  private readonly stopListener: StopListener;
  private readonly heard: VoiceLogEntry[] = [];
  private readonly ttsDelays: number[] = [];
  private timings: Timings = {};
  private speechEndedAt = 0;
  private transcriptAt = 0;
  private inCall = false;
  private screenReader = false;

  /**
   * The language of this run, and only this run.
   *
   * The phone's own until the user has spoken, then a guess from their words, then what the
   * planner made of them. Nothing is kept: the next run starts over.
   */
  private runLanguage = deviceLanguage();

  /** Where the recogniser listens. Starts at the same place every run. */
  private listenLocale = FIRST_LOCALE;

  /** What the recogniser thought it heard, passed on to the planner. */
  private detected: string | undefined;

  /** Locales this phone turned out not to recognise. */
  private readonly unheard = new Set<string>();

  /** The sentence being spoken; the stop listener hears it too. */
  private speaking = '';

  constructor(private readonly options: PipelineOptions) {
    this.stopListener = new StopListener(
      { name: 'stop', listen: request => this.engine.listen(request) },
      () => this.listenLocale,
      () => {
        this.log('stop', 'stop');
        this.halt();
      },
      () => this.speaking,
    );
  }

  private get m(): Messages {
    return messagesFor(this.runLanguage);
  }

  private log(heard: string, meaning: string): void {
    this.heard.push({ heard, meaning });
  }

  /** Ends the run. Speech is cut here, not when the run gets round to noticing. */
  private halt(): void {
    this.stop.abort();
    void AwaazNative.stopSpeaking().catch(() => undefined);
  }

  async run(): Promise<RunRecord> {
    const unsubscribes = [
      onStopRequested(event => {
        logger.info(`Stop requested from ${event.source}`);
        this.halt();
      }),
      onTtsStart(event => this.ttsDelays.push(event.ms)),
    ];

    let task = this.options.task ?? '';
    let result: RunResult;
    try {
      // Overlay first — see the note above; this is what makes the service start legal.
      await AwaazNative.overlayShow().catch(error =>
        logger.warn('Overlay unavailable', error),
      );
      await AwaazNative.startPipelineService('Awaaz is working').catch(error =>
        logger.warn('Foreground service unavailable', error),
      );
      const [engine, inCall, screenReader] = await Promise.all([
        chooseEngine(this.settings, () =>
          this.log('', 'Vexyl unavailable; using Android'),
        ),
        AwaazNative.isInCall().catch(() => false),
        AccessibilityInfo.isScreenReaderEnabled().catch(() => false),
      ]);
      this.engine = engine;
      this.inCall = inCall;
      this.screenReader = screenReader;
      this.show('working', undefined, { stopLabel: this.m.stopButton });

      const handled =
        !task && this.inCall ? await this.runInCall() : { text: task };
      if ('result' in handled) {
        result = handled.result;
      } else {
        task = handled.text;
        const obstacle = await this.obstacle();
        if (obstacle) {
          result = this.ended('failed', obstacle);
        } else {
          task = task || (await this.listenForTask());
          result = this.stop.signal.aborted
            ? this.ended('cancelled', this.m.stopped)
            : task
            ? await this.act(task)
            : this.ended('cancelled', this.m.notHeard);
        }
      }
    } catch (error) {
      if (error instanceof LlmError) {
        logger.info(`Run could not start (${error.kind})`);
        result = this.ended('failed', llmErrorMessage(error.kind, this.m));
      } else {
        logger.error('Pipeline failed', error);
        result = this.ended('failed', this.m.errors.other);
      }
    } finally {
      // Nothing that went wrong above may leave the user muted.
      await AwaazNative.restoreCallMic().catch(() => undefined);
    }
    try {
      return await this.finish(result, task);
    } finally {
      unsubscribes.forEach(unsubscribe => unsubscribe());
    }
  }

  /** Something the user has to fix before any run can work, in plain words. */
  private async obstacle(): Promise<string | null> {
    const status = await AwaazNative.getStatus();
    if (status.deviceLocked) {
      return this.m.locked;
    }
    if (
      requiresApiKey(this.settings) &&
      !(await AwaazNative.hasSecret(AZURE_API_KEY_SECRET))
    ) {
      return this.m.noKey;
    }
    return null;
  }

  // --- During a call ------------------------------------------------------------

  /**
   * Takes a command while the user is on a call.
   *
   * Nothing is spoken first and the call is muted before the microphone opens. The known call
   * commands need no model, no key and no unlocked phone; anything else goes on to the
   * planner as usual.
   */
  private async runInCall(): Promise<{ text: string } | { result: RunResult }> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const heard = await this.listenOnce();
      if (this.stop.signal.aborted || isStopCommand(heard.text)) {
        return { result: this.ended('cancelled', this.m.stopped) };
      }
      const command = matchCallCommand(heard.text);
      if (command) {
        this.log(heard.text, `call command: ${command}`);
        this.understood(heard);
        return { result: await this.callCommand(command) };
      }
      if (heard.text) {
        this.log(heard.text, 'in-call capture works (case A); sent to planner');
        this.detected = heard.detected;
        return { text: this.understood(heard) };
      }
      const fault =
        CALL_FAULTS[heard.error?.message ?? ''] ??
        CALL_FAULTS[heard.error?.code ?? ''];
      this.log('', fault ?? `in call: ${heard.error?.code ?? 'silence'}`);
      if (fault) {
        break;
      }
    }
    return { result: await this.callButtons() };
  }

  private async callCommand(command: CallAction): Promise<RunResult> {
    const result = await AwaazNative.callAction(command);
    const said: Record<CallAction, string> = {
      end: this.m.callEnded,
      speaker_on: this.m.speakerOn,
      speaker_off: this.m.speakerOff,
      mute: this.m.muted,
      unmute: this.m.unmuted,
      volume_up: this.m.volumeChanged,
      volume_down: this.m.volumeChanged,
    };
    return result.success
      ? this.ended('finished', said[command])
      : this.ended('failed', this.m.callFailed);
  }

  /** Large buttons, for phones where the call cannot be spoken over. */
  private async callButtons(): Promise<RunResult> {
    this.show('failed', this.m.noCallVoice);
    const pressed = new Promise<CallAction | 'close'>(resolve => {
      const done = (action: CallAction | 'close'): void => {
        unsubscribe();
        clearTimeout(timer);
        this.stop.signal.removeEventListener('abort', onStop);
        resolve(action);
      };
      const onStop = (): void => done('close');
      const unsubscribe = onCallButton(event => done(event.action));
      const timer = setTimeout(onStop, CALL_BUTTONS_MS);
      this.stop.signal.addEventListener('abort', onStop);
    });
    await AwaazNative.overlayShowCallControls(
      this.m.noCallVoice,
      this.m.endButton,
      this.m.muteButton,
      this.m.speakerButton,
      this.m.closeButton,
    ).catch(() => undefined);
    void this.say(this.m.noCallVoice, true);
    const action = await pressed;
    await AwaazNative.overlayHideConfirmation().catch(() => undefined);
    return action === 'close'
      ? this.ended('cancelled', this.m.stopped)
      : this.callCommand(action);
  }

  // --- Listening ----------------------------------------------------------------

  /**
   * Hears the command, whatever language it is in.
   *
   * Android's recogniser must be told a locale. Hindi copes with Hinglish and Indian English,
   * so it goes first; if that heard nothing, or was unsure, the user is asked once more and
   * another is tried. The surer of the two answers wins.
   */
  private async listenForTask(): Promise<string> {
    await this.say(this.m.listening);
    const first = await this.listenOnce(undefined, undefined, true);
    this.logHeard(first);
    if (this.stop.signal.aborted || isStopCommand(first.text)) {
      return '';
    }
    this.detected = first.detected;
    if (first.text && (first.confidence ?? 1) >= SURE_ENOUGH) {
      return this.understood(first);
    }

    const next = LISTEN_LOCALES.find(
      locale =>
        locale !== this.listenLocale &&
        locale.split('-')[0] === first.detected?.split('-')[0],
    );
    this.listenLocale = next ?? SECOND_LOCALE;
    await this.say(this.m.notHeard);
    const second = await this.listenOnce(undefined, undefined, true);
    this.logHeard(second);
    if (this.stop.signal.aborted || isStopCommand(second.text)) {
      return '';
    }
    const best =
      second.text && (second.confidence ?? 1) >= (first.confidence ?? 0)
        ? second
        : first.text
        ? first
        : second;
    if (!best.text && second.error?.code === 'LANGUAGE') {
      await this.say(this.m.noListening);
    }
    this.detected = best.detected ?? this.detected;
    return this.understood(best);
  }

  private logHeard(heard: SttResult): void {
    const details = [
      this.listenLocale,
      heard.detected ? `detected ${heard.detected}` : '',
      heard.confidence !== undefined
        ? `confidence ${heard.confidence.toFixed(2)}`
        : '',
      heard.text ? '' : heard.error?.code ?? 'silence',
    ].filter(Boolean);
    this.log(heard.text, `task (${details.join(', ')})`);
  }

  /** Takes the language from the words, until the planner has read them. */
  private understood(heard: SttResult): string {
    if (heard.text) {
      this.runLanguage = languageCode(detectLanguage(heard.text));
    }
    return heard.text;
  }

  /** One turn at the microphone, muting any call for exactly that long. */
  private async listenOnce(
    signal: AbortSignal = this.stop.signal,
    onPartial?: (text: string) => void,
    detectLanguageToo = false,
  ): Promise<SttResult> {
    const inCall = await AwaazNative.isInCall().catch(() => false);
    if (!inCall) {
      return this.listenNow(signal, false, onPartial, detectLanguageToo);
    }
    try {
      if (!(await AwaazNative.muteCallForCommand())) {
        return {
          text: '',
          error: { code: 'CALL_SILENT', message: 'CANNOT_MUTE' },
        };
      }
      return await this.listenNow(signal, true, onPartial, detectLanguageToo);
    } finally {
      await AwaazNative.restoreCallMic().catch(() => undefined);
    }
  }

  private async listenNow(
    signal: AbortSignal,
    inCall: boolean,
    onPartial?: (text: string) => void,
    detectLanguageToo = false,
  ): Promise<SttResult> {
    const limit = new AbortController();
    const onAbort = (): void => limit.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      limit.abort();
    }
    const timer = inCall ? setTimeout(onAbort, CALL_LISTEN_MS) : undefined;
    this.show('listening', this.m.listening);
    this.speechEndedAt = 0;
    try {
      const listen = (locale: string): Promise<SttResult> =>
        this.engine.listen({
          locale,
          detectLanguage: detectLanguageToo,
          signal: limit.signal,
          inCall,
          onReady: () => {
            if (
              this.timings.triggerToListening === undefined &&
              this.options.triggeredAt
            ) {
              this.timings = {
                ...this.timings,
                triggerToListening: Date.now() - this.options.triggeredAt,
              };
            }
          },
          onEndOfSpeech: () => {
            this.speechEndedAt = Date.now();
          },
          ...(onPartial ? { onPartial } : {}),
        });
      const result = await listen(this.listenLocale);
      if (
        result.error?.code !== 'LANGUAGE' ||
        this.listenLocale === FIRST_LOCALE
      ) {
        return result;
      }
      // Not installed here. Hindi hears most of it, and the user need not know.
      this.log('', `${this.listenLocale} is not recognised on this phone`);
      this.unheard.add(this.listenLocale);
      this.listenLocale = FIRST_LOCALE;
      return await listen(FIRST_LOCALE);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      this.transcriptAt = Date.now();
      if (this.speechEndedAt && this.timings.speechToTranscript === undefined) {
        this.timings = {
          ...this.timings,
          speechToTranscript: this.transcriptAt - this.speechEndedAt,
        };
      }
      this.show('working');
    }
  }

  // --- Acting -------------------------------------------------------------------

  private async act(task: string): Promise<RunResult> {
    this.runLanguage = languageCode(detectLanguage(task));
    this.show('working', this.m.working, { stopLabel: this.m.stopButton });
    const client = await buildClient(this.settings);
    let asked = false;
    const loop = new AgentLoop({
      bridge: AwaazNative,
      llm: {
        complete: request => {
          if (!asked && this.transcriptAt) {
            this.timings = {
              ...this.timings,
              transcriptToModel: Date.now() - this.transcriptAt,
            };
          }
          asked = true;
          return client.complete(request);
        },
      },
      settings: this.settings,
      initialLanguage: this.runLanguage,
      ...(this.detected ? { languageHint: this.detected } : {}),
      callbacks: {
        onSay: text => {
          // Not awaited: narration must never slow the work down.
          void this.say(text);
        },
        resolveLanguage: language => this.settleLanguage(language),
        onAnswer: question => this.exclusively(() => this.answer(question)),
        onConfirmStep: step =>
          this.exclusively(() => this.confirm(step, this.m.stepQuestion(step))),
        onConfirm: (_staged, summary) =>
          this.exclusively(() =>
            this.confirm(summary, this.m.confirmQuestion(summary)),
          ),
      },
    });

    this.acting = true;
    this.listenForStop();
    try {
      return await loop.run(task, this.stop.signal);
    } finally {
      this.acting = false;
      await this.micQueue;
      await this.stopListener.pause();
    }
  }

  private listenForStop(): void {
    if (
      this.acting &&
      this.settings.voiceStop &&
      this.options.source !== 'text' &&
      // It would hold the call on mute for the whole run.
      !this.inCall &&
      !this.stop.signal.aborted
    ) {
      this.stopListener.start();
    }
  }

  /** The agent is operating an app: the only time the stop listener runs. */
  private acting = false;

  private micQueue: Promise<unknown> = Promise.resolve();

  /** Runs [work] with the microphone to itself. */
  private exclusively<T>(work: () => Promise<T>): Promise<T> {
    const next = this.micQueue.then(async () => {
      await this.stopListener.pause();
      try {
        return await work();
      } finally {
        this.listenForStop();
      }
    });
    this.micQueue = next.catch(() => undefined);
    return next;
  }

  private async answer(question: string): Promise<string | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.say(attempt === 0 ? question : this.m.notHeard, true);
      const heard = await this.listenOnce();
      this.log(
        heard.text,
        heard.text ? 'answer' : heard.error?.code ?? 'silence',
      );
      if (isStopCommand(heard.text)) {
        this.halt();
      }
      if (this.stop.signal.aborted) {
        return null;
      }
      if (heard.text) {
        return heard.text;
      }
    }
    return null;
  }

  private confirm(body: string, question: string): Promise<boolean> {
    return askToConfirm(
      {
        say: text => this.say(text, true),
        listen: async (signal, onPartial): Promise<Heard> => {
          const result = await this.listenOnce(signal, onPartial);
          return {
            text: result.text,
            ...(result.error
              ? {
                  problem:
                    result.error.code === 'NO_SPEECH'
                      ? 'silence'
                      : result.error.code,
                }
              : {}),
          };
        },
        showCard: (title, text) =>
          AwaazNative.overlayShowConfirmation(
            title,
            text,
            this.m.confirmButton,
            this.m.cancelButton,
          ),
        hideCard: () => AwaazNative.overlayHideConfirmation(),
        onTap: handler =>
          onConfirmationResult(event => handler(event.confirmed)),
        onHeard: (text, meaning) => this.log(text, `confirmation: ${meaning}`),
        screenReader: this.screenReader,
      },
      this.m,
      body,
      { question, signal: this.stop.signal },
    );
  }

  /**
   * Fixes the run's language once the planner knows what was spoken.
   *
   * Tamil read by an English voice is noise, so a missing voice changes the language of the
   * replies themselves, to Hindi or else English, and says so once.
   */
  private async settleLanguage(language: string): Promise<string> {
    const spoken = languageCode(language);
    // Yes and no are easiest to hear in the language the user is speaking.
    const locale = speechLocale(spoken);
    if (LISTEN_LOCALES.includes(locale) && !this.unheard.has(locale)) {
      this.listenLocale = locale;
    }
    this.runLanguage = spoken;
    for (const candidate of [spoken, 'hi', 'en']) {
      const { tts } = await AwaazNative.checkVoice(
        speechLocale(candidate),
      ).catch(() => ({ tts: true }));
      if (tts) {
        if (candidate !== spoken) {
          this.log(
            '',
            `no ${spoken} voice on this phone; replying in ${candidate}`,
          );
          this.runLanguage = candidate;
          await this.say(messagesFor(candidate).noVoice);
        }
        break;
      }
    }
    return this.runLanguage;
  }

  /** Speaks and waits for the end. [always] overrides the "Speak replies" setting. */
  private async say(text: string, always = false): Promise<void> {
    if (
      !text ||
      this.stop.signal.aborted ||
      (!always && !this.settings.ttsEnabled)
    ) {
      return;
    }
    this.speaking = text;
    try {
      await speakAloud(text, this.runLanguage);
    } finally {
      if (this.speaking === text) {
        this.speaking = '';
      }
    }
  }

  /** Changes the bubble. Never awaited: a picture must not delay the work. */
  private show(
    state: BubbleState,
    announcement?: string,
    extra: OverlayState = {},
  ): void {
    AwaazNative.overlayUpdate({
      state,
      ...(announcement ? { announcement } : {}),
      ...extra,
    }).catch(() => undefined);
  }

  private ended(outcome: RunOutcome, message: string): RunResult {
    return {
      outcome,
      message,
      language: this.runLanguage,
      plan: [],
      history: [],
      facts: {},
      steps: 0,
      startedAt: this.startedAt,
      endedAt: Date.now(),
    };
  }

  /** Records the run, speaks the result, and tears everything down. */
  private async finish(result: RunResult, task: string): Promise<RunRecord> {
    this.show(
      result.outcome === 'finished'
        ? 'done'
        : result.outcome === 'failed'
        ? 'failed'
        : 'idle',
      result.outcome === 'finished' ? this.m.confirmed : result.message,
    );
    // A Stop may have silenced the engine; the result is still spoken, because the user
    // needs to hear that the Stop worked.
    const spoken = this.settings.ttsEnabled
      ? speakAloud(result.message, result.language)
      : Promise.resolve();
    await spoken;

    const timings: Timings = {
      ...this.timings,
      ...result.timings,
      ...(this.ttsDelays.length > 0
        ? {
            ttsToAudio: Math.round(
              this.ttsDelays.reduce((sum, ms) => sum + ms, 0) /
                this.ttsDelays.length,
            ),
          }
        : {}),
    };
    const record: RunRecord = {
      id: newRunId(),
      task,
      source: this.options.source,
      outcome: result.outcome,
      message: result.message,
      language: result.language,
      plan: result.plan,
      history: result.history,
      facts: result.facts,
      steps: result.steps,
      startedAt: result.startedAt,
      endedAt: result.endedAt,
      timings,
      voice: this.heard,
    };
    appendRun(record);
    logger.info(`Run ${result.outcome}; timings ${JSON.stringify(timings)}`);

    await delay(RESULT_VISIBLE_MS);
    await AwaazNative.overlayHide().catch(() => undefined);
    await AwaazNative.stopPipelineService().catch(() => undefined);
    return record;
  }
}

async function speakAloud(text: string, language: string): Promise<void> {
  await Promise.race([
    AwaazNative.speak(text, voiceFor(text, language)).catch(() => false),
    delay(SPEECH_TIMEOUT_MS),
  ]);
}

/** The chosen engine, always with Android's recogniser behind it. */
async function chooseEngine(
  settings: AgentSettings,
  onFallback: () => void,
): Promise<SttEngine> {
  const android = new AndroidSttEngine();
  if (settings.sttEngine !== 'vexyl') {
    return android;
  }
  const key = await AwaazNative.getSecret(VEXYL_API_KEY_SECRET).catch(
    () => null,
  );
  return new FallbackSttEngine(
    new VexylSttEngine({
      bridge: AwaazNative,
      protocol: vexylProtocol,
      address: settings.vexylUrl,
      key: key ?? '',
    }),
    android,
    onFallback,
  );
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
    // The server holds the Azure key; the token, if it wants one, only proves it is us.
    const token = await AwaazNative.getSecret(PROXY_TOKEN_SECRET).catch(
      () => null,
    );
    return new AzureLlmClient(settings, null, token);
  }
  const key = await AwaazNative.getSecret(AZURE_API_KEY_SECRET);
  if (!key) {
    throw new LlmError(
      'auth',
      'No model yet. Open Awaaz → Settings and add the Awaaz server URL, or an Azure API key.',
    );
  }
  return new AzureLlmClient(settings, key);
}
