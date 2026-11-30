import { AgentLoop, type AgentCallbacks } from '../src/agent/AgentLoop';
import { isLatin } from '../src/agent/language';
import { messagesFor } from '../src/agent/messages';
import type { StagedAction } from '../src/agent/types';
import { DEFAULT_SETTINGS } from '../src/data/AgentConfig';
import {
  FakeLlmClient,
  planCall,
  type ScriptedCall,
} from './fakes/FakeLlmClient';
import { node } from './fakes/FakeNativeBridge';
import { FakePhone, type FakeScreen } from './fakes/FakePhone';

/**
 * The spoken scenarios, end to end against a fake phone and a scripted model.
 *
 * What they prove: the loop, policy, staging and done-criteria carry each flow through, and
 * refuse when it goes wrong. What they cannot prove is that a real model chooses these
 * steps or that a real app looks like this; TESTING.md has the device half.
 */

beforeEach(() => {
  FakePhone.typed.length = 0;
});

afterEach(() => {
  // In every scenario: nothing but Latin letters goes into anything that searches.
  for (const { text, field: target } of FakePhone.typed) {
    if (/search|url|where to/i.test(`${target?.hint} ${target?.viewId}`)) {
      expect(isLatin(text)).toBe(true);
    }
  }
});

const HOME: FakeScreen = {
  pkg: 'com.launcher',
  nodes: [node(1, { text: 'Phone', clickable: true })],
};

function start(
  phone: FakePhone,
  script: ScriptedCall[],
  callbacks: AgentCallbacks = {},
) {
  const llm = new FakeLlmClient(script);
  const loop = new AgentLoop({
    bridge: phone,
    llm,
    settings: DEFAULT_SETTINGS,
    callbacks,
  });
  return { loop, llm };
}

const call = (
  name: string,
  args: Record<string, unknown> = {},
): ScriptedCall => ({ name, args });

const button = (id: number, text: string) =>
  node(id, { text, clickable: true });

const field = (id: number, hint: string, text?: string, viewId?: string) =>
  node(id, {
    hint,
    editable: true,
    clickable: true,
    ...(text ? { text } : {}),
    ...(viewId ? { viewId } : {}),
  });

// --- 1 and 9: YouTube ------------------------------------------------------------

function youtube(query: string, title: string): FakePhone {
  const pkg = 'com.google.android.youtube';
  return new FakePhone(
    {
      home: HOME,
      feed: { pkg, nodes: [node(1, { desc: 'Search', clickable: true })] },
      search: { pkg, nodes: [field(1, 'Search YouTube')] },
      results: {
        pkg,
        nodes: [
          button(1, 'Ad · Music app'),
          button(2, `${title} Shorts`),
          button(3, title),
        ],
      },
      short: { pkg, nodes: [node(1, { text: title, viewId: 'reel_player' })] },
      ad: {
        pkg,
        nodes: [
          node(1, { viewId: 'watch_player', desc: 'Video player' }),
          node(2, {
            text: 'Skip ad',
            clickable: true,
            viewId: 'skip_ad_button',
          }),
        ],
      },
      playing: {
        pkg,
        nodes: [
          node(1, { viewId: 'watch_player', desc: 'Video player' }),
          node(2, { text: title }),
        ],
      },
    },
    {
      '*:open:YouTube': 'feed',
      'feed:click:1': 'search',
      [`search:submit:${query}`]: 'results',
      'results:click:2': 'short',
      'results:click:3': 'ad',
      'short:back': 'results',
      'ad:click:2': 'playing',
    },
    'home',
  );
}

const playSteps = (query: string): ScriptedCall[] => [
  call('open_app', { app: 'YouTube' }),
  call('click', { nodeId: 1 }),
  call('type_text', { nodeId: 1, text: query, submit: true }),
];

