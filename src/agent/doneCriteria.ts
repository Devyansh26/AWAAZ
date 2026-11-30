import type { ScreenSnapshot } from '../native/types';
import { saysInAnyScript } from './language';
import { isPlayerShowing, labelOf, labelsOf } from './screen';
import type { SubGoal } from './types';

/**
 * The screen state that proves a sub-goal is done.
 *
 * The model claims success; this checks the claim against the latest reading, so "it is
 * playing" is said only when a player is showing. Null means proven; a string tells the
 * model what is missing.
 */
export interface DoneEvidence {
  readonly snapshot: ScreenSnapshot;
  readonly summary: string;
  /** A system control that reported its own state change during this sub-goal. */
  readonly controlVerified: boolean;
  /** This sub-goal has staged its irreversible step. */
  readonly staged: boolean;
}

export function missingEvidence(
  subGoal: SubGoal,
  evidence: DoneEvidence,
): string | null {
  const { snapshot, summary } = evidence;
  const expected = subGoal.expect ?? [];
  const seen = (): boolean =>
    expected.length === 0 || expected.some(text => shows(snapshot, text));

  switch (subGoal.kind) {
    case 'message':
    case 'call':
    case 'ride':
      return evidence.staged
        ? null
        : 'Nothing is staged. Prepare it fully, then call stage_action().';

    case 'play_media':
      if (snapshot.nodes.some(n => /reel|shorts/.test(n.viewId ?? ''))) {
        return 'This is a Short. Go back and choose a normal video.';
      }
      if (!isPlayerShowing(snapshot)) {
        return 'No player is showing yet. Open a result and check that it plays.';
      }
      return seen() ? null : 'The player does not show what was asked for.';

    case 'web_answer': {
      const numbers = digits(summary);
      const onScreen = new Set(labelsOf(snapshot).flatMap(digits));
      if (numbers.length > 0 && !numbers.some(n => onScreen.has(n))) {
        return 'Those numbers are not on the screen. Read the answer from the screen.';
      }
      return seen() ? null : 'The answer is not on the screen yet.';
    }

    case 'alarm': {
      if (expected.length === 0 || !seen()) {
        return 'The alarm time is not visible in the alarm list yet.';
      }
      const on = snapshot.nodes.some(
        n => n.checked || /alarm set|from now|बाद बजेगा/i.test(labelOf(n)),
      );
      return on ? null : 'The alarm does not look switched on.';
    }

    case 'volume':
      return evidence.controlVerified
        ? null
        : 'Use system_control volume_up or volume_down.';

    case 'toggle':
      if (evidence.controlVerified) {
        return null;
      }
      return expected.length > 0 &&
        subGoal.wantOn !== undefined &&
        toggleIs(snapshot, expected, subGoal.wantOn)
        ? null
        : 'The switch does not show the wanted state yet.';

    case 'describe_screen':
      return summary.trim().length >= 8 ? null : 'Describe the screen.';

    default:
      // Without this a model could report "sent" having prepared nothing at all.
      if (subGoal.sensitive && !evidence.staged) {
        return 'Nothing is staged. Prepare it fully, then call stage_action().';
      }
      return seen() ? null : 'The expected result is not on the screen yet.';
  }
}

function clean(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s  ]+/g, ' ')
    .trim();
}

function shows(snapshot: ScreenSnapshot, text: string): boolean {
  const wanted = clean(text);
  // A time must not match inside a longer one: "6:00" is not in "16:00".
  const startsWithDigit = /^\d/.test(wanted);
  return labelsOf(snapshot).some(label => {
    // The title may be shown in its own script though it was searched for in English.
    if (saysInAnyScript(label, text)) {
      return true;
    }
    const value = clean(label);
    let at = value.indexOf(wanted);
    while (at >= 0) {
      if (!startsWithDigit || !/\d/.test(value[at - 1] ?? '')) {
        return true;
      }
      // "06:00" is the same time as "6:00".
      if (value[at - 1] === '0' && !/\d/.test(value[at - 2] ?? '')) {
        return true;
      }
      at = value.indexOf(wanted, at + 1);
    }
    return false;
  });
}

function digits(text: string): string[] {
  return text.normalize('NFKC').match(/\d+/g) ?? [];
}

function toggleIs(
  snapshot: ScreenSnapshot,
  names: readonly string[],
  wantOn: boolean,
): boolean {
  const on = /(^|[\s,.])(on|connected|चालू|ਚਾਲੂ)($|[\s,.])/i;
  const off = /(^|[\s,.])(off|disconnected|बंद|ਬੰਦ)($|[\s,.])/i;
  return snapshot.nodes.some(node => {
    const label = labelOf(node);
    if (!names.some(name => clean(label).includes(clean(name)))) {
      return false;
    }
    if (node.checkable) {
      return Boolean(node.checked) === wantOn;
    }
    // The switch is often a sibling of its label rather than the same node.
    const sibling = snapshot.nodes.find(
      other =>
        other.checkable &&
        (other.parentId === node.id ||
          (other.parentId !== undefined && other.parentId === node.parentId)),
    );
    if (sibling) {
      return Boolean(sibling.checked) === wantOn;
    }
    return wantOn ? on.test(label) && !off.test(label) : off.test(label);
  });
}
