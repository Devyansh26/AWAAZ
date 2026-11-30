import { SafetyPolicy, isCommitLabel } from '../src/agent/SafetyPolicy';
import type { AgentAction, SubGoal } from '../src/agent/types';
import { DEFAULT_SETTINGS } from '../src/data/AgentConfig';
import type { ScreenSnapshot, UiNode } from '../src/native/types';
import { node } from './fakes/FakeNativeBridge';

/**
 * The safety policy is the difference between a useful agent and one that spends money
 * without asking. These tests are the specification for when Awaaz is allowed to tap.
 */

function snapshot(
  nodes: UiNode[],
  packageName = 'com.example.app',
): ScreenSnapshot {
  return {
    snapshotId: 1,
    packageName,
    activityHint: 'Test',
    timestamp: Date.now(),
    lastUiChangeAt: Date.now(),
    nodes,
    relevantNodeCount: nodes.length,
    totalNodeCount: nodes.length,
    truncated: false,
    scrollableHint: false,
    limited: false,
  };
}

const click = (nodeId: number): AgentAction => ({
  kind: 'click',
  args: { nodeId },
});

const subGoal = (overrides: Partial<SubGoal> = {}): SubGoal => ({
  id: 1,
  goal: 'do the thing',
  targetApp: '',
  dependsOn: [],
  sensitive: false,
  kind: 'other',
  expect: [],
  ...overrides,
});

const policy = (overrides = {}) =>
  new SafetyPolicy({ ...DEFAULT_SETTINGS, ...overrides });

describe('isCommitLabel', () => {
  it('recognises the obvious English commit words', () => {
    [
      'Send',
      'Pay now',
      'Book',
      'Place order',
      'Confirm',
      'Delete',
      'Buy',
    ].forEach(label => expect(isCommitLabel(label)).toBe(true));
  });

  it('recognises Hindi commit words, in Devanagari and romanised', () => {
    ['भेजें', 'भुगतान', 'ऑर्डर', 'bhejo', 'kharido'].forEach(label =>
      expect(isCommitLabel(label)).toBe(true),
    );
  });

  it('leaves ordinary navigation alone', () => {
    [
      'Back',
      'Search',
      'Settings',
      'Home',
      'Next',
      'Cancel',
      'Sender name',
    ].forEach(label => expect(isCommitLabel(label)).toBe(false));
  });

  it('does not flag words that merely contain a commit word', () => {
    // "Addendum" contains "send" only as a substring; word boundaries save us.
    expect(isCommitLabel('Addendum')).toBe(false);
    expect(isCommitLabel('Sender')).toBe(false);
  });

  it('does not flag history and settings screens that mention commits', () => {
    [
      'Order history',
      'My bookings',
      'Payment methods',
      'Send feedback',
    ].forEach(label => expect(isCommitLabel(label)).toBe(false));
  });

  it('ignores an empty label', () => {
    expect(isCommitLabel('')).toBe(false);
    expect(isCommitLabel('   ')).toBe(false);
  });
});

describe('SafetyPolicy.isPackageBlocked', () => {
  it('blocks the default payment apps', () => {
    const safety = policy();

    expect(safety.isPackageBlocked('com.phonepe.app')).toBe(true);
    expect(safety.isPackageBlocked('net.one97.paytm')).toBe(true);
  });

  it('blocks Awaaz itself, so it never operates its own settings', () => {
    expect(policy().isPackageBlocked('com.awaaz.app')).toBe(true);
  });

  it('blocks vendor variants of a blocked package', () => {
    expect(policy().isPackageBlocked('com.phonepe.app.dev')).toBe(true);
  });

  it('allows ordinary apps', () => {
    const safety = policy();

    expect(safety.isPackageBlocked('com.whatsapp')).toBe(false);
    expect(safety.isPackageBlocked('com.android.chrome')).toBe(false);
  });

  it('honours a custom blocklist', () => {
    const safety = policy({ blockedPackages: ['com.whatsapp'] });

    expect(safety.isPackageBlocked('com.whatsapp')).toBe(true);
    expect(safety.isPackageBlocked('com.phonepe.app')).toBe(false);
  });
});