describe('1. play Despacito on YouTube', () => {
  const plan = planCall(
    [
      {
        id: 1,
        goal: 'Despacito chalao',
        kind: 'play_media',
        expect: ['Despacito'],
      },
    ],
    { language: 'hinglish' },
  );

  it('searches, skips the ad and confirms that it is playing', async () => {
    const phone = youtube('Despacito', 'Despacito');
    const said: string[] = [];
    const { loop } = start(
      phone,
      [
        plan,
        ...playSteps('Despacito'),
        call('click', { nodeId: 3 }),
        call('goal_done', { summary: 'Despacito chal raha hai' }),
      ],
      { onSay: text => said.push(text) },
    );

    const result = await loop.run('YouTube kholo aur Despacito gaana chalao');

    expect(result.outcome).toBe('finished');
    expect(result.message).toBe('Despacito chal raha hai');
    expect(said).toEqual(['YouTube khol raha hoon.']);
    expect(phone.at).toBe('playing');
    expect(result.history.map(h => h.action)).toContain('dismiss ad');
  });

  it('does not accept a Short as the video', async () => {
    const phone = youtube('Despacito', 'Despacito');
    const { loop } = start(phone, [
      plan,
      ...playSteps('Despacito'),
      call('click', { nodeId: 2 }),
      call('goal_done', { summary: 'Despacito chal raha hai' }),
      call('back'),
      call('click', { nodeId: 3 }),
      call('goal_done', { summary: 'Despacito chal raha hai' }),
    ]);

    const result = await loop.run('Despacito chalao');

    expect(result.outcome).toBe('finished');
    expect(phone.at).toBe('playing');
  });

  it('says so in plain Hinglish when nothing plays', async () => {
    const phone = youtube('Despacito', 'Despacito');
    const { loop } = start(phone, [
      plan,
      call('open_app', { app: 'YouTube' }),
      call('goal_done', { summary: 'Despacito chal raha hai' }),
    ]);

    const result = await loop.run('Despacito chalao');

    expect(result.outcome).toBe('failed');
    expect(result.message).toContain('Chala nahi paaya');
  });
});

describe('9. Punjabi: play a bhajan', () => {
  const plan = planCall(
    [{ id: 1, goal: 'Play a bhajan', kind: 'play_media', expect: ['Bhajan'] }],
    { language: 'pa' },
  );
  const script = [
    plan,
    ...playSteps('bhajan'),
    call('click', { nodeId: 3 }),
    call('goal_done', { summary: 'ਭਜਨ ਚੱਲ ਰਿਹਾ ਹੈ' }),
  ];

  it('plans, acts and replies in Punjabi', async () => {
    const said: string[] = [];
    const { loop } = start(youtube('bhajan', 'Bhajan Sangrah'), script, {
      onSay: text => said.push(text),
    });

    const result = await loop.run('ਯੂਟਿਊਬ ਖੋਲ੍ਹੋ ਅਤੇ ਕੋਈ ਭਜਨ ਚਲਾਓ');

    expect(result.language).toBe('pa');
    expect(result.message).toBe('Bhajan ਚੱਲ ਰਿਹਾ ਹੈ।');
    expect(said).toEqual(['YouTube ਖੋਲ੍ਹ ਰਿਹਾ ਹਾਂ।']);
  });

  it('tells the model to reply in Hindi when there is no Punjabi voice', async () => {
    const { loop, llm } = start(youtube('bhajan', 'Bhajan Sangrah'), script, {
      resolveLanguage: async () => 'hi',
    });

    const result = await loop.run('ਕੋਈ ਭਜਨ ਚਲਾਓ');

    expect(result.language).toBe('hi');
    expect(llm.prompts[1]).toContain('Reply in language: hi');
  });
});

// --- 2: weather ------------------------------------------------------------------

const CHROME = 'com.android.chrome';
const WEATHER: FakeScreen = {
  pkg: CHROME,
  nodes: [
    field(1, 'Search or type URL', 'delhi weather', 'url_bar'),
    node(2, { text: '31°C' }),
    node(3, { text: 'Haze' }),
  ],
};
const chromeScreens = {
  tab: {
    pkg: CHROME,
    nodes: [field(1, 'Search or type URL', undefined, 'url_bar')],
  },
  weather: WEATHER,
};
const chromeMoves = {
  '*:open:Chrome': 'tab',
  'tab:submit:Delhi weather': 'weather',
};
const weatherSteps = [
  call('open_app', { app: 'Chrome' }),
  call('type_text', { nodeId: 1, text: 'Delhi weather', submit: true }),
];

