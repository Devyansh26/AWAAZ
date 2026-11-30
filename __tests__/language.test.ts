import { AgentLoop } from '../src/agent/AgentLoop';
import { matchCallCommand } from '../src/agent/callCommands';
import {
  detectLanguage,
  englishAppName,
  isLatin,
  saysInAnyScript,
  showsName,
  transliterate,
} from '../src/agent/language';
import { messagesFor, voiceFor } from '../src/agent/messages';
import { Planner } from '../src/agent/Planner';
import { isCommitLabel } from '../src/agent/SafetyPolicy';
import type { StagedAction } from '../src/agent/types';
import { DEFAULT_SETTINGS } from '../src/data/AgentConfig';
import { loadSettings, saveSettings } from '../src/data/settingsStore';
import {
  FakeLlmClient,
  planCall,
  type ScriptedCall,
} from './fakes/FakeLlmClient';
import { node } from './fakes/FakeNativeBridge';
import { FakePhone, type FakeScreen } from './fakes/FakePhone';

const call = (
  name: string,
  args: Record<string, unknown> = {},
): ScriptedCall => ({ name, args });
const button = (id: number, text: string) =>
  node(id, { text, clickable: true });
const field = (id: number, hint: string, text?: string) =>
  node(id, {
    hint,
    editable: true,
    clickable: true,
    ...(text ? { text } : {}),
  });

describe('detecting the language', () => {
  it.each([
    ['यूट्यूब खोलो', 'hi'],
    ['मला हवामान सांगा', 'mr'],
    ['ਯੂਟਿਊਬ ਖੋਲ੍ਹੋ', 'pa'],
    ['YouTube kholo aur gaana chalao', 'hinglish'],
    ['Rahul ko bolo main der se aaunga', 'hinglish'],
    ['open YouTube and play Despacito', 'en'],
    ['what is the weather in Delhi', 'en'],
    ['do it for me please', 'en'],
    ['YouTube te bhajan chalao menu sunna hai', 'pa-latn'],
    ['mummy nu phone laao', 'pa-latn'],
    ['யூடியூப் திற', 'ta'],
    ['యూట్యూబ్ తెరువు', 'te'],
    ['ইউটিউব খোলো', 'bn'],
    ['યુટ્યુબ ખોલો', 'gu'],
    ['یوٹیوب کھولو', 'ur'],
    // Mixed: the script the sentence is mostly written in.
    ['YouTube खोलो और Despacito चलाओ', 'hi'],
    ['', 'en'],
  ])('%s -> %s', (text, code) => {
    expect(detectLanguage(text)).toBe(code);
  });
});

describe('Latin letters', () => {
  it.each([
    ['Delhi weather', true],
    ['Beyoncé 2 🎵 — live!', true],
    ['', true],
    ['दिल्ली', false],
    ['Delhi ਦਾ ਮੌਸਮ', false],
    ['موسم', false],
  ])('%s: %s', (text, latin) => {
    expect(isLatin(text)).toBe(latin);
  });

  it.each([
    ['राहुल', 'rahul'],
    ['दिल्ली', 'dilli'],
    ['ਰਾਹੁਲ', 'rahul'],
    ['ਭਜਨ', 'bhajan'],
    ['भजन', 'bhajan'],
    ['હનુમાન', 'hanuman'],
    ['२४', '24'],
  ])('%s is written %s', (text, latin) => {
    expect(transliterate(text)).toBe(latin);
  });

  it('never leaves a letter of an Indian script behind', () => {
    for (let code = 0x0900; code <= 0x0d7f; code++) {
      expect(isLatin(transliterate(String.fromCodePoint(code)))).toBe(true);
    }
  });
});

