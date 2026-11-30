import type { Messages } from './messages';
import { interpretAnswer, type VoiceIntent } from './voiceIntent';

/** One thing heard: the words, or why there were none. */
export interface Heard {
  readonly text: string;
  /** Set when nothing was recognised. `silence` is ordinary; anything else is a fault. */
  readonly problem?: string;
}

/** What the confirmation needs from the outside world. All injected, for tests. */
export interface ConfirmationIo {
  /** Resolves when the sentence has finished playing. */
  say(text: string): Promise<void>;
  /** Listens once, reporting words as they arrive. */
  listen(
    signal: AbortSignal,
    onPartial: (text: string) => void,
  ): Promise<Heard>;
  showCard(title: string, body: string): Promise<unknown>;
  hideCard(): Promise<unknown>;
  /** The card's buttons. Returns an unsubscribe. */
  onTap(handler: (confirmed: boolean) => void): () => void;
  /** For the Logs screen: what was heard and what it was taken to mean. */
  onHeard?(text: string, meaning: string): void;
  /** TalkBack is on. */
  readonly screenReader?: boolean;
}

const DEFAULT_TIMEOUT_MS = 45_000;

/** Unclear answers before giving up: ask once more, then do nothing. */
const MAX_UNCLEAR = 2;

/** Faults in a row before voice is abandoned and only the buttons remain. */
const MAX_FAULTS = 6;
const FAULT_PAUSE_MS = 300;

/**
 * How long a yes must stand unchanged in the partial transcript.
 *
 * Long enough for "haan… nahi" to finish; a refusal needs no such wait.
 */
const YES_HOLD_MS = 700;

/**
 * Asks one yes/no question by voice and on screen at the same time.
 *
 * The first clear answer wins. True only for a spoken yes or a tap on Confirm; an unclear
 * answer, silence, Stop, a timeout or a card that cannot be shown are all false. Silence and
 * recogniser faults reopen the microphone rather than using up the user's chances: someone
 * who needs a moment must still be heard.
 */
export function askToConfirm(
  io: ConfirmationIo,
  m: Messages,
  body: string,
  options: {
    readonly question?: string;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  } = {},
): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    const listening = new AbortController();
    let settled = false;
    let hold: ReturnType<typeof setTimeout> | undefined;

    const finish = (confirmed: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      clearTimeout(hold);
      unsubscribe();
      options.signal?.removeEventListener('abort', onStop);
      listening.abort();
      io.hideCard()
        .catch(() => undefined)
        .then(() => resolve(confirmed));
    };
    const onStop = (): void => finish(false);
    const unsubscribe = io.onTap(confirmed => {
      io.onHeard?.('', confirmed ? 'tapped confirm' : 'tapped cancel');
      finish(confirmed);
    });
    let timer = setTimeout(onStop, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    if (options.signal?.aborted) {
      finish(false);
      return;
    }
    options.signal?.addEventListener('abort', onStop, { once: true });

    const read = (text: string): VoiceIntent =>
      interpretAnswer(text, { screenReader: io.screenReader ?? false });

    const onPartial = (text: string): void => {
      clearTimeout(hold);
      const intent = read(text);
      if (settled || intent === 'unclear') {
        return;
      }
      const decide = (): void => {
        if (!settled) {
          io.onHeard?.(text, intent);
          finish(intent === 'yes');
        }
      };
      if (intent === 'yes') {
        hold = setTimeout(decide, YES_HOLD_MS);
      } else {
        decide();
      }
    };

    const converse = async (): Promise<void> => {
      await io.showCard(m.confirmTitle, body);
      await io.say(options.question ?? m.confirmQuestion(body));
      // The clock starts when the user can answer, not while they are still being asked.
      clearTimeout(timer);
      timer = setTimeout(onStop, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

      let unclear = 0;
      let faults = 0;
      while (!settled) {
        const heard = await io.listen(listening.signal, onPartial);
        clearTimeout(hold);
        if (settled) {
          return;
        }
        if (!heard.text) {
          const silence = !heard.problem || heard.problem === 'silence';
          io.onHeard?.('', silence ? 'silence' : `fault: ${heard.problem}`);
          faults = silence ? 0 : faults + 1;
          if (faults >= MAX_FAULTS) {
            return;
          }
          await new Promise<void>(next => setTimeout(next, FAULT_PAUSE_MS));
          continue;
        }
        faults = 0;
        const intent = read(heard.text);
        io.onHeard?.(heard.text, intent);
        if (intent !== 'unclear') {
          finish(intent === 'yes');
          return;
        }
        unclear++;
        if (unclear >= MAX_UNCLEAR) {
          finish(false);
          return;
        }
        await io.say(m.confirmAgain);
      }
    };
    converse().catch(() => finish(false));
  });
}