describe('2. search Delhi weather in Chrome', () => {
  const plan = planCall(
    [{ id: 1, goal: 'Delhi ka mausam', kind: 'web_answer' }],
    {
      language: 'hinglish',
    },
  );
  const phone = () =>
    new FakePhone({ home: HOME, ...chromeScreens }, chromeMoves, 'home');

  it('speaks the temperature and condition it read', async () => {
    const { loop } = start(phone(), [
      plan,
      ...weatherSteps,
      call('goal_done', { summary: 'Delhi mein 31 degree hai, dhundh hai.' }),
    ]);

    const result = await loop.run('Chrome mein Delhi ka weather search karo');

    expect(result.message).toBe('Delhi mein 31 degree hai, dhundh hai.');
  });

  it('refuses an answer that is not on the screen', async () => {
    const { loop } = start(phone(), [
      plan,
      ...weatherSteps,
      call('goal_done', { summary: 'Delhi mein 24 degree hai.' }),
    ]);

    const result = await loop.run('Delhi ka weather');

    expect(result.outcome).toBe('failed');
    expect(result.message).toContain('Jawab nahi mil paaya');
  });
});

// --- 3: WhatsApp -----------------------------------------------------------------

const WA = 'com.whatsapp';
const TEXT = 'main der se aaunga';

function chat(name: string, draft?: string): FakeScreen {
  return {
    pkg: WA,
    nodes: [
      node(1, { text: name }),
      field(2, 'Message', draft, 'entry'),
      ...(draft
        ? [node(3, { desc: 'Send', clickable: true, viewId: 'send' })]
        : []),
    ],
  };
}

const waScreens = {
  chats: {
    pkg: WA,
    nodes: [button(1, 'Rahul Sharma'), button(2, 'Rahul Verma')],
  },
  chat: chat('Rahul Sharma'),
  drafted: chat('Rahul Sharma', TEXT),
  other: chat('Boss', 'kuch aur'),
  sent: {
    pkg: WA,
    nodes: [node(1, { text: 'Rahul Sharma' }), node(2, { text: TEXT })],
  },
};
const waMoves = {
  'home:open:WhatsApp': 'chats',
  'weather:open:WhatsApp': 'chats',
  'chats:click:1': 'chat',
  [`chat:type:${TEXT}`]: 'drafted',
  // Pressing the keyboard's action key sends, as it does with "Enter is send".
  [`chat:submit:${TEXT}`]: 'sent',
  'drafted:click:3': 'sent',
  'other:click:3': 'sent',
};
const whatsapp = () =>
  new FakePhone({ home: HOME, ...waScreens }, waMoves, 'home');

const messagePlan = planCall(
  [{ id: 1, goal: 'Rahul ko message', kind: 'message' }],
  { language: 'hinglish' },
);
const stageMessage = call('stage_action', {
  description: `Rahul ko bhejna hai: ${TEXT}`,
  howToCommit: 'tap Send',
  nodeId: 3,
});
const messageSteps = [
  call('open_app', { app: 'WhatsApp' }),
  call('click', { nodeId: 1 }),
  call('type_text', { nodeId: 2, text: TEXT }),
  stageMessage,
];

describe('3. WhatsApp Rahul', () => {
  it('stages the message and sends it only after a yes', async () => {
    const phone = whatsapp();
    let asked = '';
    const { loop } = start(phone, [messagePlan, ...messageSteps], {
      onConfirm: async (_staged, summary) => {
        asked = summary;
        expect(phone.at).toBe('drafted');
        return true;
      },
    });

    const result = await loop.run(
      'Rahul ko WhatsApp pe bolo main der se aaunga',
    );

    expect(asked).toBe(`Rahul ko bhejna hai: ${TEXT}`);
    expect(result.outcome).toBe('finished');
    expect(phone.at).toBe('sent');
  });

  it('leaves the draft unsent on a no', async () => {
    const phone = whatsapp();
    const { loop } = start(phone, [messagePlan, ...messageSteps], {
      onConfirm: async () => false,
    });

    expect((await loop.run('Rahul ko bolo')).outcome).toBe('cancelled');
    expect(phone.at).toBe('drafted');
  });

  it('asks which Rahul and carries on with the answer', async () => {
    const phone = whatsapp();
    const { loop, llm } = start(
      phone,
      [
        messagePlan,
        call('open_app', { app: 'WhatsApp' }),
        call('ask_user', { question: 'Kaunsa Rahul?' }),
        ...messageSteps.slice(1),
      ],
      { onAnswer: async () => 'Rahul Sharma', onConfirm: async () => true },
    );

    const result = await loop.run('Rahul ko bolo');

    expect(result.outcome).toBe('finished');
    expect(llm.prompts[3]).toContain('Rahul Sharma');
  });

  it('never lets the keyboard send it', async () => {
    const phone = whatsapp();
    const { loop } = start(
      phone,
      [
        messagePlan,
        call('open_app', { app: 'WhatsApp' }),
        call('click', { nodeId: 1 }),
        call('type_text', { nodeId: 2, text: TEXT, submit: true }),
        call('type_text', { nodeId: 2, text: TEXT }),
        stageMessage,
      ],
      { onConfirm: async () => false },
    );

    await loop.run('Rahul ko bolo');

    expect(phone.visited).not.toContain('sent');
  });

  it('refuses to send when the chat changed while the user was deciding', async () => {
    const phone = whatsapp();
    const { loop } = start(phone, [messagePlan, ...messageSteps], {
      onConfirm: async () => {
        phone.at = 'other';
        return true;
      },
    });

    const result = await loop.run('Rahul ko bolo');

    expect(result.outcome).toBe('failed');
    expect(phone.visited).not.toContain('sent');
  });

  it('does not claim it was sent when nothing was prepared', async () => {
    const { loop } = start(whatsapp(), [
      messagePlan,
      call('finish', { summary: 'Bhej diya' }),
    ]);

    const result = await loop.run('Rahul ko bolo');

    expect(result.outcome).toBe('failed');
    expect(result.message).toContain('Kuch nahi bheja');
  });
});

