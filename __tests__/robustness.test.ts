import { AgentLoop, type AgentCallbacks } from '../src/agent/AgentLoop';
import { LlmError } from '../src/agent/LlmClient';
import { SafetyPolicy } from '../src/agent/SafetyPolicy';
import { DEFAULT_SETTINGS, type AgentSettings } from '../src/data/AgentConfig';
import type { UiNode } from '../src/native/types';
import {
  FakeLlmClient,
  planCall,
  type ScriptedCall,
} from './fakes/FakeLlmClient';
import { FakeNativeBridge, node } from './fakes/FakeNativeBridge';
import { FakePhone } from './fakes/FakePhone';

/** One test per bug in AUDIT.md, plus the recovery behaviour around them. */

const call = (
  name: string,
  args: Record<string, unknown> = {},
): ScriptedCall => ({
  name,
  args,
});
const plan = planCall([{ id: 1, goal: 'Do it' }]);
const done = call('finish', { summary: 'done' });
const button = (id: number, text: string) =>
  node(id, { text, clickable: true });

function run(
  bridge: FakeNativeBridge,
  script: ScriptedCall[],
  options: {
    settings?: Partial<AgentSettings>;
    callbacks?: AgentCallbacks;
    signal?: AbortSignal;
  } = {},
) {
  const llm = new FakeLlmClient(script);
  const loop = new AgentLoop({
    bridge,
    llm,
    settings: { ...DEFAULT_SETTINGS, ...options.settings },
    ...(options.callbacks ? { callbacks: options.callbacks } : {}),
  });
  return { llm, result: loop.run('task', options.signal) };
}

function screen(...nodes: UiNode[]): FakeNativeBridge {
  const bridge = new FakeNativeBridge();
  bridge.screens = [{ nodes }];
  return bridge;
}

it('a run typed on Home leaves Awaaz first instead of failing as blocked', async () => {
  const phone = new FakePhone(
    {
      awaaz: { pkg: 'com.awaaz.app', nodes: [button(1, 'Run this')] },
      launcher: { pkg: 'com.launcher', nodes: [button(1, 'Apps')] },
    },
    { 'awaaz:home': 'launcher' },
    'awaaz',
  );
  const { result, llm } = run(phone, [plan, done]);

  expect((await result).outcome).toBe('finished');
  expect(llm.prompts.join()).not.toContain('Run this');
});

it('stops after two unusable replies in a row', async () => {
  const { result, llm } = run(screen(button(1, 'A')), [
    plan,
    { name: 'click', raw: 'garbage' },
  ]);

  expect((await result).outcome).toBe('failed');
  expect(llm.requests.length).toBeLessThan(12);
});

it('treats prose instead of a tool call as one bad reply', async () => {
  const { result } = run(screen(button(1, 'A')), [
    plan,
    { name: 'x', error: new LlmError('toolsUnsupported', 'prose') },
    done,
  ]);

  expect((await result).outcome).toBe('finished');
});

it('asks again for a malformed plan', async () => {
  const { result } = run(screen(button(1, 'A')), [
    { name: 'submit_plan', raw: '{"subGoals": []}' },
    plan,
    done,
  ]);

  expect((await result).outcome).toBe('finished');
});

describe('stale snapshots', () => {
  const stale = {
    success: false,
    message: 'stale',
    errorType: 'STALE_SNAPSHOT' as const,
  };

  it('re-finds the control and retries once', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [
      { nodes: [button(1, 'Next')] },
      { nodes: [button(1, 'Next')] },
      { nodes: [button(1, 'Banner'), button(2, 'Next')] },
    ];
    bridge.queuedResults.click = [stale];

    const { result } = run(bridge, [plan, call('click', { nodeId: 1 }), done]);

    expect((await result).outcome).toBe('finished');
    // Node 1 is now something else; the retry follows the label to node 2.
    expect(bridge.callsTo('click').map(args => args[1])).toEqual([1, 2]);
  });

  it('does not guess between two identical controls', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [
      { nodes: [button(1, 'Next')] },
      { nodes: [button(1, 'Next')] },
      { nodes: [button(1, 'Next'), button(2, 'Next')] },
    ];
    bridge.queuedResults.click = [stale];

    const { result } = run(bridge, [plan, call('click', { nodeId: 1 }), done]);
    await result;

    expect(bridge.callsTo('click')).toHaveLength(1);
  });
});