describe('names in either script', () => {
  it.each([
    ['Rahul Sharma', 'राहुल', true],
    ['राहुल शर्मा', 'Rahul', true],
    ['ਰਾਹੁਲ', 'राहुल', true],
    ['Raahul', 'राहुल', true],
    ['Mummy', 'मम्मी', true],
    ['Rohit', 'राहुल', false],
    ['Boss', 'राहुल', false],
    ['', 'राहुल', false],
    ['Rahul', '', false],
  ])('"%s" shows %s: %s', (label, name, shown) => {
    expect(showsName(label, name)).toBe(shown);
  });

  it('finds an English search term in a title written in its own script', () => {
    expect(saysInAnyScript('श्री हनुमान भजन', 'bhajan')).toBe(true);
    expect(saysInAnyScript('Hanuman Bhajan', 'bhajan')).toBe(false);
    // Too short to be sure of.
    expect(saysInAnyScript('गाना', 'gana')).toBe(false);
  });
});

it.each([
  ['यूट्यूब', 'YouTube'],
  ['ਯੂਟਿਊਬ', 'YouTube'],
  ['व्हाट्सएप', 'WhatsApp'],
  ['क्रोम', 'Chrome'],
  ['फ़ोन', 'Phone'],
  ['YouTube', 'YouTube'],
])('app %s is %s', (name, english) => {
  expect(englishAppName(name)).toBe(english);
});

describe('the planner', () => {
  const planFor = async (task: string, ...script: ScriptedCall[]) => {
    const llm = new FakeLlmClient(script);
    return { llm, plan: await new Planner(llm).plan(task) };
  };

  it.each([
    ['दिल्ली का मौसम चेक करो', 'hi', 'web_answer', 'Delhi weather'],
    ['Delhi ka mausam check karo', 'hinglish', 'web_answer', 'Delhi weather'],
    ['ਦਿੱਲੀ ਦਾ ਮੌਸਮ ਦੱਸੋ', 'pa', 'web_answer', 'Delhi weather'],
    ['what is the weather in Delhi', 'en', 'web_answer', 'Delhi weather'],
    ['कुछ कुछ होता है गाना', 'hi', 'play_media', 'Kuch Kuch Hota Hai song'],
    ['Hindi news dikhao', 'hinglish', 'play_media', 'Hindi news'],
  ])('%s', async (task, language, kind, query) => {
    const { plan, llm } = await planFor(
      task,
      planCall([{ id: 1, goal: 'Look it up', kind }], {
        language,
        searchQueryEnglish: query,
      }),
    );
    expect(plan.replyLanguage).toBe(language);
    expect(plan.subGoals[0]?.searchQueryEnglish).toBe(query);
    expect(llm.requests).toHaveLength(1);
  });

  it.each([
    ['राहुल को बोलो मैं देर से आऊँगा', 'hi', 'मैं देर से आऊँगा', 'राहुल'],
    [
      'Rahul ko bolo main der se aaunga',
      'hinglish',
      'main der se aaunga',
      'Rahul',
    ],
    ['ਰਾਹੁਲ ਨੂੰ ਕਹੋ ਮੈਂ ਦੇਰ ਨਾਲ ਆਵਾਂਗਾ', 'pa', 'ਮੈਂ ਦੇਰ ਨਾਲ ਆਵਾਂਗਾ', 'ਰਾਹੁਲ'],
    ['tell Rahul I will be late', 'en', 'I will be late', 'Rahul'],
  ])('keeps the words of "%s"', async (task, language, body, name) => {
    const { plan } = await planFor(
      task,
      planCall([{ id: 1, goal: 'Message Rahul', kind: 'message' }], {
        language,
        messageBody: body,
        contactName: name,
      }),
    );
    expect(plan.subGoals[0]).toMatchObject({
      messageBody: body,
      contactName: name,
      sensitive: true,
    });
    expect(isLatin(plan.subGoals[0]?.contactNameLatin ?? 'x')).toBe(true);
  });

  const english = planCall(
    [
      {
        id: 1,
        goal: 'Play it',
        kind: 'play_media',
        searchQueryEnglish: 'bhajan',
      },
    ],
    { language: 'hi' },
  );

  it('sends a plan in the wrong script back once, saying why', async () => {
    const { plan, llm } = await planFor(
      'भजन चलाओ',
      planCall([
        {
          id: 1,
          goal: 'भजन चलाओ',
          kind: 'play_media',
          searchQueryEnglish: 'भजन',
        },
      ]),
      english,
    );
    expect(plan.subGoals[0]?.searchQueryEnglish).toBe('bhajan');
    expect(llm.prompts[1]).toContain('not English in Latin letters');
  });

  it('transliterates rather than failing when the second is wrong too', async () => {
    const bad = planCall([
      {
        id: 1,
        goal: 'भजन चलाओ',
        kind: 'play_media',
        searchQueryEnglish: 'भजन',
      },
    ]);
    const { plan, llm } = await planFor('भजन चलाओ', bad, bad);
    expect(plan.subGoals[0]).toMatchObject({
      goal: 'bhajan chalao',
      searchQueryEnglish: 'bhajan',
    });
    expect(llm.requests).toHaveLength(2);
  });

  it('does not let the planner rewrite or translate a dictated message', async () => {
    const message = (messageBody: string) =>
      planCall([
        { id: 1, goal: 'Message Rahul', kind: 'message', messageBody },
      ]);
    const { plan, llm } = await planFor(
      'Rahul ko bolo main der se aaunga',
      message('I will be late'),
      message('main der se aaunga'),
    );
    expect(plan.subGoals[0]?.messageBody).toBe('main der se aaunga');
    expect(llm.prompts[1]).toContain("changes the user's words");
  });

  it('allows a translation the user asked for', async () => {
    const { llm } = await planFor(
      'Rahul ko English mein bolo main der se aaunga',
      planCall([
        {
          id: 1,
          goal: 'Message Rahul',
          kind: 'message',
          messageBody: 'I will be late',
          messageTranslated: true,
        },
      ]),
    );
    expect(llm.requests).toHaveLength(1);
  });

  it('names apps in English whatever the plan says', async () => {
    const { plan } = await planFor(
      'यूट्यूब खोलो',
      planCall([{ id: 1, goal: 'Open it', targetApp: 'यूट्यूब' }]),
    );
    expect(plan.subGoals[0]?.targetApp).toBe('YouTube');
  });

  it('tells the model the rules', async () => {
    const { llm } = await planFor('x', english);
    expect(llm.prompts[0]).toContain('act in English');
    expect(llm.prompts[0]).toContain('copied exactly');
  });
});