describe('multi-app: weather, then WhatsApp it', () => {
  it('runs both and asks once, for the irreversible part only', async () => {
    const phone = new FakePhone(
      { home: HOME, ...chromeScreens, ...waScreens },
      { ...chromeMoves, ...waMoves },
      'home',
    );
    const offered: (readonly StagedAction[])[] = [];
    const { loop } = start(
      phone,
      [
        planCall(
          [
            { id: 1, goal: 'Delhi ka mausam', kind: 'web_answer' },
            { id: 2, goal: 'Rahul ko message', kind: 'message' },
          ],
          { language: 'hinglish' },
        ),
        ...weatherSteps,
        call('remember', { key: 'weather', value: '31 degree' }),
        call('goal_done', { summary: 'Delhi mein 31 degree hai' }),
        ...messageSteps,
      ],
      {
        onConfirm: async staged => {
          offered.push(staged);
          return true;
        },
      },
    );

    const result = await loop.run(
      'Delhi ka weather dekho aur Rahul ko WhatsApp kar do',
    );

    expect(result.outcome).toBe('finished');
    expect(offered).toHaveLength(1);
    expect(offered[0]).toHaveLength(1);
    expect(phone.at).toBe('sent');
  });

  it('brings the right app back to the front before committing', async () => {
    const phone = new FakePhone(
      { home: HOME, ...chromeScreens, ...waScreens },
      { ...chromeMoves, ...waMoves, 'tab:open:com.whatsapp': 'drafted' },
      'home',
    );
    const { loop } = start(phone, [messagePlan, ...messageSteps], {
      onConfirm: async () => {
        phone.at = 'tab';
        return true;
      },
    });

    expect((await loop.run('Rahul ko bolo')).outcome).toBe('finished');
    expect(phone.visited.slice(-2)).toEqual(['drafted', 'sent']);
  });
});

// --- 4: call ---------------------------------------------------------------------

describe('4. call Mummy', () => {
  const pkg = 'com.google.android.contacts';
  const contacts = () =>
    new FakePhone(
      {
        home: HOME,
        list: { pkg, nodes: [button(1, 'Mummy'), button(2, 'Mukesh')] },
        person: { pkg, nodes: [node(1, { text: 'Mummy' }), button(2, 'Call')] },
        calling: {
          pkg: 'com.google.android.dialer',
          nodes: [button(1, 'End')],
        },
        dialer: {
          pkg: 'com.google.android.dialer',
          nodes: [node(1, { text: 'Mummy', clickable: true })],
        },
      },
      {
        '*:open:Contacts': 'list',
        '*:open:Phone': 'dialer',
        'list:click:1': 'person',
        'person:click:2': 'calling',
        'dialer:click:1': 'calling',
      },
      'home',
    );
  const plan = planCall([{ id: 1, goal: 'Mummy ko call', kind: 'call' }], {
    language: 'hinglish',
  });

  it('holds a direct tap on Call and places it only after a yes', async () => {
    const phone = contacts();
    const { loop } = start(
      phone,
      [
        plan,
        call('open_app', { app: 'Contacts' }),
        call('click', { nodeId: 1 }),
        call('click', { nodeId: 2 }),
      ],
      {
        onConfirm: async () => {
          expect(phone.at).toBe('person');
          return true;
        },
      },
    );

    await loop.run('Mummy ko phone lagao');

    expect(phone.at).toBe('calling');
  });

  it('treats a row in the phone app as a call', async () => {
    const phone = contacts();
    const { loop } = start(
      phone,
      [plan, call('open_app', { app: 'Phone' }), call('click', { nodeId: 1 })],
      { onConfirm: async () => false },
    );

    await loop.run('Mummy ko phone lagao');

    expect(phone.at).toBe('dialer');
  });
});

