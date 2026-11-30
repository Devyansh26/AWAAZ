import { isStopCommand } from '../agent/voiceIntent';
import { logger } from '../util/logger';
import type { SttEngine } from './SttEngine';

const RESTART_MS = 250;
const MAX_ERRORS = 3;

/**
 * Listens for "ruko" or "stop" while the agent works, including while Awaaz is speaking.
 *
 * Android has no continuous recogniser, so this reopens one session after another and reacts
 * to partial results. There is one microphone: pause this before listening for anything else.
 */
export class StopListener {
  private session: AbortController | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly engine: SttEngine,
    private readonly locale: () => string,
    private readonly onStop: () => void,
    /** The sentence Awaaz is speaking right now, which this will also hear. */
    private readonly ownSpeech: () => string = () => '',
  ) {}

  start(): void {
    if (this.session) {
      return;
    }
    this.session = new AbortController();
    this.running = this.loop(this.session.signal);
  }

  /** Resolves once the microphone is free. */
  async pause(): Promise<void> {
    this.session?.abort();
    this.session = null;
    await this.running;
    this.running = null;
  }

  private async loop(signal: AbortSignal): Promise<void> {
    let errors = 0;
    while (!signal.aborted) {
      const heard = await this.engine.listen({
        locale: this.locale(),
        signal,
        onPartial: text => {
          if (!signal.aborted && isStopCommand(text, this.ownSpeech())) {
            this.onStop();
          }
        },
      });
      if (signal.aborted) {
        return;
      }
      if (isStopCommand(heard.text, this.ownSpeech())) {
        this.onStop();
        return;
      }
      // Silence is the normal case; anything else repeatedly means no microphone.
      errors = heard.error && heard.error.code !== 'NO_SPEECH' ? errors + 1 : 0;
      if (errors >= MAX_ERRORS) {
        logger.info('Voice stop is unavailable for this run');
        return;
      }
      await new Promise<void>(resolve => {
        const timer = setTimeout(done, RESTART_MS);
        function done(): void {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          resolve();
        }
        signal.addEventListener('abort', done);
      });
    }
  }
}
