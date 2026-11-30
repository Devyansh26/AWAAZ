/**
 * Everything specific to VEXYL-STT's wire format, and nothing else.
 *
 * Taken from the owner's LiveKit plugin and checked against the server's source
 * (github.com/vexyl-ai/vexyl-stt, vexyl_stt_server.py):
 *
 *  - The server says `ready` on connecting; the client sends `start`, then raw PCM.
 *  - It sends a `final` after each 0.6 s pause, so one sentence can arrive in several. Nothing
 *    is sent for a pause in which it recognised no words.
 *  - `stop` flushes what is left (perhaps one more `final`) and is answered by `stopped`.
 *  - `lang` in `final` repeats the language that was asked for. It is not a detection.
 *  - An unknown language silently becomes Malayalam, so only known ones may be sent.
 *  - Its pause detector counts frames as 100 ms each, whatever their size.
 */

export type WireData = string | ArrayBuffer;

export type ServerMessage =
  /** The server is ready for audio. */
  | { readonly type: 'ready' }
  /** Part of the transcript, finished; more may follow. */
  | { readonly type: 'segment'; readonly text: string }
  /** Everything has been transcribed. */
  | { readonly type: 'end' }
  /** The server refused or failed. The reason is not shown to the user. */
  | { readonly type: 'error' }
  /** Anything that does not matter here: keep-alives, metadata. */
  | { readonly type: 'ignore' };

export interface SttProtocol {
  /** The address to connect to, or null when it is missing or unsafe. */
  url(address: string): string | null;
  /** Handshake headers. The key is optional: the server may run without one. */
  headers(key: string): Record<string, string>;
  /** The server's name for a locale. Languages it lacks are heard as the nearest it has. */
  languageCode(locale: string): string;
  /** Sent once connected, before any audio. */
  opening(language: string, session: number): readonly WireData[];
  /** Splits PCM into messages. */
  audio(pcm: Uint8Array): readonly ArrayBuffer[];
  /** Sent when the user has stopped speaking. */
  closing(): readonly WireData[];
  /** Understands one message from the server. */
  parse(data: WireData): ServerMessage;
}

/** Every code the server accepts. English is not among them. */
export const VEXYL_LANGUAGES: readonly string[] = [
  'ml-IN',
  'hi-IN',
  'ta-IN',
  'te-IN',
  'kn-IN',
  'bn-IN',
  'gu-IN',
  'mr-IN',
  'pa-IN',
  'or-IN',
  'as-IN',
  'ur-IN',
  'sa-IN',
  'ne-IN',
];

/** 100 ms of 16 kHz 16-bit mono: the frame size the server's timing assumes. */
const FRAME_BYTES = 3_200;

/** Addresses that never leave the phone, the cable or the local network. */
const PRIVATE_HOST =
  /^(localhost|127(\.\d{1,3}){3}|10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|[a-z0-9-]+\.local)$/i;

export const vexylProtocol: SttProtocol = {
  url(address) {
    const match = /^(wss?):\/\/([^\s/:?#@]+)(:\d+)?(\/[^\s?#]*)?$/i.exec(
      address.trim(),
    );
    if (!match) {
      return null;
    }
    const [, scheme, host] = match;
    // The server speaks plain ws://. Voice must not cross the internet that way.
    return scheme?.toLowerCase() === 'wss' || PRIVATE_HOST.test(host ?? '')
      ? address.trim()
      : null;
  },

  headers(key): Record<string, string> {
    return key ? { 'X-API-Key': key } : {};
  },

  languageCode: locale => (VEXYL_LANGUAGES.includes(locale) ? locale : 'hi-IN'),

  opening: (language, session) => [
    JSON.stringify({
      type: 'start',
      lang: language,
      session_id: `awaaz-${session}`,
    }),
  ],

  audio(pcm) {
    const frames: ArrayBuffer[] = [];
    // Whole samples only: an odd byte count ends the server's connection.
    const end = pcm.length - (pcm.length % 2);
    for (let at = 0; at < end; at += FRAME_BYTES) {
      const frame = pcm.slice(at, Math.min(at + FRAME_BYTES, end));
      frames.push(frame.buffer as ArrayBuffer);
    }
    return frames;
  },

  closing: () => [JSON.stringify({ type: 'stop' })],

  parse(data) {
    if (typeof data !== 'string') {
      return { type: 'ignore' };
    }
    const message = JSON.parse(data) as { type?: unknown; text?: unknown };
    switch (message.type) {
      case 'ready':
        return { type: 'ready' };
      case 'final':
        return {
          type: 'segment',
          text: typeof message.text === 'string' ? message.text.trim() : '',
        };
      case 'stopped':
        return { type: 'end' };
      case 'error':
        return { type: 'error' };
      default:
        return { type: 'ignore' };
    }
  },
};