describe('waiting and interruptions', () => {
  it('waits out a loading screen before asking the model', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [
      { nodes: [] },
      { nodes: [node(1, { text: 'Loading…' })] },
      { nodes: [button(1, 'Ready')] },
    ];
    const { result, llm } = run(bridge, [plan, done]);
    await result;

    expect(llm.prompts[1]).toContain('Ready');
  });

  it('reports an app that never came to the front', async () => {
    const bridge = screen(button(1, 'Launcher'));
    bridge.actionResults.openApp = {
      success: true,
      message: 'Opened',
      packageName: 'com.slow',
    };
    const { result } = run(bridge, [
      plan,
      call('open_app', { app: 'Slow' }),
      done,
    ]);

    expect((await result).history[0]?.success).toBe(false);
  });

  it('backs out of a permission prompt without answering it', async () => {
    const phone = new FakePhone(
      {
        prompt: {
          pkg: 'com.google.android.permissioncontroller',
          nodes: [button(1, 'Allow'), button(2, "Don't allow")],
        },
        app: { pkg: 'com.app', nodes: [button(1, 'Go')] },
      },
      { 'prompt:back': 'app' },
      'prompt',
    );
    const { result } = run(phone, [plan, done]);

    expect((await result).outcome).toBe('finished');
    expect(phone.callsTo('click')).toEqual([]);
  });

  it.each([['Rate this app'], ['Update available']])(
    'dismisses "%s"',
    async title => {
      const phone = new FakePhone(
        {
          prompt: {
            pkg: 'com.app',
            nodes: [
              node(1, { text: title }),
              button(2, 'OK'),
              button(3, 'Not now'),
            ],
          },
          app: { pkg: 'com.app', nodes: [button(1, 'Go')] },
        },
        { 'prompt:click:3': 'app' },
        'prompt',
      );
      await run(phone, [plan, done]).result;

      expect(phone.at).toBe('app');
    },
  );

  it('leaves an ordinary Close button alone', async () => {
    const bridge = screen(node(1, { text: 'My document' }), button(2, 'Close'));
    await run(bridge, [plan, done]).result;

    expect(bridge.callsTo('click')).toEqual([]);
  });
});

describe('giving up', () => {
  it('stops after five different failures in a row', async () => {
    const bridge = screen(...[1, 2, 3, 4, 5, 6].map(i => button(i, `B${i}`)));
    bridge.actionResults.click = { success: false, message: 'no' };
    const { result } = run(
      bridge,
      [
        plan,
        ...[1, 2, 3, 4, 5].map(nodeId => call('click', { nodeId })),
        call('fail', { reason: 'gave up' }),
      ],
      { settings: { maxStepsPerGoal: 20 } },
    );
    await result;

    expect(bridge.callsTo('click')).toHaveLength(5);
  });

  it('notices an action that succeeds but changes nothing', async () => {
    const bridge = screen(button(1, 'Dead'));
    const { result } = run(bridge, [plan, call('click', { nodeId: 1 })]);

    expect((await result).message).toContain('not changing');
  });

  it('keeps technical detail out of what a Hindi speaker hears', async () => {
    const bridge = screen(button(1, 'Dead'));
    const { result } = run(bridge, [
      planCall([{ id: 1, goal: 'karo' }], { language: 'hinglish' }),
      call('click', { nodeId: 1 }),
    ]);

    expect((await result).message).toBe(
      'Yeh kaam poora nahi ho paaya. Baar baar wahi ho raha hai, isliye ruk gaya.',
    );
  });
});

it('finish with sub-goals outstanding moves on instead of ending the run', async () => {
  const { result } = run(screen(button(1, 'A')), [
    planCall([
      { id: 1, goal: 'one' },
      { id: 2, goal: 'two' },
    ]),
    call('finish', { summary: 'one done' }),
    call('finish', { summary: 'two done' }),
  ]);

  expect((await result).plan.map(p => p.state)).toEqual(['done', 'done']);
});

