import { AgentLoop } from '../src/agent/AgentLoop';
import { ProgressGuard } from '../src/agent/ProgressGuard';
import { formatSnapshot } from '../src/agent/PromptBuilder';
import { findResult, isPlayerShowing } from '../src/agent/screen';
import { DEFAULT_SETTINGS } from '../src/data/AgentConfig';
import type { ScreenSnapshot, UiNode } from '../src/native/types';
import {
  FakeLlmClient,
  planCall,
  type ScriptedCall,
} from './fakes/FakeLlmClient';
import { node } from './fakes/FakeNativeBridge';
import { FakePhone } from './fakes/FakePhone';

const call = (
  name: string,
  args: Record<string, unknown> = {},
): ScriptedCall => ({ name, args });
const button = (id: number, text: string) =>
  node(id, { text, clickable: true });
const YT = 'com.google.android.youtube';
const searchBox = node(1, {
  hint: 'Search YouTube',
  viewId: 'search_edit_text',
  editable: true,
  clickable: true,
});

const snap = (...nodes: UiNode[]): ScreenSnapshot => ({
  snapshotId: 1,
  packageName: YT,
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

function run(phone: FakePhone, script: ScriptedCall[]) {
  const llm = new FakeLlmClient(script);
  const loop = new AgentLoop({
    bridge: phone,
    llm,
    settings: DEFAULT_SETTINGS,
  });
  return { llm, result: loop.run('Despacito chalao') };
}

/** The results page still has its search box, which is what invited the retyping. */
const youtube = (results: UiNode[]) =>
  new FakePhone(
    {
      home: { pkg: 'com.launcher', nodes: [button(1, 'Apps')] },
      search: { pkg: YT, nodes: [searchBox] },
      results: { pkg: YT, nodes: [searchBox, ...results] },
      playing: {
        pkg: YT,
        nodes: [
          node(1, { viewId: 'watch_player', desc: 'Video player' }),
          node(2, { text: 'Luis Fonsi - Despacito ft. Daddy Yankee' }),
        ],
      },
    },
    {
      '*:open:YouTube': 'search',
      'search:submit:Despacito': 'results',
      'results:submit:Despacito': 'results',
      'results:click:4': 'playing',
    },
    'home',
  );

const plan = (kind: string) =>
  planCall(
    [
      {
        id: 1,
        goal: 'Despacito chalao',
        targetApp: 'YouTube',
        kind,
        expect: ['Despacito'],
      },
    ],
    { language: 'hinglish' },
  );
const search = call('type_text', {
  nodeId: 1,
  text: 'Despacito',
  submit: true,
});

describe('the Despacito loop', () => {
  it('plays the result even if the model only ever proposes the search', async () => {
    const phone = youtube([
      button(2, 'Ad · Despacito ringtones'),
      button(3, 'Despacito #shorts'),
      button(4, 'Luis Fonsi - Despacito ft. Daddy Yankee'),
    ]);
    const { llm, result } = run(phone, [plan('play_media'), search]);

    const { outcome, message } = await result;

    expect(outcome).toBe('finished');
    expect(message).toBe('Despacito chal raha hai');
    expect(phone.callsTo('typeText')).toHaveLength(1);
    expect(phone.callsTo('click').map(args => args[1])).toEqual([4]);
    // The plan and the search: opening, picking and recognising playback need no model.
    expect(llm.requests).toHaveLength(2);
  });

  it('never submits the same search twice, and stops with an explanation', async () => {
    // Nothing recognisable to pick, so only the guard can end this.
    const phone = youtube([button(4, 'Something else')]);
    const { llm, result } = run(phone, [plan('other'), search]);

    const { outcome, message, history } = await result;

    expect(outcome).toBe('failed');
    expect(message).toContain('ruk gaya');
    // Once, and once more after the app was deliberately restarted.
    expect(phone.callsTo('typeText').length).toBeLessThanOrEqual(2);
    expect(llm.requests.length).toBeLessThan(12);
    expect(history.map(h => h.action)).toEqual(
      expect.arrayContaining(['unstick: scroll', 'unstick: back']),
    );
  });

  it('tells the model what is already done and what not to repeat', async () => {
    const { llm, result } = run(youtube([button(4, 'Something else')]), [
      plan('other'),
      search,
    ]);
    await result;

    const third = llm.prompts[3] ?? '';
    expect(third).toContain('YouTube opened.');
    expect(third).toContain('Query "Despacito" typed and submitted.');
    expect(third).toContain('already typed and submitted');
  });

  it('does not go back or restart while something is staged for confirmation', async () => {
    const phone = youtube([button(4, 'Something else')]);
    const { result } = run(phone, [
      planCall([
        {
          id: 1,
          goal: 'x',
          targetApp: 'YouTube',
          kind: 'other',
          sensitive: true,
        },
      ]),
      search,
    ]);
    await result;

    expect(phone.callsTo('back')).toEqual([]);
    expect(phone.callsTo('openApp')).toHaveLength(1);
  });

  it('waits for slow results instead of asking the model about a blank page', async () => {
    const phone = youtube([
      button(4, 'Luis Fonsi - Despacito ft. Daddy Yankee'),
    ]);
    const original = phone.getSnapshot.bind(phone);
    let blanks = 3;
    phone.getSnapshot = async () => {
      const real = await original();
      return phone.at === 'results' && blanks-- > 0
        ? { ...real, nodes: [searchBox] }
        : real;
    };
    const { llm, result } = run(phone, [plan('play_media'), search]);

    expect((await result).outcome).toBe('finished');
    expect(llm.requests).toHaveLength(2);
  });
});

describe('ProgressGuard', () => {
  const tap = { kind: 'click' as const, args: { nodeId: 1 } };
  const views = (n: number) =>
    snap(button(1, 'Play'), node(2, { text: `${n} views` }));

  it('sees through numbers that change on their own', () => {
    const guard = new ProgressGuard();
    guard.did(tap, views(10));
    guard.observed(tap, views(10), views(11));
    expect(guard.refuse(tap, views(12))).toContain('has not changed');
  });

  it('allows the same action on a different screen', () => {
    const guard = new ProgressGuard();
    guard.did(tap, views(1));
    guard.observed(tap, views(1), views(1));
    expect(guard.refuse(tap, snap(button(1, 'Next')))).toBeNull();
  });

  it('refuses a third identical action even when the screen flickers', () => {
    const guard = new ProgressGuard();
    for (let i = 0; i < 2; i++) {
      expect(guard.refuse(tap, views(1))).toBeNull();
      guard.did(tap, views(1));
      guard.observed(tap, views(1), snap(button(1, 'Other')));
    }
    expect(guard.refuse(tap, views(1))).toContain('2 times');
  });

  it('recognises the same query however it is written', () => {
    const guard = new ProgressGuard();
    const type = (text: string) => ({
      kind: 'type_text' as const,
      args: { nodeId: 1, text, submit: true },
    });
    guard.did(type('Despacito'), snap(searchBox));
    expect(guard.refuse(type(' despacito! '), snap(searchBox))).not.toBeNull();
    expect(guard.refuse(type('Despacito lyrics'), snap(searchBox))).toBeNull();
  });

  it('escalates in order', () => {
    const guard = new ProgressGuard();
    expect([1, 2, 3, 4, 5, 6, 7].map(() => guard.escalate())).toEqual([
      'tell',
      'tell',
      'scroll',
      'back',
      'relaunch',
      'give_up',
      'give_up',
    ]);
  });
});

describe('recognising results and playback', () => {
  it.each([
    ['Ad · Despacito'],
    ['Sponsored Despacito'],
    ['Despacito #Shorts'],
    ['Despacito विज्ञापन'],
  ])('does not pick "%s"', label => {
    expect(
      findResult(snap(button(1, label)), ['Despacito'], 'x'),
    ).toBeUndefined();
  });

  it('prefers a result over the box that repeats the query', () => {
    const screen = snap(
      button(1, 'despacito'),
      button(2, 'Despacito (Official Video)'),
    );
    expect(findResult(screen, ['Despacito'], 'despacito')?.id).toBe(2);
  });

  it('finds the title inside an unlabelled card', () => {
    const screen = snap(
      node(1, { clickable: true }),
      node(2, { text: 'Despacito', parentId: 1 }),
    );
    expect(findResult(screen, ['Despacito'], 'x')?.id).toBe(1);
  });

  it('is not fooled by words that merely contain "ad"', () => {
    expect(
      findResult(snap(button(1, 'Adele - Hello')), ['Hello'], 'x')?.id,
    ).toBe(1);
  });

  it.each([
    [{ viewId: 'watch_player' }, true],
    [{ desc: 'Pause video' }, true],
    [{ className: 'SeekBar', desc: '1 minute of 4' }, true],
    [{ viewId: 'mini_player' }, false],
    [{ className: 'SeekBar', desc: 'Volume' }, false],
    [{ text: 'Despacito' }, false],
  ])('%j is a player: %s', (overrides, playing) => {
    expect(isPlayerShowing(snap(node(1, overrides)))).toBe(playing);
  });
});

it('leaves anonymous layout out of the prompt', () => {
  const text = formatSnapshot(
    snap(
      button(1, 'Play'),
      node(2, { scrollable: true }),
      node(3, { clickable: true }),
    ),
  );
  expect(text).toContain('1: "Play"');
  expect(text).not.toContain('2:');
  expect(text).not.toContain('3:');
});

it('waits relative to the last action, so a settled screen costs nothing', async () => {
  const phone = youtube([button(4, 'Luis Fonsi - Despacito ft. Daddy Yankee')]);
  await run(phone, [plan('play_media'), search]).result;

  expect(phone.callsTo('waitForUiChange')).toEqual([]);
  expect(phone.callsTo('wait')).toEqual([]);
});
