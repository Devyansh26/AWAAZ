import { AwaazNative } from '../native/AwaazNative';
import {
  onSttEnd,
  onSttError,
  onSttFinal,
  onSttPartial,
  type SttErrorEvent,
} from '../native/events';
import { logger } from '../util/logger';

/**
 * Speech recognition, behind one interface.
 *
 * Two implementations: Android's own recogniser (free, on-device where available, the
 * default) and Azure transcription (better on Hinglish and regional accents, costs a
 * request). The voice pipeline does not care which is in use.
 */

export interface SttResult {
  /** What the user said. Empty only when [error] is set. */
  readonly text: string;
  readonly error?: SttErrorEvent;
}

export interface SttOptions {
  /** BCP-47 locale, e.g. `hi-IN`. */
  readonly locale: string;
  /** Prefer the on-device model where the recogniser offers one. */
  readonly preferOffline?: boolean;
  /** Called as the transcript builds, so the overlay can show it live. */
  readonly onPartial?: (text: string) => void;
  /** Aborts listening when the user presses Stop. */
  readonly signal?: AbortSignal;
}

export interface SttEngine {
  /** Listens once and resolves with what was heard. Never rejects. */
  listen(options: SttOptions): Promise<SttResult>;
  /** Stops an in-progress session early. */
  cancel(): Promise<void>;
}

/** How long to wait for a final transcript before giving up on the recogniser. */
const LISTEN_TIMEOUT_MS = 20_000;

/**
 * Android's `SpeechRecognizer`, wrapped as a promise.
 *
 * The native side reports partials, a final result and errors as separate events; this
 * turns that stream into one awaited answer, which is what the pipeline wants. Whichever
 * of final/error/timeout arrives first wins, and every listener is torn down exactly once.
 */
export class AndroidSttEngine implements SttEngine {
  listen(options: SttOptions): Promise<SttResult> {
    return new Promise<SttResult>(resolve => {
      let settled = false;
      const unsubscribers: (() => void)[] = [];

      const finish = (result: SttResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        unsubscribers.forEach(unsubscribe => unsubscribe());
        options.signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };

      const timer = setTimeout(() => {
        void AwaazNative.stopListening();
        finish({
          text: '',
          error: { code: 'NO_SPEECH', message: 'I did not hear anything.' },
        });
      }, LISTEN_TIMEOUT_MS);

      function onAbort(): void {
        void AwaazNative.stopListening();
        finish({ text: '', error: { code: 'CLIENT', message: 'Stopped.' } });
      }

      unsubscribers.push(
        onSttPartial(event => options.onPartial?.(event.text)),
        onSttFinal(event => finish({ text: event.text })),
        onSttError(error => finish({ text: '', error })),
        // Speech ended but no result followed within a moment: treat as silence rather
        // than hanging until the timeout.
        onSttEnd(() => {
          setTimeout(() => {
            if (!settled) {
              finish({
                text: '',
                error: { code: 'NO_SPEECH', message: 'I did not catch that.' },
              });
            }
          }, 4_000);
        }),
      );

      options.signal?.addEventListener('abort', onAbort, { once: true });

      AwaazNative.startListening(
        options.locale,
        options.preferOffline ?? false,
      ).catch(error => {
        logger.warn('Could not start listening', error);
        finish({
          text: '',
          error: {
            code: 'START_FAILED',
            message: 'Could not start listening.',
          },
        });
      });
    });
  }

  async cancel(): Promise<void> {
    await AwaazNative.stopListening().catch(() => undefined);
  }
}