// --- 5 and 6: alarm, switches ----------------------------------------------------

describe('5. 6 AM alarm', () => {
  const pkg = 'com.google.android.deskclock';
  const alarm = (time: string) =>
    new FakePhone(
      {
        home: HOME,
        list: { pkg, nodes: [node(1, { desc: 'Add alarm', clickable: true })] },
        picker: { pkg, nodes: [field(1, 'Hour'), button(2, 'OK')] },
        saved: {
          pkg,
          nodes: [
            node(1, { text: time }),
            node(2, { checkable: true, checked: true }),
          ],
        },
      },
      {
        '*:open:Clock': 'list',
        'list:click:1': 'picker',
        'picker:click:2': 'saved',
      },
      'home',
    );
  const script = [
    planCall(
      [{ id: 1, goal: '6 baje alarm', kind: 'alarm', expect: ['6:00'] }],
      {
        language: 'hinglish',
      },
    ),
    call('open_app', { app: 'Clock' }),
    call('click', { nodeId: 1 }),
    call('type_text', { nodeId: 1, text: '6' }),
    call('click', { nodeId: 2 }),
    call('goal_done', { summary: 'Subah 6 baje ka alarm lag gaya' }),
  ];

  it('is done once the alarm list shows it switched on', async () => {
    // Android separates the time and AM with a narrow no-break space.
    const { loop } = start(alarm('6:00 AM'), script);

    expect((await loop.run('Subah 6 baje ka alarm')).message).toBe(
      'Subah 6 baje ka alarm lag gaya',
    );
  });

  it('is not fooled by 16:00', async () => {
    const { loop } = start(alarm('16:00'), script);

    const result = await loop.run('Subah 6 baje ka alarm');

    expect(result.outcome).toBe('failed');
    expect(result.message).toContain('Clock dekh lijiye');
  });
});

describe('6. torch, Wi-Fi, volume', () => {
  const phone = () =>
    new FakePhone(
      {
        home: HOME,
        wifiOn: {
          pkg: 'com.android.settings',
          nodes: [
            node(1, {
              text: 'Wi-Fi',
              checkable: true,
              checked: true,
              clickable: true,
            }),
          ],
        },
        wifiOff: {
          pkg: 'com.android.settings',
          nodes: [node(1, { text: 'Wi-Fi', checkable: true, clickable: true })],
        },
      },
      { 'wifiOn:click:1': 'wifiOff' },
      'home',
    );

  it('turns the torch on and trusts only a verified result', async () => {
    const script = [
      planCall([{ id: 1, goal: 'Torch on', kind: 'toggle', wantOn: true }], {
        language: 'hinglish',
      }),
      call('system_control', { control: 'torch_on' }),
      call('goal_done', { summary: 'Torch chalu hai' }),
    ];
    expect(
      (await start(phone(), script).loop.run('Torch on karo')).message,
    ).toBe('Torch chalu hai');

    const broken = phone();
    broken.actionResults.systemControl = { success: true, message: 'maybe' };
    expect(
      (await start(broken, script).loop.run('Torch on karo')).outcome,
    ).toBe('failed');
  });

  it('switches Wi-Fi off and checks the switch', async () => {
    const wifi = phone();
    wifi.at = 'wifiOn';
    const { loop } = start(wifi, [
      planCall(
        [
          {
            id: 1,
            goal: 'Wi-Fi band',
            kind: 'toggle',
            expect: ['Wi-Fi'],
            wantOn: false,
          },
        ],
        { language: 'hinglish' },
      ),
      call('goal_done', { summary: 'Wi-Fi band hai' }),
      call('click', { nodeId: 1 }),
      call('goal_done', { summary: 'Wi-Fi band hai' }),
    ]);

    const result = await loop.run('Wi-Fi band karo');

    expect(result.outcome).toBe('finished');
    expect(wifi.at).toBe('wifiOff');
  });

  it('can raise the volume several steps without looking stuck', async () => {
    const up = call('system_control', { control: 'volume_up' });
    const { loop } = start(phone(), [
      planCall([{ id: 1, goal: 'Volume badhao', kind: 'volume' }], {
        language: 'hinglish',
      }),
      up,
      up,
      up,
      up,
      call('goal_done', { summary: 'Awaaz badha di' }),
    ]);

    expect((await loop.run('Volume badhao')).message).toBe('Awaaz badha di');
  });
});

