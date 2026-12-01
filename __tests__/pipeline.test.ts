import { DeviceEventEmitter } from 'react-native';
import { isPipelineActive, runPipeline } from '../src/agent/runPipeline';
import { messagesFor } from '../src/agent/messages';
import {
  AZURE_API_KEY_SECRET,
  DEFAULT_SETTINGS,
  usesProxy,
} from '../src/data/AgentConfig';
import { saveSettings } from '../src/data/settingsStore';
import type { FakeNativeBridge } from './fakes/FakeNativeBridge';
import { node } from './fakes/FakeNativeBridge';

/** The run from trigger to teardown, with the phone, recogniser and network faked. */

jest.mock('../src/native/AwaazNative', () => {
  const { FakeNativeBridge: Fake } = jest.requireActual(
    './fakes/FakeNativeBridge',
  );
  return { AwaazNative: new Fake() };
});

jest.mock('../src/agent/language', () => ({
  ...jest.requireActual('../src/agent/language'),
  // Otherwise the test machine's own locale would decide.
  deviceLanguage: () => 'hi',
}));

const phone: FakeNativeBridge = jest.requireMock(
  '../src/native/AwaazNative',
).AwaazNative;
const spoken = () => phone.callsTo('speak').map(args => args[0]);
const emit = (event: string, payload: object) =>
  DeviceEventEmitter.emit(`awaaz:${event}`, payload);

/** Answers each listening session in turn, like a person would. */
function hear(
  ...answers: (string | { code: string } | { partial: string })[]
): void {
  phone.startListening = async (locale, _offline, session, inCall) => {
    phone.calls.push({
      method: 'startListening',
      args: [locale, inCall, phone.call.muted],
    });
    const next = answers.shift();
    if (next !== undefined) {
      setTimeout(() => {
        if (typeof next === 'string') {
          emit('sttFinal', { session, text: next });
        } else if ('partial' in next) {
          emit('sttPartial', { session, text: next.partial });
        } else {
          emit('sttError', { session, ...next, message: '' });
        }
      }, 1);
    }
    return true;
  };
}

function model(...calls: [string, object][]): jest.Mock {
  const fetchMock = jest.fn(async () => {
    const [name, args] = (calls.length > 1 ? calls.shift() : calls[0])!;
    const body = JSON.stringify({
      choices: [
        {
          message: {
            tool_calls: [
              { function: { name, arguments: JSON.stringify(args) } },
            ],
          },
        },
      ],
    });
    return { ok: true, status: 200, text: async () => body };
  });
  (globalThis as { fetch: unknown }).fetch = fetchMock;
  return fetchMock;
}

beforeEach(async () => {
  phone.calls.length = 0;
  phone.missingVoices = [];
  phone.call = { active: false, canMute: true, muted: false };
  phone.actionResults = {};
  phone.status = { ...phone.status, deviceLocked: false };
  phone.screens = [{ nodes: [node(1, { text: 'Send', clickable: true })] }];
  saveSettings({ ...DEFAULT_SETTINGS, voiceStop: false });
  await phone.setSecret(AZURE_API_KEY_SECRET, 'k');
  hear();
});

afterEach(() => {
  // Whatever happened, nothing may be left running or drawn over other apps.
  expect(phone.callsTo('stopPipelineService').length).toBeGreaterThan(0);
  expect(phone.callsTo('overlayHide').length).toBeGreaterThan(0);
  expect(isPipelineActive()).toBe(false);
});

const plan = (language: string, extra: object = {}): [string, object] => [
  'submit_plan',
  {
    detectedLanguage: language,
    replyLanguage: language,
    intentEnglish: 'Do it',
    subGoals: [{ id: 1, goal: 'Do it', ...extra }],
  },
];

/**
 * Whether this build carries an Awaaz server, which decides what "no key" means.
 *
 * With one compiled in (the shipping configuration) the phone is *supposed* to hold no
 * Azure key, so a missing key must not stop a run. With the constant emptied, the phone
 * is calling Azure itself and a missing key is the whole problem. Both are real builds,
 * so both are covered rather than one being assumed.
 */
const hasServer = usesProxy(DEFAULT_SETTINGS);

