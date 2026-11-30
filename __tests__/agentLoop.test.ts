import { AgentLoop, type AgentCallbacks } from '../src/agent/AgentLoop';
import { LlmError } from '../src/agent/LlmClient';
import type { StagedAction } from '../src/agent/types';
import { DEFAULT_SETTINGS } from '../src/data/AgentConfig';
import {
  FakeLlmClient,
  planCall,
  type ScriptedCall,
} from './fakes/FakeLlmClient';
import { FakeNativeBridge, node } from './fakes/FakeNativeBridge';

/**
 * The agent loop, driven by a scripted model against a fake phone.
 *
 * These are the behaviours the product is actually promising: it finishes what it can,
 * it carries facts between apps, it never commits something irreversible without asking,
 * it notices when it is stuck, and it always stops somewhere the user can understand.
 */

function build(
  script: ScriptedCall[],
  options: {
    bridge?: FakeNativeBridge;
    settings?: Partial<typeof DEFAULT_SETTINGS>;
    callbacks?: AgentCallbacks;
  } = {},
) {
  const bridge = options.bridge ?? new FakeNativeBridge();
  const llm = new FakeLlmClient(script);
  const loop = new AgentLoop({
    bridge,
    llm,
    settings: { ...DEFAULT_SETTINGS, ...options.settings },
    ...(options.callbacks ? { callbacks: options.callbacks } : {}),
  });
  return { loop, bridge, llm };
}

const ORDINARY_SCREEN = [
  node(1, { text: 'Search', clickable: true, editable: true, hint: 'Search' }),
  node(2, { text: 'Results', bounds: [0, 300, 1080, 400] }),
  node(3, { text: 'Settings', clickable: true }),
];

describe('a successful run', () => {
  it('plans, acts and finishes', async () => {
    const { loop, bridge } = build([
      planCall([{ id: 1, goal: 'Search the weather', targetApp: 'Chrome' }]),
      { name: 'open_app', args: { app: 'Chrome' } },
      {
        name: 'type_text',
        args: { nodeId: 1, text: 'delhi weather', submit: true },
      },
      { name: 'finish', args: { summary: 'Delhi is 24 degrees.' } },
    ]);
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];

    const result = await loop.run('check the weather in delhi');

    expect(result.outcome).toBe('finished');
    expect(result.message).toBe('Delhi is 24 degrees.');
    expect(bridge.callsTo('openApp')[0]).toEqual(['Chrome']);
    expect(bridge.callsTo('typeText')[0]).toEqual([
      expect.any(Number),
      1,
      'delhi weather',
      true,
    ]);
  });

  it('reports the plan as it progresses', async () => {
    const states: string[][] = [];
    const { loop, bridge } = build(
      [
        planCall([
          { id: 1, goal: 'First thing' },
          { id: 2, goal: 'Second thing' },
        ]),
        { name: 'goal_done', args: { summary: 'first done' } },
        { name: 'finish', args: { summary: 'all done' } },
      ],
      {
        callbacks: {
          onPlan: plan => states.push(plan.map(entry => entry.state)),
        },
      },
    );
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];

    await loop.run('do two things');

    expect(states[0]).toEqual(['pending', 'pending']);
    expect(states.at(-1)).toEqual(['done', 'done']);
  });

  it('carries a remembered fact into the next sub-goal’s prompt', async () => {
    const { loop, bridge, llm } = build([
      planCall([
        { id: 1, goal: 'Check the flight' },
        { id: 2, goal: 'Tell the manager' },
      ]),
      {
        name: 'remember',
        args: { key: 'flightStatus', value: 'AI 806 on time' },
      },
      { name: 'goal_done', args: { summary: 'checked' } },
      { name: 'finish', args: { summary: 'told them' } },
    ]);
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];

    const result = await loop.run('check my flight then message my manager');

    expect(result.facts).toEqual({ flightStatus: 'AI 806 on time' });
    // The prompt for the second sub-goal must carry the fact the first one found.
    expect(llm.prompts.at(-1)).toContain('AI 806 on time');
  });
});