describe('confirm every step', () => {
  const script = [plan, call('click', { nodeId: 1 }), done];
  const settings = { runMode: 'confirmEveryStep' as const };

  it('asks before acting, in words', async () => {
    const asked: string[] = [];
    const bridge = screen(button(1, 'Next'));
    await run(bridge, script, {
      settings,
      callbacks: {
        onConfirmStep: async step => {
          asked.push(step);
          return true;
        },
      },
    }).result;

    expect(asked).toEqual(['Next']);
    expect(bridge.callsTo('click')).toHaveLength(1);
  });

  it('does nothing on a no, or with nobody to ask', async () => {
    for (const callbacks of [{ onConfirmStep: async () => false }, {}]) {
      const bridge = screen(button(1, 'Next'));
      const { result } = run(bridge, script, { settings, callbacks });

      expect((await result).outcome).toBe('cancelled');
      expect(bridge.callsTo('click')).toEqual([]);
    }
  });
});

describe('vision fallback', () => {
  const script = [plan, call('request_screenshot'), done];
  const settings = { visionFallback: true };

  it('attaches the picture to the next step', async () => {
    const bridge = screen(button(1, 'A'));
    bridge.screenshot = 'QUJD';
    const { result, llm } = run(bridge, script, { settings });
    await result;

    expect(JSON.stringify(llm.requests[2]?.messages)).toContain('base64,QUJD');
  });

  it('takes no picture of a screen with a password field', async () => {
    const bridge = screen(node(1, { editable: true, password: true }));
    await run(bridge, script, { settings }).result;

    expect(bridge.callsTo('takeScreenshot')).toEqual([]);
  });
});

it('keeps text aimed at a password field out of the history', async () => {
  const { result } = run(screen(node(1, { editable: true, password: true })), [
    plan,
    call('type_text', { nodeId: 1, text: 'hunter2' }),
    done,
  ]);

  expect(JSON.stringify((await result).history)).not.toContain('hunter2');
});

it('a Stop during the confirmation commits nothing even if a yes follows', async () => {
  const stop = new AbortController();
  const bridge = screen(button(1, 'Send'));
  const { result } = run(
    bridge,
    [
      plan,
      call('stage_action', {
        description: 'x',
        howToCommit: 'Send',
        nodeId: 1,
      }),
    ],
    {
      signal: stop.signal,
      callbacks: {
        onConfirm: async () => {
          stop.abort();
          return true;
        },
      },
    },
  );

  expect((await result).outcome).toBe('cancelled');
  expect(bridge.callsTo('click')).toEqual([]);
});

describe('commit', () => {
  const staged = [
    plan,
    call('stage_action', {
      description: 'x',
      howToCommit: 'tap Send',
      nodeId: 2,
    }),
  ];

  it('refuses when the edited text is no longer what was approved', async () => {
    const draft = (text: string) => ({
      nodes: [node(1, { text, editable: true }), button(2, 'Send')],
    });
    const bridge = new FakeNativeBridge();
    bridge.screens = [draft('hello')];
    const { result } = run(bridge, staged, {
      callbacks: {
        onConfirm: async () => {
          bridge.screens = [draft('something else')];
          return true;
        },
      },
    });

    expect((await result).outcome).toBe('failed');
    expect(bridge.callsTo('click')).toEqual([]);
  });

  it('scrolls to find a control that has moved out of view', async () => {
    const pkg = 'com.app';
    const top = node(1, { text: 'Order summary' });
    const phone = new FakePhone(
      {
        full: { pkg, nodes: [top, button(2, 'Place order')] },
        hidden: { pkg, nodes: [top], scrollable: true },
      },
      { 'hidden:scroll': 'full' },
      'full',
    );
    const { result } = run(phone, staged, {
      callbacks: {
        onConfirm: async () => {
          phone.at = 'hidden';
          return true;
        },
      },
    });

    expect((await result).outcome).toBe('finished');
    expect(phone.callsTo('click')).toHaveLength(1);
  });
});

