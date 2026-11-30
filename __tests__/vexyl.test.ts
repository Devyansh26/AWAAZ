import {
  VexylSttEngine,
  type SocketLike,
} from '../src/stt/vexyl/VexylSttEngine';
import { SpeechGate } from '../src/stt/vexyl/SpeechGate';
import { vexylProtocol } from '../src/stt/vexyl/protocol';
import { FallbackSttEngine, type SttEngine } from '../src/stt/SttEngine';
import { FakeNativeBridge } from './fakes/FakeNativeBridge';

jest.mock('../src/native/AwaazNative', () => ({ AwaazNative: {} }));

/**
 * The streaming engine against a real WebSocket server.
 *
 * The server follows the documented behaviour of vexyl_stt_server.py; it is not that server.
 */
interface Connection {
  send(data: string): void;
  terminate(): void;
  on(
    event: 'message',
    handler: (data: string | { length: number }) => void,
  ): void;
}
interface Server {
  on(
    event: 'connection',
    handler: (
      socket: Connection,
      request: { headers: Record<string, string> },
    ) => void,
  ): void;
  once(event: 'listening', handler: () => void): void;
  address(): { port: number };
  close(done: () => void): void;
  clients: Set<Connection>;
}
const WS = jest.requireActual('ws') as {
  new (url: string, options: object): SocketLike;
  Server: new (options: { port: number }) => Server;
};

let server: Server;
let port: number;