describe('staging and confirmation', () => {
  const stagingScript: ScriptedCall[] = [
    planCall([{ id: 1, goal: 'Message Rahul', sensitive: true }]),
    {
      name: 'stage_action',
      args: {
        description: 'Message to Rahul: “Leaving now”',
        howToCommit: 'tap Send',
        nodeId: 9,
      },
    },
    { name: 'finish', args: { summary: 'Message sent.' } },
  ];

  it('asks once, then commits', async () => {
    let offered: readonly StagedAction[] = [];
    const bridge = new FakeNativeBridge();
    bridge.screens = [
      {
        nodes: [...ORDINARY_SCREEN, node(9, { text: 'Send', clickable: true })],
      },
    ];

    const { loop } = build(stagingScript, {
      bridge,
      callbacks: {
        onConfirm: async staged => {
          offered = staged;
          return true;
        },
      },
    });

    const result = await loop.run('text rahul that I am leaving');

    expect(result.outcome).toBe('finished');
    expect(offered).toHaveLength(1);
    expect(offered[0]?.description).toContain('Rahul');
    // The commit happened: a click landed after the confirmation.
    expect(bridge.callsTo('click').length).toBeGreaterThan(0);
  });

  it('sends nothing when the user cancels', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [
      {
        nodes: [...ORDINARY_SCREEN, node(9, { text: 'Send', clickable: true })],
      },
    ];

    const { loop } = build(stagingScript, {
      bridge,
      callbacks: { onConfirm: async () => false },
    });

    const result = await loop.run('text rahul');

    expect(result.outcome).toBe('cancelled');
    expect(result.message).toContain('nothing was sent');
    expect(bridge.callsTo('click')).toHaveLength(0);
  });

  it('sends nothing when there is no confirmation handler at all', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [
      {
        nodes: [...ORDINARY_SCREEN, node(9, { text: 'Send', clickable: true })],
      },
    ];
    const { loop } = build(stagingScript, { bridge });

    const result = await loop.run('text rahul');

    expect(result.outcome).toBe('cancelled');
    expect(bridge.callsTo('click')).toHaveLength(0);
  });

  it('holds back a Send tap the model tried to perform directly', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [
      {
        nodes: [
          node(1, {
            text: 'Send',
            clickable: true,
            bounds: [0, 1700, 1080, 1800],
          }),
        ],
      },
    ];
    const { loop } = build(
      [
        planCall([{ id: 1, goal: 'Send it', sensitive: true }]),
        { name: 'click', args: { nodeId: 1 } },
        { name: 'finish', args: { summary: 'done' } },
      ],
      { bridge, callbacks: { onConfirm: async () => false } },
    );

    const result = await loop.run('send it');

    // It was staged, not performed; cancelling means nothing was clicked.
    expect(result.outcome).toBe('cancelled');
    expect(bridge.callsTo('click')).toHaveLength(0);
  });

  it('collects several staged actions into one confirmation', async () => {
    let count = 0;
    const bridge = new FakeNativeBridge();
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];
    const { loop } = build(
      [
        planCall([
          { id: 1, goal: 'Book the cab', sensitive: true },
          { id: 2, goal: 'Message the manager', sensitive: true },
        ]),
        {
          name: 'stage_action',
          args: {
            description: 'Cab to the airport, ₹420',
            howToCommit: 'tap Confirm',
          },
        },
        {
          name: 'stage_action',
          args: {
            description: 'Message to Rahul: Leaving now',
            howToCommit: 'tap Send',
          },
        },
        { name: 'finish', args: { summary: 'All set.' } },
      ],
      {
        bridge,
        callbacks: {
          onConfirm: async staged => {
            count = staged.length;
            return false;
          },
        },
      },
    );

    await loop.run('book a cab and text rahul');

    expect(count).toBe(2);
  });
});