describe('safety policy', () => {
  const policy = new SafetyPolicy(DEFAULT_SETTINGS);
  const at = (nodes: UiNode[], packageName = 'com.app') => ({
    snapshotId: 1,
    packageName,
    activityHint: '',
    timestamp: 0,
    lastUiChangeAt: 0,
    nodes,
    relevantNodeCount: nodes.length,
    totalNodeCount: nodes.length,
    truncated: false,
    scrollableHint: false,
    limited: false,
  });
  const click = (nodeId: number) => ({
    kind: 'click' as const,
    args: { nodeId },
  });
  const type = {
    kind: 'type_text' as const,
    args: { nodeId: 1, text: 'x', submit: true },
  };

  it.each([['Call'], ['Video call'], ['कॉल करें'], ['ਕਾਲ'], ['அனுப்பு']])(
    'stages "%s"',
    label => {
      expect(policy.evaluate(click(1), at([button(1, label)]), null).kind).toBe(
        'stage',
      );
    },
  );

  it('sees through an unlabelled row to the label inside it', () => {
    const nodes = [
      node(1, { clickable: true }),
      node(2, { text: 'Send', parentId: 1 }),
    ];
    expect(policy.evaluate(click(1), at(nodes), null).kind).toBe('stage');
  });

  it('sees that tapping an icon lands on the button around it', () => {
    const nodes = [button(1, 'Pay'), node(2, { desc: 'arrow', parentId: 1 })];
    expect(policy.evaluate(click(2), at(nodes), null).kind).toBe('stage');
  });

  it('recognises an unlabelled icon by its resource id', () => {
    const nodes = [node(1, { clickable: true, viewId: 'send_button' })];
    expect(policy.evaluate(click(1), at(nodes), null).kind).toBe('stage');
  });

  it.each([
    ['Message', 'entry', 'block'],
    ['Add a comment', 'comment', 'block'],
    ['', 'input', 'block'],
    ['Search YouTube', 'search_edit_text', 'allow'],
    ['Search or type URL', 'url_bar', 'allow'],
  ])('submit in "%s" (%s): %s', (hint, viewId, verdict) => {
    const nodes = [node(1, { editable: true, hint, viewId })];
    expect(policy.evaluate(type, at(nodes), null).kind).toBe(verdict);
  });

  it('is not talked into submitting by what has been typed', () => {
    const nodes = [
      node(1, { editable: true, text: 'search for this', viewId: 'entry' }),
    ];
    const goal = {
      id: 1,
      goal: 'g',
      targetApp: '',
      dependsOn: [],
      sensitive: true,
      kind: 'message' as const,
      expect: [],
    };
    expect(policy.evaluate(type, at(nodes), goal).kind).toBe('block');
  });

  it('blocks slide-to-confirm', () => {
    const nodes = [
      node(1, {
        text: 'Slide to book',
        clickable: true,
        bounds: [0, 0, 500, 100],
      }),
    ];
    const swipe = {
      kind: 'swipe' as const,
      args: { x1: 10, y1: 50, x2: 490, y2: 50, durationMs: 300 },
    };
    expect(policy.evaluate(swipe, at(nodes), null).kind).toBe('block');
  });

  it('still allows finding someone in the phone app', () => {
    const nodes = [button(1, 'Search contacts')];
    expect(
      policy.evaluate(click(1), at(nodes, 'com.google.android.dialer'), null)
        .kind,
    ).toBe('allow');
  });
});

it('a sensitive task of any kind cannot be called done with nothing staged', async () => {
  const { result } = run(screen(button(1, 'Post')), [
    planCall([{ id: 1, goal: 'Post it', sensitive: true }]),
    call('finish', { summary: 'Posted' }),
  ]);

  expect((await result).outcome).toBe('failed');
});

it('does not dismiss a prompt when the tap itself could commit', async () => {
  const bridge = new FakeNativeBridge();
  bridge.screens = [
    {
      packageName: 'com.google.android.dialer',
      nodes: [node(1, { text: 'Rate this app' }), button(2, 'Not now')],
    },
  ];
  await run(bridge, [plan, done]).result;

  expect(bridge.callsTo('click')).toEqual([]);
});

it('checks the policy again before retrying on a changed screen', async () => {
  const bridge = new FakeNativeBridge();
  bridge.screens = [
    { nodes: [node(1, { text: 'Next' })] },
    { nodes: [node(1, { text: 'Next' })] },
    // The same label now sits inside a Pay button.
    { nodes: [button(1, 'Pay'), node(2, { text: 'Next', parentId: 1 })] },
  ];
  bridge.queuedResults.click = [
    { success: false, message: 'stale', errorType: 'STALE_SNAPSHOT' },
  ];
  await run(bridge, [plan, call('click', { nodeId: 1 }), done]).result;

  expect(bridge.callsTo('click')).toHaveLength(1);
});
