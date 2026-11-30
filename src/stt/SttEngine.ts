import { AwaazNative } from '../native/AwaazNative';
import {
  onSttEnd,
  onSttError,
  onSttFinal,
  onSttLanguage,
  onSttPartial,
  onSttReady,
  type SttErrorEvent,
} from '../native/events';
import { delay } from '../util/async';
import { logger } from '../util/logger';

/** Speech recognition, behind one interface. The pipeline does not care which is in use. */

export interface SttResult {
  /** What the user said. Empty only when [error] is set. */
  readonly text: string;
  readonly error?: SttErrorEvent;
  /** 0 to 1 when the recogniser says how sure it is. */
  readonly confidence?: number;
  /** Locale the recogniser believes was spoken. A hint: most cannot tell. */
  readonly detected?: string;
}

export interface SttOptions {
  /** BCP-47 locale, e.g. `hi-IN`. */
  readonly locale: string;
  readonly preferOffline?: boolean;
  /** Ask the recogniser which language it hears, where it can tell. */
  readonly detectLanguage?: boolean;
  /** A call is active: Awaaz must record for itself. The caller has muted the call. */
  readonly inCall?: boolean;
  readonly onPartial?: (text: string) => void;
  /** The microphone is open. */
  readonly onReady?: () => void;
  /** The user stopped speaking. */
  readonly onEndOfSpeech?: () => void;
  /** Aborts listening when the user presses Stop. */
  readonly signal?: AbortSignal;
}

export interface SttEngine {
  readonly name: string;
  /** Listens once and resolves with what was heard. Never rejects. */
  listen(options: SttOptions): Promise<SttResult>;
}

const LISTEN_TIMEOUT_MS = 20_000;
const FINAL_GRACE_MS = 4_000;

/** Faults of the recogniser itself, gone a moment later. */
const TRANSIENT = new Set(['BUSY', 'CLIENT']);
const TRANSIENT_RETRIES = 2;
const TRANSIENT_PAUSE_MS = 250;

let lastSession = 0;

/** Ids are never reused, so a late event can only ever match the session that caused it. */
export function newSession(): number {
  return ++lastSession;
}

/** Android's `SpeechRecognizer`, wrapped as a promise. */
export class AndroidSttEngine implements SttEngine {
  readonly name = 'android';

  async listen(options: SttOptions): Promise<SttResult> {
    for (let attempt = 0; ; attempt++) {
      const result = await this.once(options);
      if (
        !TRANSIENT.has(result.error?.code ?? '') ||
        attempt >= TRANSIENT_RETRIES ||
        options.signal?.aborted
      ) {
        return result;
      }
      await delay(TRANSIENT_PAUSE_MS);
    }
  }

  private once(options: SttOptions): Promise<SttResult> {
    return new Promise<SttResult>(resolve => {
      const session = newSession();
      let settled = false;
      let grace: ReturnType<typeof setTimeout> | undefined;
      let lastPartial = '';
      let detected: string | undefined;
      const unsubscribers: (() => void)[] = [];

      const finish = (result: SttResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        clearTimeout(grace);
        unsubscribers.forEach(unsubscribe => unsubscribe());
        options.signal?.removeEventListener('abort', onAbort);
        resolve(detected ? { ...result, detected } : result);
      };
      const giveUp = (): void => {
        void AwaazNative.stopListening(session).catch(() => undefined);
        // Words were heard; losing them because no final arrived would be perverse.
        finish(
          lastPartial
            ? { text: lastPartial }
            : { text: '', error: { code: 'NO_SPEECH', message: '' } },
        );
      };
      const onAbort = (): void => {
        void AwaazNative.stopListening(session).catch(() => undefined);
        finish({ text: '', error: { code: 'CLIENT', message: 'Stopped.' } });
      };
      const mine =
        <T extends { session?: number }>(handler: (event: T) => void) =>
        (event: T): void => {
          if (!settled && event.session === session) {
            handler(event);
          }
        };

      const timer = setTimeout(giveUp, LISTEN_TIMEOUT_MS);
      unsubscribers.push(
        onSttReady(mine(() => options.onReady?.())),
        onSttPartial(
          mine(event => {
            lastPartial = event.text;
            options.onPartial?.(event.text);
          }),
        ),
        onSttLanguage(
          mine(event => {
            detected = event.locale;
          }),
        ),
        onSttFinal(
          mine(event =>
            finish({
              text: event.text,
              // Android reports -1 for "not available".
              ...(event.confidence !== undefined && event.confidence >= 0
                ? { confidence: event.confidence }
                : {}),
            }),
          ),
        ),
        onSttError(
          mine(error =>
            error.code === 'NO_SPEECH' && lastPartial
              ? finish({ text: lastPartial })
              : finish({ text: '', error }),
          ),
        ),
        onSttEnd(
          mine(() => {
            options.onEndOfSpeech?.();
            grace = setTimeout(giveUp, FINAL_GRACE_MS);
          }),
        ),
      );

      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });

      AwaazNative.startListening(
        options.locale,
        options.preferOffline ?? false,
        session,
        options.inCall ?? false,
        options.detectLanguage ?? false,
      ).catch(error => {
        logger.warn('Could not start listening', error);
        finish({
          text: '',
          error: { code: 'START_FAILED', message: 'Could not start.' },
        });
      });
    });
  }
}

/** Uses [primary] until it fails to connect, then [backup] for the rest of the run. */
export class FallbackSttEngine implements SttEngine {
  private broken = false;

  constructor(
    private readonly primary: SttEngine,
    private readonly backup: SttEngine,
    private readonly onFallback?: () => void,
  ) {}

  get name(): string {
    return this.broken ? this.backup.name : this.primary.name;
  }

  async listen(options: SttOptions): Promise<SttResult> {
    if (!this.broken) {
      const result = await this.primary.listen(options);
      if (result.error?.code !== 'ENGINE' || options.signal?.aborted) {
        return result;
      }
      logger.info(
        `${this.primary.name} unavailable; using ${this.backup.name}`,
      );
      this.broken = true;
      this.onFallback?.();
    }
    return this.backup.listen(options);
  }
}