// --- On the phone ----------------------------------------------------------------------

const YT = 'com.google.android.youtube';
const CHROME = 'com.android.chrome';
const WA = 'com.whatsapp';

const SCREENS: Record<string, FakeScreen> = {
  home: { pkg: 'com.launcher', nodes: [button(1, 'Apps')] },
  ytSearch: { pkg: YT, nodes: [field(1, 'Search YouTube')] },
  ytResults: {
    pkg: YT,
    nodes: [field(1, 'Search YouTube'), button(2, 'Despacito (Official)')],
  },
  ytBhajan: {
    pkg: YT,
    nodes: [field(1, 'Search YouTube'), button(2, 'श्री हनुमान भजन संग्रह')],
  },
  playing: {
    pkg: YT,
    nodes: [
      node(1, { viewId: 'watch_player' }),
      node(2, { text: 'Despacito (Official)' }),
      node(3, { text: 'श्री हनुमान भजन संग्रह' }),
    ],
  },
  tab: { pkg: CHROME, nodes: [field(1, 'Search or type URL')] },
  weather: {
    pkg: CHROME,
    nodes: [
      field(1, 'Search or type URL'),
      node(2, { text: '31°C' }),
      node(3, { text: 'धुंध' }),
    ],
  },
  chats: {
    pkg: WA,
    nodes: [field(1, 'Search'), button(2, 'Rahul Sharma'), button(3, 'Boss')],
  },
  chat: {
    pkg: WA,
    nodes: [node(1, { text: 'Rahul Sharma' }), field(2, 'Message')],
  },
};

