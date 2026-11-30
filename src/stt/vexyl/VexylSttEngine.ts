import type { NativeBridge } from '../../native/types';
import {
  onAudioChunk,
  onAudioError,
  type AudioChunkEvent,
  type AudioErrorEvent,
  type Unsubscribe,
} from '../../native/events';
import { logger } from '../../util/logger';
import {
  newSession,
  type SttEngine,
  type SttOptions,
  type SttResult,
} from '../SttEngine';
import type { SttProtocol, WireData } from './protocol';
import { SpeechGate } from './SpeechGate';

/** The part of WebSocket used here; React Native's takes headers as a third argument. */
export interface SocketLike {
  binaryType: string;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
  send(data: WireData): void;
  close(): void;
}

export interface VexylDeps {
  readonly bridge: Pick<NativeBridge, 'startAudioStream' | 'stopAudioStream'>;
  readonly protocol: SttProtocol;
  /** Where the server is, from Settings. */
  readonly address: string;
  /** Empty when the server runs without one. */
  readonly key: string;
  readonly connect?: (
    url: string,
    headers: Record<string, string>,
  ) => SocketLike;
  readonly audio?: {
    onChunk(handler: (event: AudioChunkEvent) => void): Unsubscribe;
    onError(handler: (event: AudioErrorEvent) => void): Unsubscribe;
  };
  readonly timeouts?: Partial<typeof DEFAULT_TIMEOUTS>;
}

const DEFAULT_TIMEOUTS = {
  connectMs: 2_500,
  listenMs: 20_000,
  finalMs: 3_000,
};

/** Audio kept for replay after a reconnect: about fifteen seconds. */
const MAX_BUFFERED_BYTES = 16_000 * 2 * 15;

function nativeSocket(
  url: string,
  headers: Record<string, string>,
): SocketLike {
  const Socket = WebSocket as unknown as new (
    address: string,
    protocols: undefined,
    options: { headers: Record<string, string> },
  ) => SocketLike;
  return new Socket(url, undefined, { headers });
}

/**
 * Streaming recognition over a WebSocket.
 *
 * Audio starts flowing before the socket is up and is buffered, so the first word is not lost
 * to the handshake. A connection lost mid-sentence is reopened once and the audio replayed.
 * Anything worse is reported as `ENGINE`, which makes the caller fall back.
 */
export class VexylSttEngine implements SttEngine {
  readonly name = 'vexyl';

  constructor(private readonly deps: VexylDeps) {}