beforeEach(async () => {
  server = new WS.Server({ port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  port = server.address().port;
});

afterEach(async () => {
  server.clients.forEach(client => client.terminate());
  await new Promise<void>(resolve => server.close(() => resolve()));
});

/**
 * Behaves as vexyl_stt_server.py does: `ready` on connecting, audio before `start` dropped, a
 * `final` when told to, and on `stop` a last `final` if there is one, then `stopped`.
 */
interface Behaviour {
  /** Text for the `final` sent on stop. Empty sends none, as the server does. */
  flush?: string;
  /** Called for each audio frame, with its number. */
  onFrame?: (socket: Connection, count: number) => void;
  ready?: boolean;
}
const seen = {
  frames: [] as number[],
  starts: [] as { lang: string; session_id: string }[],
  key: undefined as string | undefined,
  early: 0,
};

const final = (socket: Connection, text: string, lang = 'hi-IN') =>
  socket.send(
    JSON.stringify({
      type: 'final',
      text,
      lang,
      duration: 1.2,
      latency_ms: 90,
    }),
  );

function serve(behaviour: Behaviour = {}): void {
  seen.frames = [];
  seen.starts = [];
  seen.early = 0;
  server.on('connection', (socket, request) => {
    let started = false;
    let count = 0;
    seen.key = request.headers['x-api-key'];
    socket.on('message', data => {
      if (isAudio(data)) {
        if (!started) {
          seen.early++;
          return;
        }
        seen.frames.push(data.length);
        behaviour.onFrame?.(socket, ++count);
        return;
      }
      const message = JSON.parse(String(data));
      if (message.type === 'start') {
        started = true;
        seen.starts.push(message);
        socket.send(JSON.stringify({ type: 'started', lang: message.lang }));
      } else if (message.type === 'stop') {
        if (behaviour.flush) {
          final(socket, behaviour.flush);
        }
        socket.send(JSON.stringify({ type: 'stopped' }));
      }
    });
    if (behaviour.ready !== false) {
      socket.send(
        JSON.stringify({ type: 'ready', model: 'indic-conformer-600m' }),
      );
    }
  });
}

const CHUNK = 3200;

/** ws delivers text as strings and everything else as bytes. */
const isAudio = (
  data: string | { length: number },
): data is { length: number } => typeof data !== 'string';

/** 100 ms of tone or silence, as the native side would send it. */
function pcm(loud: boolean): Uint8Array {
  const samples = new Int16Array(CHUNK / 2);
  samples.forEach((_, i) => {
    samples[i] = loud ? (i % 2 === 0 ? 6000 : -6000) : 20;
  });
  return new Uint8Array(samples.buffer);
}

declare function btoa(data: string): string;

const chunk = (loud: boolean): string =>
  btoa(Array.from(pcm(loud), byte => String.fromCharCode(byte)).join(''));

function engine(
  address = `ws://127.0.0.1:${port}`,
  timeouts: Record<string, number> = {},
  key = 'test-key',
) {
  const bridge = new FakeNativeBridge();
  type Handler<T> = (event: T) => void;
  let onChunk: Handler<{ session: number; data: string }> = () => undefined;
  let onError: Handler<{
    session: number;
    code: 'AUDIO' | 'CALL_SILENT';
  }> = () => undefined;
  const session = () =>
    (bridge.callsTo('startAudioStream').at(-1)?.[0] as number) ?? 0;
  const stt = new VexylSttEngine({
    bridge,
    protocol: vexylProtocol,
    address,
    key,
    connect: (url, headers) => new WS(url, { headers }),
    audio: {
      onChunk: handler => {
        onChunk = handler;
        return () => (onChunk = () => undefined);
      },
      onError: handler => {
        onError = handler;
        return () => (onError = () => undefined);
      },
    },
    timeouts: { connectMs: 500, finalMs: 500, listenMs: 5_000, ...timeouts },
  });
  return {
    stt,
    bridge,
    speak: (loud: boolean, count: number, id = session()) => {
      for (let i = 0; i < count; i++) {
        onChunk({ session: id, data: chunk(loud) });
      }
    },
    micFails: () => onError({ session: session(), code: 'CALL_SILENT' }),
  };
}

it('streams audio and returns what the server made of it', async () => {
  serve({ flush: 'टॉर्च ऑन करो' });
  const { stt, speak, bridge } = engine();
  const ready = jest.fn();
  const ended = jest.fn();

  const result = stt.listen({
    locale: 'hi-IN',
    onReady: ready,
    onEndOfSpeech: ended,
  });
  // Spoken before the handshake is done: the first word must not be lost.
  speak(true, 4);
  speak(false, 10);

  expect(await result).toEqual({ text: 'टॉर्च ऑन करो' });
  expect(seen.key).toBe('test-key');
  expect(seen.starts[0]).toMatchObject({ type: 'start', lang: 'hi-IN' });
  // The server drops audio that arrives before `start`.
  expect(seen.early).toBe(0);
  // Four loud and eight quiet: 800 ms of silence ends it and the rest is not sent.
  expect(seen.frames).toEqual(Array(12).fill(CHUNK));
  expect(ready).toHaveBeenCalledTimes(1);
  expect(ended).toHaveBeenCalledTimes(1);
  expect(bridge.callsTo('stopAudioStream').length).toBeGreaterThan(0);
});

it('joins the parts of a sentence spoken with pauses', async () => {
  // The server ends a segment after 0.6 s; someone thinking pauses longer than that.
  serve({
    flush: 'main der se aaunga',
    onFrame: (socket, count) => {
      if (count === 3) {
        final(socket, 'Rahul ko bolo');
      }
    },
  });
  const { stt, speak } = engine();
  const partials: string[] = [];
  const result = stt.listen({
    locale: 'hi-IN',
    onPartial: text => partials.push(text),
  });
  speak(true, 6);
  speak(false, 9);

  expect((await result).text).toBe('Rahul ko bolo main der se aaunga');
  expect(partials[0]).toBe('Rahul ko bolo');
});

it('treats silence as silence when the server recognises nothing', async () => {
  serve();
  const { stt, speak } = engine();
  const result = stt.listen({ locale: 'hi-IN' });
  speak(true, 4);
  speak(false, 9);
  expect((await result).error?.code).toBe('NO_SPEECH');
});

it('reconnects once, replays the audio, and does not repeat the words', async () => {
  let connections = 0;
  serve({
    flush: 'haan',
    onFrame: (socket, count) => {
      if (count === 1) {
        connections++;
      }
      if (connections === 1 && count === 2) {
        final(socket, 'haan');
        socket.terminate();
      }
    },
  });
  const { stt, speak } = engine();
  const result = stt.listen({ locale: 'hi-IN' });
  speak(true, 4);
  speak(false, 9);

  expect((await result).text).toBe('haan');
  expect(seen.starts).toHaveLength(2);
});

it('reports itself unavailable when the server cannot be reached', async () => {
  const { stt } = engine('ws://127.0.0.1:1');
  expect((await stt.listen({ locale: 'hi-IN' })).error?.code).toBe('ENGINE');
});

it('reports itself unavailable when the server never becomes ready', async () => {
  serve({ ready: false });
  const { stt } = engine(undefined, { connectMs: 60 });
  expect((await stt.listen({ locale: 'hi-IN' })).error?.code).toBe('ENGINE');
});

it('keeps the words heard when `stopped` never comes', async () => {
  server.on('connection', socket => {
    socket.send(JSON.stringify({ type: 'ready' }));
    socket.on('message', data => {
      if (isAudio(data)) {
        return;
      }
      if (JSON.parse(String(data)).type === 'stop') {
        final(socket, 'torch on');
      }
    });
  });
  const { stt, speak } = engine(undefined, { finalMs: 150 });
  const result = stt.listen({ locale: 'hi-IN' });
  speak(true, 4);
  speak(false, 9);
  expect(await result).toEqual({ text: 'torch on' });
});

it('survives a message it cannot read', async () => {
  serve({
    flush: 'ok',
    onFrame: (socket, count) => {
      if (count === 1) {
        socket.send('not json');
      }
    },
  });
  const { stt, speak } = engine();
  const result = stt.listen({ locale: 'hi-IN' });
  speak(true, 4);
  speak(false, 9);
  expect((await result).text).toBe('ok');
});

it('works without a key', async () => {
  serve({ flush: 'ok' });
  const { stt, speak } = engine(undefined, {}, '');
  const result = stt.listen({ locale: 'hi-IN' });
  speak(true, 4);
  speak(false, 9);
  expect((await result).text).toBe('ok');
  expect(seen.key).toBeUndefined();
});

it.each([
  ['pa-IN', 'pa-IN'],
  ['ta-IN', 'ta-IN'],
  // Anything it does not know, it would silently hear as Malayalam.
  ['en-IN', 'hi-IN'],
  ['fr-FR', 'hi-IN'],
])('asks for a language the server has: %s -> %s', async (locale, sent) => {
  serve({ flush: 'ok' });
  const { stt, speak } = engine();
  const result = stt.listen({ locale });
  speak(true, 4);
  speak(false, 9);
  await result;
  expect(seen.starts[0]?.lang).toBe(sent);
});

it('does not take the echoed language for a detected one', async () => {
  serve({ flush: 'hello' });
  const { stt, speak } = engine();
  const result = stt.listen({ locale: 'hi-IN' });
  speak(true, 4);
  speak(false, 9);
  expect((await result).detected).toBeUndefined();
});

describe('the protocol', () => {
  it.each([
    ['ws://127.0.0.1:8091', true],
    ['ws://localhost:8091', true],
    ['ws://192.168.1.20:8091', true],
    ['ws://10.0.0.5:8080/', true],
    ['ws://mylaptop.local:8091', true],
    ['wss://stt.example.com', true],
    ['wss://stt.example.com/path', true],
    ['ws://stt.example.com', false],
    ['ws://8.8.8.8:8091', false],
    ['ws://172.32.0.1:8091', false],
    ['ws://127.0.0.1.example.com:8091', false],
    ['ws://user:pass@192.168.1.2:8091', false],
    ['http://127.0.0.1:8091', false],
    ['', false],
  ])('%s is usable: %s', (address, usable) => {
    expect(vexylProtocol.url(address) !== null).toBe(usable);
  });

  it('splits audio into the 100 ms frames the server counts by', () => {
    expect(
      vexylProtocol.audio(new Uint8Array(8_000)).map(f => f.byteLength),
    ).toEqual([3_200, 3_200, 1_600]);
  });

  it('never sends an odd number of bytes, which would end the connection', () => {
    expect(
      vexylProtocol.audio(new Uint8Array(3_201)).map(f => f.byteLength),
    ).toEqual([3_200]);
  });
});

it('stops at once, and releases the microphone', async () => {
  const stop = new AbortController();
  const { stt, bridge } = engine();
  const result = stt.listen({ locale: 'hi-IN', signal: stop.signal });
  stop.abort();
  expect((await result).error?.code).toBe('CLIENT');
  expect(bridge.callsTo('stopAudioStream').length).toBeGreaterThan(0);
});

it('records for itself during a call, and says when the call has the microphone', async () => {
  const { stt, bridge, micFails } = engine();
  const result = stt.listen({ locale: 'hi-IN', inCall: true });
  expect(bridge.callsTo('startAudioStream')[0]?.[1]).toBe(true);
  micFails();
  // Not ENGINE: Android's recogniser would be just as silenced.
  expect((await result).error?.code).toBe('CALL_SILENT');
});

it('ignores audio from another session', async () => {
  const { stt, speak } = engine(undefined, { listenMs: 150 });
  const onReady = jest.fn();
  const result = stt.listen({ locale: 'hi-IN', onReady });
  speak(true, 3, 999_999);
  await result;
  expect(onReady).not.toHaveBeenCalled();
});

describe('falling back', () => {
  const says = (name: string, code?: 'ENGINE' | 'NO_SPEECH'): SttEngine => ({
    name,
    listen: jest.fn(async () =>
      code ? { text: '', error: { code, message: '' } } : { text: name },
    ),
  });

  it('switches engines mid-run and stays switched', async () => {
    const primary = says('vexyl', 'ENGINE');
    const onFallback = jest.fn();
    const both = new FallbackSttEngine(primary, says('android'), onFallback);

    expect((await both.listen({ locale: 'hi-IN' })).text).toBe('android');
    await both.listen({ locale: 'hi-IN' });

    expect(primary.listen).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it('does not treat silence as a broken engine', async () => {
    const backup = says('android');
    const both = new FallbackSttEngine(says('vexyl', 'NO_SPEECH'), backup);
    await both.listen({ locale: 'hi-IN' });
    expect(backup.listen).not.toHaveBeenCalled();
  });
});

describe('SpeechGate', () => {
  const push = (gate: SpeechGate, loud: boolean, count: number) => {
    let state = 'open';
    for (let i = 0; i < count; i++) {
      state = gate.push(pcm(loud));
    }
    return state;
  };

  it('ends after speech and a pause, not during a short one', () => {
    const gate = new SpeechGate();
    push(gate, true, 5);
    expect(push(gate, false, 5)).toBe('open');
    push(gate, true, 2);
    expect(push(gate, false, 8)).toBe('ended');
  });

  it('does not end before anyone has spoken', () => {
    expect(push(new SpeechGate(), false, 30)).toBe('open');
  });

  it('gives up when nobody speaks', () => {
    expect(push(new SpeechGate(), false, 80)).toBe('nothing');
  });
});