const BODY = 'मैं देर से आऊँगा';

function phone(): FakePhone {
  FakePhone.typed.length = 0;
  return new FakePhone(
    {
      ...SCREENS,
      drafted: {
        pkg: WA,
        nodes: [
          node(1, { text: 'Rahul Sharma' }),
          field(2, 'Message', BODY),
          button(3, 'भेजें'),
        ],
      },
      sent: { pkg: WA, nodes: [node(1, { text: BODY })] },
    },
    {
      '*:open:YouTube': 'ytSearch',
      'ytSearch:submit:Despacito': 'ytResults',
      'ytSearch:submit:bhajan': 'ytBhajan',
      'ytResults:click:2': 'playing',
      'ytBhajan:click:2': 'playing',
      '*:open:Chrome': 'tab',
      'tab:submit:Delhi weather': 'weather',
      '*:open:WhatsApp': 'chats',
      'chats:click:2': 'chat',
      [`chat:type:${BODY}`]: 'drafted',
      'drafted:click:3': 'sent',
    },
    'home',
  );
}

function run(
  device: FakePhone,
  task: string,
  script: ScriptedCall[],
  onConfirm?: (
    staged: readonly StagedAction[],
    text: string,
  ) => Promise<boolean>,
) {
  const llm = new FakeLlmClient(script);
  const loop = new AgentLoop({
    bridge: device,
    llm,
    settings: DEFAULT_SETTINGS,
    callbacks: onConfirm ? { onConfirm } : {},
  });
  return { llm, result: loop.run(task) };
}

const typed = () => FakePhone.typed.map(entry => entry.text);

describe('acting in English', () => {
  const despacito = planCall(
    [
      {
        id: 1,
        goal: 'Play Despacito',
        targetApp: 'यूट्यूब',
        kind: 'play_media',
        searchQueryEnglish: 'Despacito',
        expect: ['Despacito'],
      },
    ],
    { language: 'hi' },
  );

  it('"यूट्यूब खोलो और Despacito चलाओ" types Despacito, even if the model would not', async () => {
    const device = phone();
    const { result } = run(device, 'यूट्यूब खोलो और Despacito चलाओ', [
      despacito,
      call('type_text', { nodeId: 1, text: 'डेस्पासिटो', submit: true }),
    ]);

    expect((await result).message).toBe('Despacito चल रहा है।');
    expect(typed()).toEqual(['Despacito']);
    expect(device.callsTo('openApp')).toEqual([['YouTube']]);
  });

  it('"दिल्ली का मौसम चेक करो" types Delhi weather and answers in Hindi', async () => {
    const { result } = run(phone(), 'दिल्ली का मौसम चेक करो', [
      planCall(
        [
          {
            id: 1,
            goal: 'Find the weather in Delhi',
            targetApp: 'Chrome',
            kind: 'web_answer',
            searchQueryEnglish: 'Delhi weather',
          },
        ],
        { language: 'hi' },
      ),
      call('type_text', { nodeId: 1, text: 'दिल्ली का मौसम', submit: true }),
      call('goal_done', { summary: 'दिल्ली में 31 डिग्री है।' }),
    ]);

    const { message, language } = await result;
    expect(typed()).toEqual(['Delhi weather']);
    expect(message).toBe('दिल्ली में 31 डिग्री है।');
    expect(language).toBe('hi');
  });

  it('finds and plays a title shown in its own script', async () => {
    const device = phone();
    const { result } = run(device, 'ਕੋਈ ਭਜਨ ਚਲਾਓ', [
      planCall(
        [
          {
            id: 1,
            goal: 'Play a bhajan',
            targetApp: 'YouTube',
            kind: 'play_media',
            searchQueryEnglish: 'bhajan',
            expect: ['bhajan'],
          },
        ],
        { language: 'pa' },
      ),
      call('type_text', { nodeId: 1, text: 'ਭਜਨ', submit: true }),
    ]);

    expect((await result).outcome).toBe('finished');
    expect(typed()).toEqual(['bhajan']);
    expect(device.at).toBe('playing');
  });

  it('transliterates when there is no query to use instead', async () => {
    const { result } = run(phone(), 'x', [
      planCall([{ id: 1, goal: 'Search', targetApp: 'YouTube' }]),
      call('type_text', { nodeId: 1, text: 'भजन', submit: true }),
      call('fail', { reason: 'x' }),
    ]);
    await result;
    expect(typed()).toEqual(['bhajan']);
  });

  it('opens an app the model names in another script', async () => {
    const device = phone();
    await run(device, 'x', [
      planCall([{ id: 1, goal: 'Open it' }]),
      call('open_app', { app: 'यूट्यूब' }),
      call('finish', { summary: 'ok' }),
    ]).result;
    expect(device.callsTo('openApp')).toEqual([['YouTube']]);
  });

  it('gives the model English to think in and the user’s language to speak', async () => {
    const { llm, result } = run(phone(), 'दिल्ली का मौसम', [
      planCall([{ id: 1, goal: 'Find the weather' }], {
        language: 'hi',
        intent: 'Find the weather in Delhi',
      }),
      call('finish', { summary: 'ठीक' }),
    ]);
    await result;
    expect(llm.prompts[1]).toContain('MEANING: Find the weather in Delhi');
    expect(llm.prompts[1]).toContain('Reply in language: hi');
    expect(llm.prompts[1]).toContain('CURRENT SUB-GOAL [1]: Find the weather');
  });
});