(hasServer ? it : it.skip)(
  'runs with no API key on the phone, because the server holds it',
  async () => {
    await phone.deleteSecret(AZURE_API_KEY_SECRET);
    const fetchMock = model(plan('hi'), ['finish', { summary: 'Ho gaya' }]);

    const run = await runPipeline({ source: 'text', task: 'kuch karo' });

    expect(run.message).not.toBe(messagesFor('hi').noKey);
    expect(fetchMock).toHaveBeenCalled();
  },
);

(hasServer ? it.skip : it)(
  'speaks a plain sentence when there is no key, and calls nothing',
  async () => {
    await phone.deleteSecret(AZURE_API_KEY_SECRET);
    const fetchMock = model(plan('hi'));

    const run = await runPipeline({ source: 'text', task: 'kuch karo' });

    expect(run.message).toBe(messagesFor('hi').noKey);
    expect(spoken()).toEqual([messagesFor('hi').noKey]);
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it('asks for the phone to be unlocked', async () => {
  phone.status = { ...phone.status, deviceLocked: true };
  expect((await runPipeline({ source: 'volume' })).message).toBe(
    messagesFor('hi').locked,
  );
});

it('shows the overlay before starting the service', async () => {
  model(plan('hi'), ['finish', { summary: 'ho gaya' }]);
  await runPipeline({ source: 'text', task: 'karo' });

  const order = phone.calls.map(c => c.method);
  expect(order.indexOf('overlayShow')).toBeLessThan(
    order.indexOf('startPipelineService'),
  );
});

it('runs a typed task and speaks the result in the user’s language', async () => {
  model(plan('pa'), ['finish', { summary: 'ਹੋ ਗਿਆ' }]);

  const run = await runPipeline({ source: 'text', task: 'ਕਰੋ' });

  expect(run.outcome).toBe('finished');
  expect(phone.callsTo('speak').at(-1)).toEqual(['ਹੋ ਗਿਆ', 'pa-IN']);
});

it('says so and switches to Hindi when there is no Punjabi voice', async () => {
  phone.missingVoices = ['pa-IN'];
  model(plan('pa'), ['finish', { summary: 'हो गया' }]);

  const run = await runPipeline({ source: 'text', task: 'ਕਰੋ' });

  expect(spoken()[0]).toBe(messagesFor('hi').noVoice);
  expect(phone.callsTo('speak').at(-1)).toEqual(['हो गया', 'hi-IN']);
  expect(run.voice).toContainEqual({
    heard: '',
    meaning: 'no pa voice on this phone; replying in hi',
  });
});

it('falls back to English when there is no Hindi voice either', async () => {
  phone.missingVoices = ['ta-IN', 'hi-IN'];
  model(plan('ta'), ['finish', { summary: 'Done' }]);

  const run = await runPipeline({ source: 'text', task: 'செய்' });

  expect(run.language).toBe('en');
  expect(phone.callsTo('speak').at(-1)).toEqual(['Done', 'en-IN']);
});

describe('hearing any language', () => {
  const locales = () => phone.callsTo('startListening').map(a => a[0]);

  it('starts in Hindi and is done when that is good enough', async () => {
    hear('torch on karo');
    model(plan('hinglish'), ['finish', { summary: 'ok' }]);
    await runPipeline({ source: 'volume' });
    expect(locales()).toEqual(['hi-IN']);
  });

  it('tries another locale once when nothing was heard', async () => {
    hear({ code: 'NO_SPEECH' }, 'turn on the torch');
    model(plan('en'), ['finish', { summary: 'ok' }]);
    const run = await runPipeline({ source: 'volume' });
    expect(run.task).toBe('turn on the torch');
    expect(locales()).toEqual(['hi-IN', 'en-IN']);
  });

  it('gives up after two, in plain words', async () => {
    hear({ code: 'NO_SPEECH' }, { code: 'NO_SPEECH' }, 'too late');
    const run = await runPipeline({ source: 'volume' });
    expect(run.outcome).toBe('cancelled');
    expect(locales()).toHaveLength(2);
  });

  it('retries a low-confidence answer in the language the recogniser detected', async () => {
    const answers = [
      { text: 'kuch aur', confidence: 0.2, locale: 'pa-IN' },
      { text: 'ਟਾਰਚ ਚਲਾਓ', confidence: 0.9, locale: 'pa-IN' },
    ];
    phone.startListening = async (locale, _o, session, _c, detect) => {
      phone.calls.push({ method: 'startListening', args: [locale, detect] });
      const { locale: heard, ...final } = answers.shift()!;
      setTimeout(() => {
        emit('sttLanguage', { session, locale: heard });
        emit('sttFinal', { session, ...final });
      }, 1);
      return true;
    };
    const fetchMock = model(plan('pa'), ['finish', { summary: 'ਹੋ ਗਿਆ' }]);

    const run = await runPipeline({ source: 'volume' });

    expect(run.task).toBe('ਟਾਰਚ ਚਲਾਓ');
    expect(phone.callsTo('startListening')).toEqual([
      ['hi-IN', true],
      ['pa-IN', true],
    ]);
    const sent = fetchMock.mock.calls[0] as unknown as [
      string,
      { body: string },
    ];
    expect(sent[1].body).toContain('pa-IN');
  });

  it('keeps the surer of two answers', async () => {
    const answers = [
      { text: 'pehla', confidence: 0.35 },
      { text: 'doosra', confidence: 0.1 },
    ];
    phone.startListening = async (_l, _o, session) => {
      setTimeout(() => emit('sttFinal', { session, ...answers.shift() }), 1);
      return true;
    };
    model(plan('hinglish'), ['finish', { summary: 'ok' }]);
    expect((await runPipeline({ source: 'volume' })).task).toBe('pehla');
  });

  it('an unreported confidence is not a low one', async () => {
    phone.startListening = async (locale, _o, session) => {
      phone.calls.push({ method: 'startListening', args: [locale] });
      setTimeout(
        () => emit('sttFinal', { session, text: 'karo', confidence: -1 }),
        1,
      );
      return true;
    };
    model(plan('hinglish'), ['finish', { summary: 'ok' }]);
    await runPipeline({ source: 'volume' });
    expect(locales()).toEqual(['hi-IN']);
  });

  it('listens for the confirmation in the language spoken, or Hindi if it cannot', async () => {
    // Unclear the first time, so it listens twice: the missing locale is tried only once.
    hear('ਰਾਹੁਲ ਨੂੰ ਭੇਜੋ', { code: 'LANGUAGE' }, 'kya', 'haan');
    model(plan('pa', { sensitive: true }), [
      'stage_action',
      { description: 'ਰਾਹੁਲ', howToCommit: 'Send', nodeId: 1 },
    ]);
    await runPipeline({ source: 'volume' });
    expect(locales()).toEqual(['hi-IN', 'pa-IN', 'hi-IN', 'hi-IN']);
    expect(phone.callsTo('click')).toHaveLength(1);
  });

  it('follows the user from one run to the next, with no setting', async () => {
    const replies: [string, string, string][] = [
      ['यूट्यूब खोलो', 'hi', 'हो गया'],
      ['open YouTube', 'en', 'Opened it.'],
      ['ਯੂਟਿਊਬ ਖੋਲ੍ਹੋ', 'pa', 'ਹੋ ਗਿਆ'],
      ['YouTube kholo', 'hinglish', 'ho gaya'],
    ];
    const results: unknown[] = [];
    for (const [said, language, reply] of replies) {
      phone.calls.length = 0;
      hear(said);
      model(plan(language), ['finish', { summary: reply }]);
      const run = await runPipeline({ source: 'volume' });
      results.push([run.language, phone.callsTo('speak').at(-1)?.[1]]);
      // Every run starts listening at the same place, whatever the last one spoke.
      expect(locales()[0]).toBe('hi-IN');
    }
    expect(results).toEqual([
      ['hi', 'hi-IN'],
      ['en', 'en-IN'],
      ['pa', 'pa-IN'],
      ['hinglish', 'hi-IN'],
    ]);
  }, 20_000);

  it('believes the planner over the script', async () => {
    // What a Hindi recogniser makes of "open YouTube".
    hear('ओपन यूट्यूब');
    model(plan('en'), ['finish', { summary: 'Opened it.' }]);
    const run = await runPipeline({ source: 'volume' });
    expect(run.language).toBe('en');
    expect(phone.callsTo('speak').at(-1)).toEqual(['Opened it.', 'en-IN']);
  });
});

const stage: [string, object] = [
  'stage_action',
  { description: 'Rahul ko bhejna hai', howToCommit: 'Send', nodeId: 1 },
];

it.each([
  ['haan', 1],
  ['nahi', 0],
  ['ruko', 0],
])(
  'a spoken "%s" to the confirmation taps Send %i times',
  async (answer, taps) => {
    hear(answer);
    model(plan('hinglish', { sensitive: true }), stage);

    await runPipeline({ source: 'text', task: 'bhejo' });

    expect(phone.callsTo('overlayShowConfirmation')).toHaveLength(1);
    expect(phone.callsTo('click')).toHaveLength(taps);
  },
);

it('Stop during the confirmation ends the run at once, with nothing sent', async () => {
  model(plan('hi', { sensitive: true }), stage);
  const show = jest
    .spyOn(phone, 'overlayShowConfirmation')
    .mockImplementation(async () => {
      emit('stopRequested', { source: 'overlay' });
      return true;
    });

  const run = await runPipeline({ source: 'text', task: 'bhejo' });
  show.mockRestore();

  expect(run.outcome).toBe('cancelled');
  expect(phone.callsTo('click')).toEqual([]);
});

it('a spoken ruko while working stops the run', async () => {
  saveSettings(DEFAULT_SETTINGS);
  hear('kaam karo', 'ruko');
  model(plan('hi'), ['wait', { ms: 1000 }]);
  const wait = jest
    .spyOn(phone, 'wait')
    .mockImplementation(
      () =>
        new Promise(r =>
          setTimeout(() => r({ success: true, message: '' }), 50),
        ),
    );

  const run = await runPipeline({ source: 'volume' });
  wait.mockRestore();

  expect(run.outcome).toBe('cancelled');
});

describe('during a call', () => {
  const inCall = (muted = false) => {
    phone.call = { active: true, canMute: true, muted };
  };

  it('"cut the call" needs no model, no key and no unlocked phone', async () => {
    inCall();
    await phone.deleteSecret(AZURE_API_KEY_SECRET);
    phone.status = { ...phone.status, deviceLocked: true };
    const fetchMock = model(plan('hi'));
    hear('cut the call');

    const run = await runPipeline({ source: 'volume' });

    // Answered in the language it was said in.
    expect(run.message).toBe(messagesFor('en').callEnded);
    expect(phone.callsTo('callAction')).toEqual([['end']]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says nothing aloud until the command has been taken, and mutes first', async () => {
    inCall();
    hear('speaker on');
    await runPipeline({ source: 'volume' });

    const order = phone.calls.map(c => c.method);
    expect(order.indexOf('speak')).toBeGreaterThan(
      order.indexOf('startListening'),
    );
    // Arguments: locale, inCall, whether the call was muted at that moment.
    expect(phone.callsTo('startListening')[0]).toEqual(['hi-IN', true, true]);
  });

  it.each([[false], [true]])(
    'puts the microphone back as it was (muted: %s)',
    async muted => {
      inCall(muted);
      hear('volume badhao');
      await runPipeline({ source: 'volume' });
      expect(phone.call.muted).toBe(muted);
    },
  );

  it('restores the microphone when the run is stopped or the recogniser throws', async () => {
    inCall();
    phone.startListening = async () => {
      emit('stopRequested', { source: 'keys' });
      throw new Error('broken');
    };
    expect((await runPipeline({ source: 'volume' })).outcome).toBe('cancelled');
    expect(phone.call.muted).toBe(false);
  });

  it('gives the microphone back before the work starts, not when it ends', async () => {
    inCall();
    hear('torch on karo');
    const answer = model(plan('hi'), ['finish', { summary: 'ok' }]);
    const mutedDuringWork: boolean[] = [];
    (globalThis as { fetch: unknown }).fetch = () => {
      mutedDuringWork.push(phone.call.muted);
      return answer();
    };
    await runPipeline({ source: 'volume' });
    expect(mutedDuringWork).toEqual([false, false]);
  });

  it('"mute" leaves the user muted, because they asked', async () => {
    inCall();
    hear('mute');
    await runPipeline({ source: 'volume' });
    expect(phone.call.muted).toBe(true);
  });

  it('opens no microphone when the call cannot be muted', async () => {
    inCall();
    phone.call.canMute = false;
    const listened = jest.fn();
    phone.startListening = listened;
    setTimeout(() => emit('callButton', { action: 'close' }), 30);

    const run = await runPipeline({ source: 'volume' });

    expect(listened).not.toHaveBeenCalled();
    expect(run.voice?.[0]?.meaning).toContain('case D');
  });

  it('offers buttons when every source is silenced, and says so', async () => {
    inCall();
    hear({ code: 'CALL_SILENT' });
    setTimeout(() => emit('callButton', { action: 'end' }), 30);

    const run = await runPipeline({ source: 'volume' });

    expect(spoken()[0]).toBe(messagesFor('hi').noCallVoice);
    expect(phone.callsTo('overlayShowCallControls')).toHaveLength(1);
    expect(phone.callsTo('callAction')).toEqual([['end']]);
    expect(run.message).toBe(messagesFor('hi').callEnded);
    expect(run.voice?.[0]?.meaning).toContain('case B');
  });

  it('sends anything else to the planner', async () => {
    inCall();
    hear('torch on karo');
    model(plan('hi'), ['finish', { summary: 'ok' }]);
    const run = await runPipeline({ source: 'volume' });
    expect(run.task).toBe('torch on karo');
  });
});

describe('confirmation by voice', () => {
  beforeEach(() => model(plan('hinglish', { sensitive: true }), stage));

  const confirm = () => runPipeline({ source: 'text', task: 'bhejo' });

  it('accepts "confirm"', async () => {
    hear('confirm');
    await confirm();
    expect(phone.callsTo('click')).toHaveLength(1);
  });

  it('acts on a partial when no final ever comes', async () => {
    hear({ partial: 'haan' });
    await confirm();
    expect(phone.callsTo('click')).toHaveLength(1);
  });

  it('is still listening after silence and faults', async () => {
    hear(
      { code: 'NO_SPEECH' },
      { code: 'NETWORK' },
      { code: 'NO_SPEECH' },
      { code: 'NO_SPEECH' },
      'yes',
    );
    await confirm();
    expect(phone.callsTo('click')).toHaveLength(1);
  });

  it('is not ended by a late event from an earlier session', async () => {
    phone.startListening = async (_l, _o, session) => {
      setTimeout(() => {
        emit('sttError', { session: session - 1, code: 'CLIENT', message: '' });
        emit('sttFinal', { session: session - 1, text: 'nahi' });
        emit('sttFinal', { session, text: 'haan' });
      }, 1);
      return true;
    };
    await confirm();
    expect(phone.callsTo('click')).toHaveLength(1);
  });

  it('records what was heard and what it was taken to mean', async () => {
    hear('mumble mumble', 'haan');
    const run = await confirm();
    expect(run.voice).toEqual([
      { heard: 'mumble mumble', meaning: 'confirmation: unclear' },
      { heard: 'haan', meaning: 'confirmation: yes' },
    ]);
  });
});

it('falls back to Android when Vexyl’s address is not usable', async () => {
  saveSettings({
    ...DEFAULT_SETTINGS,
    sttEngine: 'vexyl',
    vexylUrl: 'ws://example.com',
    voiceStop: false,
  });
  hear('torch on karo');
  model(plan('hi'), ['finish', { summary: 'ok' }]);

  const run = await runPipeline({ source: 'volume' });

  expect(run.task).toBe('torch on karo');
  expect(run.voice?.[0]?.meaning).toContain('Vexyl unavailable');
});

it('measures where the time went', async () => {
  phone.startListening = async (_l, _o, session) => {
    setTimeout(() => {
      emit('sttReady', { session });
      emit('sttEnd', { session });
      emit('ttsStart', { ms: 120 });
      emit('sttFinal', { session, text: 'karo' });
    }, 1);
    return true;
  };
  model(plan('hi'), ['finish', { summary: 'ok' }]);
  const run = await runPipeline({
    source: 'volume',
    triggeredAt: Date.now() - 50,
  });

  expect(run.timings?.triggerToListening).toBeGreaterThanOrEqual(50);
  expect(run.timings?.ttsToAudio).toBe(120);
  expect(run.timings?.modelCalls).toBe(2);
  expect(Object.keys(run.timings ?? {})).toEqual(
    expect.arrayContaining([
      'speechToTranscript',
      'transcriptToModel',
      'plan',
      'observe',
      'model',
    ]),
  );
});

it('shows the bubble states in order', async () => {
  hear('karo');
  model(plan('hi'), ['finish', { summary: 'ok' }]);
  await runPipeline({ source: 'volume' });

  const states = phone
    .callsTo('overlayUpdate')
    .map(args => (args[0] as { state?: string }).state);
  expect(states[0]).toBe('working');
  expect(states).toContain('listening');
  expect(states.at(-1)).toBe('done');
});