describe('SafetyPolicy.evaluate', () => {
  it('allows an ordinary tap', () => {
    const screen = snapshot([node(1, { text: 'Search', clickable: true })]);

    expect(policy().evaluate(click(1), screen, subGoal()).kind).toBe('allow');
  });

  it('stages a tap on a Send button', () => {
    const screen = snapshot([node(1, { text: 'Send', clickable: true })]);

    const verdict = policy().evaluate(click(1), screen, subGoal());

    expect(verdict.kind).toBe('stage');
    expect(verdict.kind === 'stage' && verdict.reason).toContain('send');
  });

  it('stages a tap labelled only by its content description', () => {
    const screen = snapshot([
      node(1, { desc: 'Send message', clickable: true }),
    ]);

    expect(policy().evaluate(click(1), screen, subGoal()).kind).toBe('stage');
  });

  it('blocks anything inside a blocked app, whatever the button says', () => {
    const screen = snapshot(
      [node(1, { text: 'Back', clickable: true })],
      'com.phonepe.app',
    );

    const verdict = policy().evaluate(click(1), screen, subGoal());

    expect(verdict.kind).toBe('block');
    expect(verdict.kind === 'block' && verdict.reason).toContain(
      'com.phonepe.app',
    );
  });

  it('refuses to type into a password field', () => {
    const screen = snapshot([node(1, { editable: true, password: true })]);
    const action: AgentAction = {
      kind: 'type_text',
      args: { nodeId: 1, text: 'hunter2', submit: false },
    };

    const verdict = policy().evaluate(action, screen, subGoal());

    expect(verdict.kind).toBe('block');
    expect(verdict.kind === 'block' && verdict.reason).toContain('password');
  });

  it('allows typing into an ordinary field', () => {
    const screen = snapshot([node(1, { editable: true, hint: 'Search' })]);
    const action: AgentAction = {
      kind: 'type_text',
      args: { nodeId: 1, text: 'weather', submit: true },
    };

    expect(policy().evaluate(action, screen, subGoal()).kind).toBe('allow');
  });

  it('stages the lone bottom button of a sensitive sub-goal, even unlabelled', () => {
    const screen = snapshot([
      node(1, { text: 'To: Rahul', bounds: [0, 100, 1080, 180] }),
      node(2, { text: 'Leaving now', bounds: [0, 200, 1080, 280] }),
      node(3, { desc: 'Go', clickable: true, bounds: [0, 1700, 1080, 1850] }),
    ]);

    const verdict = policy().evaluate(
      click(3),
      screen,
      subGoal({ sensitive: true }),
    );

    expect(verdict.kind).toBe('stage');
  });

  it('does not stage that same button for a non-sensitive sub-goal', () => {
    const screen = snapshot([
      node(1, { text: 'Results', bounds: [0, 100, 1080, 180] }),
      node(2, { desc: 'Go', clickable: true, bounds: [0, 1700, 1080, 1850] }),
    ]);

    expect(policy().evaluate(click(2), screen, subGoal()).kind).toBe('allow');
  });

  it('allows scrolling and navigation unconditionally', () => {
    const screen = snapshot([node(1, { text: 'Send', clickable: true })]);

    expect(
      policy().evaluate(
        { kind: 'scroll', args: { direction: 'forward' } },
        screen,
        subGoal(),
      ).kind,
    ).toBe('allow');
    expect(
      policy().evaluate({ kind: 'back', args: {} }, screen, subGoal()).kind,
    ).toBe('allow');
  });

  it('allows an action whose node is no longer on the screen', () => {
    // The loop will get a STALE_SNAPSHOT from the native layer; the policy should not
    // also guess at intent it cannot see.
    const screen = snapshot([node(1, { text: 'Search', clickable: true })]);

    expect(policy().evaluate(click(99), screen, subGoal()).kind).toBe('allow');
  });
});

describe('SafetyPolicy modes', () => {
  it('reports dry run', () => {
    expect(policy({ runMode: 'dryRun' }).isDryRun).toBe(true);
    expect(policy().isDryRun).toBe(false);
  });

  it('reports confirm-every-step', () => {
    expect(policy({ runMode: 'confirmEveryStep' }).confirmsEveryStep).toBe(
      true,
    );
    expect(policy().confirmsEveryStep).toBe(false);
  });
});