describe('messages keep the user’s words', () => {
  const message = planCall(
    [
      {
        id: 1,
        goal: 'Message Rahul',
        targetApp: 'WhatsApp',
        kind: 'message',
        contactName: 'राहुल',
        messageBody: BODY,
      },
    ],
    { language: 'hi' },
  );
  const stage = call('stage_action', {
    description: 'Message Boss: something else',
    howToCommit: 'tap Send',
    nodeId: 3,
  });

  it('types them exactly, and quotes them in the confirmation', async () => {
    const device = phone();
    let asked = '';
    const { llm, result } = run(
      device,
      `राहुल को बोलो ${BODY}`,
      [
        message,
        call('click', { nodeId: 2 }),
        // The model "helpfully" translates.
        call('type_text', { nodeId: 2, text: 'I will be late' }),
        stage,
      ],
      async (_staged, text) => {
        asked = text;
        return true;
      },
    );

    expect((await result).outcome).toBe('finished');
    expect(typed()).toEqual([BODY]);
    // The saved name that is open and the words that will go, not the model's account.
    expect(asked).toBe(messagesFor('hi').messageTo('Rahul Sharma', BODY));
    expect(device.at).toBe('sent');
    // The contact is pointed out across scripts.
    expect(llm.prompts[1]).toContain('also written rahul');
    expect(llm.prompts[1]).toContain('on screen at 2');
  });

  it('does not name a recipient who is not on the screen', async () => {
    const device = new FakePhone(
      {
        ...SCREENS,
        drafted: {
          pkg: WA,
          nodes: [
            node(1, { text: 'Boss' }),
            field(2, 'Message', BODY),
            button(3, 'Send'),
          ],
        },
      },
      { '*:open:WhatsApp': 'drafted' },
      'home',
    );
    let asked = '';
    await run(
      device,
      `राहुल को बोलो ${BODY}`,
      [message, stage],
      async (_s, text) => {
        asked = text;
        return false;
      },
    ).result;
    expect(asked).toBe('Message Boss: something else');
  });

  it('may search for a contact in the script it was said in', async () => {
    const { result } = run(phone(), `राहुल को बोलो ${BODY}`, [
      message,
      call('type_text', { nodeId: 1, text: 'राहुल' }),
      call('type_text', { nodeId: 1, text: 'Rahul' }),
      call('fail', { reason: 'x' }),
    ]);
    await result;
    expect(typed()).toEqual(['राहुल', 'Rahul']);
  });

  it('but nothing else, in the same search box', async () => {
    const { result } = run(phone(), `राहुल को बोलो ${BODY}`, [
      message,
      call('type_text', { nodeId: 1, text: 'दिल्ली' }),
      call('fail', { reason: 'x' }),
    ]);
    await result;
    expect(typed()).toEqual(['dilli']);
  });

  it('reads out the user’s words, not the English goal, when a tap is held back', async () => {
    let asked = '';
    const device = new FakePhone(
      { s: { pkg: 'com.app', nodes: [button(1, 'Delete')] } },
      {},
      's',
    );
    await run(
      device,
      'यह मिटा दो',
      [
        planCall([{ id: 1, goal: 'Delete it', sensitive: true }], {
          language: 'hi',
        }),
        call('click', { nodeId: 1 }),
      ],
      async (_s, text) => {
        asked = text;
        return false;
      },
    ).result;
    expect(asked).toBe('यह मिटा दो: Delete');
  });
});