  listen(options: SttOptions): Promise<SttResult> {
    const { protocol, key, bridge } = this.deps;
    const unavailable: SttResult = {
      text: '',
      error: { code: 'ENGINE', message: 'Unavailable.' },
    };
    const url = protocol.url(this.deps.address);
    if (url === null) {
      return Promise.resolve(unavailable);
    }
    const language = protocol.languageCode(options.locale);
    const timeouts = { ...DEFAULT_TIMEOUTS, ...this.deps.timeouts };
    const audio = this.deps.audio ?? {
      onChunk: onAudioChunk,
      onError: onAudioError,
    };

    return new Promise<SttResult>(resolve => {
      const session = newSession();
      const gate = new SpeechGate();
      let socket: SocketLike | null = null;
      let streaming = false;
      let reconnected = false;
      let settled = false;
      let ended = false;
      let partial = '';
      let buffered: Uint8Array[] = [];
      let bufferedBytes = 0;
      let connectTimer: ReturnType<typeof setTimeout> | undefined;
      let finalTimer: ReturnType<typeof setTimeout> | undefined;

      const finish = (result: SttResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(connectTimer);
        clearTimeout(finalTimer);
        clearTimeout(listenTimer);
        unsubscribeChunk();
        unsubscribeError();
        options.signal?.removeEventListener('abort', onAbort);
        void bridge.stopAudioStream(session).catch(() => undefined);
        close();
        resolve(result);
      };
      const heard = (): SttResult =>
        partial
          ? { text: partial }
          : { text: '', error: { code: 'NO_SPEECH', message: '' } };

      const close = (): void => {
        const old = socket;
        socket = null;
        streaming = false;
        if (old) {
          old.onopen = old.onmessage = old.onerror = old.onclose = null;
          // React Native reports an error if a connecting socket is closed with no handler.
          old.onerror = () => undefined;
          old.close();
        }
      };

      const lost = (): void => {
        if (settled) {
          return;
        }
        clearTimeout(connectTimer);
        close();
        if (reconnected) {
          // Better the words already heard than starting the user over.
          finish(partial ? { text: partial } : unavailable);
          return;
        }
        reconnected = true;
        // The audio is replayed, so its words will all come again.
        partial = '';
        open();
      };

      const send = (pcm: Uint8Array): void => {
        try {
          protocol.audio(pcm).forEach(frame => socket?.send(frame));
        } catch {
          lost();
        }
      };

      const startStreaming = (): void => {
        clearTimeout(connectTimer);
        if (streaming) {
          return;
        }
        streaming = true;
        buffered.forEach(send);
        if (ended) {
          protocol.closing().forEach(message => socket?.send(message));
        }
      };

      const open = (): void => {
        connectTimer = setTimeout(lost, timeouts.connectMs);
        try {
          const opened = (this.deps.connect ?? nativeSocket)(
            url,
            protocol.headers(key),
          );
          socket = opened;
          opened.binaryType = 'arraybuffer';
          opened.onopen = () => {
            protocol
              .opening(language, session)
              .forEach(message => opened.send(message));
          };
          opened.onmessage = event => onMessage(event.data as WireData);
          opened.onerror = lost;
          opened.onclose = lost;
        } catch {
          // Never log the error itself: it can contain the URL, and so the key.
          logger.info('Vexyl connection could not be opened');
          lost();
        }
      };

      const onMessage = (data: WireData): void => {
        let message;
        try {
          message = protocol.parse(data);
        } catch {
          logger.info('Vexyl sent something unreadable');
          return;
        }
        switch (message.type) {
          case 'ready':
            startStreaming();
            break;
          case 'segment':
            // Finished as far as the server is concerned, but the user may only have
            // paused. Awaaz's own gate decides when they have stopped.
            partial = `${partial} ${message.text}`.trim();
            if (message.text) {
              options.onPartial?.(partial);
            }
            break;
          case 'end':
            finish(heard());
            break;
          case 'error':
            finish(partial ? { text: partial } : unavailable);
            break;
          default:
        }
      };

      const endOfSpeech = (): void => {
        if (ended) {
          return;
        }
        ended = true;
        options.onEndOfSpeech?.();
        void bridge.stopAudioStream(session).catch(() => undefined);
        if (streaming) {
          protocol.closing().forEach(message => socket?.send(message));
        }
        finalTimer = setTimeout(
          () => finish(partial ? { text: partial } : unavailable),
          timeouts.finalMs,
        );
      };

      const onAbort = (): void =>
        finish({ text: '', error: { code: 'CLIENT', message: 'Stopped.' } });

      const unsubscribeChunk = audio.onChunk(event => {
        if (event.session !== session || ended) {
          return;
        }
        const pcm = decodeBase64(event.data);
        if (bufferedBytes === 0) {
          options.onReady?.();
        }
        buffered.push(pcm);
        bufferedBytes += pcm.length;
        while (bufferedBytes > MAX_BUFFERED_BYTES && buffered.length > 1) {
          bufferedBytes -= buffered[0]?.length ?? 0;
          buffered = buffered.slice(1);
        }
        if (streaming) {
          send(pcm);
        }
        const state = gate.push(pcm);
        if (state === 'ended') {
          endOfSpeech();
        } else if (state === 'nothing') {
          finish(heard());
        }
      });
      const unsubscribeError = audio.onError(event => {
        if (event.session === session) {
          finish({ text: '', error: { code: event.code, message: '' } });
        }
      });
      const listenTimer = setTimeout(() => finish(heard()), timeouts.listenMs);

      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });
      bridge
        .startAudioStream(session, options.inCall ?? false)
        .catch(() =>
          finish({ text: '', error: { code: 'PERMISSION', message: '' } }),
        );
      open();
    });
  }
}

/** Provided by Hermes and Node; missing from React Native's types. */
declare function atob(data: string): string;

export function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