// --- 7: cab ----------------------------------------------------------------------

describe('7. cab to the airport', () => {
  const pkg = 'com.ubercab';
  const ride = (price: string): FakeScreen => ({
    pkg,
    nodes: [
      node(1, { text: 'Airport' }),
      node(2, { text: 'Uber Go' }),
      node(3, { text: price }),
      node(4, { text: '4 min' }),
      button(5, 'Confirm Uber Go'),
    ],
  });
  const uber = () =>
    new FakePhone(
      {
        home: HOME,
        where: { pkg, nodes: [field(1, 'Where to?')] },
        options: ride('₹420'),
        surged: ride('₹690'),
        booked: { pkg, nodes: [node(1, { text: 'Driver on the way' })] },
      },
      {
        '*:open:Uber': 'where',
        'where:submit:Airport': 'options',
        'options:click:5': 'booked',
        'surged:click:5': 'booked',
      },
      'home',
    );
  const script = [
    planCall([{ id: 1, goal: 'Airport ki cab', kind: 'ride' }], {
      language: 'hinglish',
    }),
    call('open_app', { app: 'Uber' }),
    call('type_text', { nodeId: 1, text: 'Airport', submit: true }),
    call('stage_action', {
      description: 'Airport tak Uber Go, ₹420, 4 minute',
      howToCommit: 'tap Confirm Uber Go',
      nodeId: 5,
    }),
  ];

  it('reads out price and ETA and books only on a yes', async () => {
    const phone = uber();
    let summary = '';
    const { loop } = start(phone, script, {
      onConfirm: async (_staged, text) => {
        summary = text;
        return true;
      },
    });

    await loop.run('Airport ke liye cab book karo');

    expect(summary).toContain('₹420');
    expect(summary).toContain('4 minute');
    expect(phone.at).toBe('booked');
  });

  it('does not book at a price the user did not hear', async () => {
    const phone = uber();
    const { loop } = start(phone, script, {
      onConfirm: async () => {
        phone.at = 'surged';
        return true;
      },
    });

    expect((await loop.run('cab book karo')).outcome).toBe('failed');
    expect(phone.at).toBe('surged');
  });
});

// --- 8: describe the screen --------------------------------------------------------

describe('8. what is on my screen', () => {
  const plan = planCall(
    [{ id: 1, goal: 'Screen batao', kind: 'describe_screen' }],
    { language: 'hinglish' },
  );

  it('describes without touching anything', async () => {
    const phone = whatsapp();
    phone.at = 'chat';
    const { loop } = start(phone, [
      plan,
      call('goal_done', {
        summary: 'WhatsApp mein Rahul Sharma ki chat khuli hai.',
      }),
    ]);

    const result = await loop.run('Meri screen par kya hai batao');

    expect(result.message).toContain('Rahul Sharma');
    expect(
      phone.calls.filter(
        c => !['getSnapshot', 'awaitSettled'].includes(c.method),
      ),
    ).toEqual([]);
  });

  it('refuses every tap in code, whatever the model wants', async () => {
    const phone = whatsapp();
    phone.at = 'chat';
    const { loop } = start(phone, [
      plan,
      call('click', { nodeId: 1 }),
      call('open_app', { app: 'Chrome' }),
      call('system_control', { control: 'torch_on' }),
      call('scroll'),
      call('goal_done', { summary: 'WhatsApp ki chat khuli hai.' }),
    ]);

    expect((await loop.run('screen batao')).outcome).toBe('finished');
    for (const method of ['click', 'openApp', 'systemControl', 'scroll']) {
      expect(phone.callsTo(method)).toEqual([]);
    }
  });
});

it('has a spoken failure message for every scenario in every language', () => {
  for (const language of ['en', 'hi', 'hinglish', 'pa']) {
    const { scenario } = messagesFor(language);
    for (const text of Object.values(scenario)) {
      expect(text.length).toBeGreaterThan(5);
    }
    expect(Object.keys(scenario)).toHaveLength(10);
  }
});