describe('when things go wrong', () => {
  it('replans after a sub-goal fails', async () => {
    const { loop, bridge } = build([
      planCall([{ id: 1, goal: 'Open Ola', targetApp: 'Ola' }]),
      { name: 'fail', args: { reason: 'Ola is not installed' } },
      planCall([{ id: 1, goal: 'Open Uber instead', targetApp: 'Uber' }]),
      { name: 'finish', args: { summary: 'Booked with Uber.' } },
    ]);
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];

    const result = await loop.run('book a cab');

    expect(result.outcome).toBe('finished');
    expect(result.message).toContain('Uber');
  });

  it('gives up honestly when replanning does not help', async () => {
    const { loop, bridge } = build([
      planCall([{ id: 1, goal: 'Open Ola' }]),
      { name: 'fail', args: { reason: 'Ola is not installed' } },
      planCall([{ id: 1, goal: 'Try again' }]),
      { name: 'fail', args: { reason: 'still not installed' } },
      planCall([{ id: 1, goal: 'Try once more' }]),
      { name: 'fail', args: { reason: 'still not installed' } },
    ]);
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];

    const result = await loop.run('book a cab');

    expect(result.outcome).toBe('failed');
    expect(result.message).toContain('not installed');
  });

  it('notices it is stuck repeating the same failing action', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];
    bridge.actionResults.click = {
      success: false,
      message: 'Could not click node 3.',
      errorType: 'NOT_ACTIONABLE',
    };

    const { loop } = build(
      [
        planCall([{ id: 1, goal: 'Tap the thing' }]),
        { name: 'click', args: { nodeId: 3 } },
      ],
      { bridge },
    );

    const result = await loop.run('tap the thing');

    expect(result.outcome).toBe('failed');
    expect(result.message).toContain('kept failing');
    // Stopped at the loop-detection threshold rather than burning every step.
    expect(bridge.callsTo('click').length).toBeLessThanOrEqual(4);
  });

  it('stops at the step budget', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];

    const { loop } = build(
      [
        planCall([{ id: 1, goal: 'Scroll forever' }]),
        { name: 'scroll', args: {} },
      ],
      { bridge, settings: { maxStepsPerGoal: 4, maxStepsTotal: 4 } },
    );

    const result = await loop.run('scroll forever');

    expect(result.outcome).toBe('failed');
    expect(result.steps).toBeLessThanOrEqual(4);
  });

  it('ends on ask_user with the question', async () => {
    let asked = '';
    const bridge = new FakeNativeBridge();
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];

    const { loop } = build(
      [
        planCall([{ id: 1, goal: 'Message someone' }]),
        { name: 'ask_user', args: { question: 'Which Rahul did you mean?' } },
      ],
      { bridge, callbacks: { onAsk: question => (asked = question) } },
    );

    const result = await loop.run('text rahul');

    expect(result.outcome).toBe('needsUser');
    expect(result.message).toBe('Which Rahul did you mean?');
    expect(asked).toBe('Which Rahul did you mean?');
  });

  it('refuses to work inside a blocked app', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [
      { nodes: ORDINARY_SCREEN, packageName: 'com.phonepe.app' },
    ];

    const { loop } = build(
      [
        planCall([{ id: 1, goal: 'Pay someone' }]),
        { name: 'click', args: { nodeId: 1 } },
      ],
      { bridge },
    );

    const result = await loop.run('pay rahul 500 rupees');

    expect(result.outcome).toBe('failed');
    expect(result.message).toContain('blocked');
    expect(bridge.callsTo('click')).toHaveLength(0);
  });

  it('asks again once when the model returns an unusable tool call', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];

    const { loop, llm } = build(
      [
        planCall([{ id: 1, goal: 'Do it' }]),
        { name: 'click', raw: 'not json at all' },
        { name: 'finish', args: { summary: 'recovered' } },
      ],
      { bridge },
    );

    const result = await loop.run('do it');

    expect(result.outcome).toBe('finished');
    // The retry prompt tells the model what was wrong with the last reply.
    expect(llm.prompts.at(-1)).toContain('COULD NOT BE USED');
  });

  it('turns a dead model into a readable failure rather than a crash', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];

    const { loop } = build(
      [
        {
          name: 'submit_plan',
          error: new LlmError('auth', 'Azure rejected the API key.'),
        },
      ],
      { bridge },
    );

    const result = await loop.run('do something');

    expect(result.outcome).toBe('failed');
    expect(result.message).toContain('API key');
  });
});

describe('stopping', () => {
  it('cancels immediately when the user presses Stop', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];
    const controller = new AbortController();
    controller.abort();

    const { loop } = build([planCall([{ id: 1, goal: 'Do it' }])], { bridge });

    const result = await loop.run('do it', controller.signal);

    expect(result.outcome).toBe('cancelled');
    expect(result.message).toBe('Stopped.');
  });
});

describe('dry run', () => {
  it('plans and narrates without touching any app', async () => {
    const bridge = new FakeNativeBridge();
    bridge.screens = [{ nodes: ORDINARY_SCREEN }];

    const { loop } = build(
      [
        planCall([{ id: 1, goal: 'Open Chrome' }]),
        { name: 'open_app', args: { app: 'Chrome' } },
        { name: 'finish', args: { summary: 'would have opened Chrome' } },
      ],
      { bridge, settings: { runMode: 'dryRun' } },
    );

    const result = await loop.run('open chrome');

    expect(result.outcome).toBe('finished');
    expect(bridge.callsTo('openApp')).toHaveLength(0);
    expect(result.history.some(entry => entry.result.includes('Dry run'))).toBe(
      true,
    );
  });
});