describe('each sentence is read by a voice that knows its letters', () => {
  it.each([
    ['हो गया', 'hi', 'hi-IN'],
    ['झाले', 'mr', 'mr-IN'],
    ['ਹੋ ਗਿਆ', 'pa', 'pa-IN'],
    ['ho gaya', 'hinglish', 'hi-IN'],
    ['Done.', 'en', 'en-IN'],
    ['முடிந்தது', 'ta', 'ta-IN'],
    // Awaaz's own sentence, in a Tamil run.
    ['Opening YouTube.', 'ta', 'en-IN'],
    ['What is this?', 'pa', 'en-IN'],
  ])('%s in a %s run: %s', (text, run_, voice) => {
    expect(voiceFor(text, run_)).toBe(voice);
  });

  it('speaks English rather than Hindi to speakers of southern languages', () => {
    expect(messagesFor('ta')).toBe(messagesFor('en'));
    expect(messagesFor('mr')).toBe(messagesFor('hi'));
  });
});

describe('committing buttons, in any system language', () => {
  it.each([
    'ਭੇਜੋ',
    'ਕਾਲ ਕਰੋ',
    'ਭੁਗਤਾਨ ਕਰੋ',
    'ਆਰਡਰ ਕਰੋ',
    'ਮਿਟਾਓ',
    'ਹਟਾਓ',
    'ਇੰਸਟਾਲ ਕਰੋ',
    'ਇਜਾਜ਼ਤ ਦਿਓ',
    'ਫ਼ੋਨ ਕਰੋ',
    'भेजें',
    'मिटाएं',
    'मिटाएँ',
    'अनुमति दें',
    'साझा करें',
    // The dot as a mark of its own, and as part of the letter.
    'ਇਜਾਜ਼ਤ ਦਿਓ',
  ])('%s is staged', label => {
    expect(isCommitLabel(label)).toBe(true);
  });

  it.each([
    'ਖੋਜੋ',
    'ਵਾਪਸ',
    'ਸੈਟਿੰਗਾਂ',
    'ਕਾਲ ਇਤਿਹਾਸ',
    'खोजें',
    'वापस',
    'कॉल इतिहास',
  ])('%s is not', label => {
    expect(isCommitLabel(label)).toBe(false);
  });
});

it.each(['कट द कॉल', 'एंड कॉल', 'ਕੱਟ ਦ ਕਾਲ'])(
  'in a call, "%s" is how a recogniser writes English',
  text => {
    expect(matchCallCommand(text)).toBe('end');
  },
);

it('ignores a language left over from when there was a setting', () => {
  saveSettings({ ...DEFAULT_SETTINGS, sttLocale: 'ta-IN' } as never);
  expect(loadSettings()).not.toHaveProperty('sttLocale');
});
