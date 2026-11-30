import type { ScreenSnapshot } from '../native/types';
import { identityOf, labelOf } from './screen';
import type { AgentAction } from './types';

/** What to do about an agent that is going in circles, in the order they are tried. */
export type Escalation = 'tell' | 'scroll' | 'back' | 'relaunch' | 'give_up';

const LADDER: readonly Escalation[] = [
  'tell',
  'tell',
  'scroll',
  'back',
  'relaunch',
  'give_up',
];

/** The same action on the same screen, even if it did something, is worth at most two tries. */
const MAX_REPEATS = 2;

/** Actions that legitimately repeat. */
const REPEATABLE: ReadonlySet<AgentAction['kind']> = new Set([
  'wait',
  'system_control',
]);

/**
 * Notices when a sub-goal is going round in circles.
 *
 * Screens are compared by what is on them with the numbers taken out, because view counts and
 * progress times change constantly on a page that has not moved.
 */
export class ProgressGuard {
  private readonly tries = new Map<string, number>();
  private readonly useless = new Set<string>();
  private readonly submitted = new Map<string, string>();
  private readonly notes: string[] = [];
  private refusals = 0;

  /** Why [action] must not be performed again, or null when it may be. */
  refuse(action: AgentAction, snapshot: ScreenSnapshot): string | null {
    if (action.kind === 'type_text') {
      const query = queryKey(action.args.text);
      if (this.submitted.has(query)) {
        return `You already typed and submitted "${action.args.text}". Do not type it again: pick a result from the screen, or scroll.`;
      }
    }
    if (REPEATABLE.has(action.kind)) {
      return null;
    }
    const key = keyOf(action, snapshot);
    if (this.useless.has(key)) {
      return 'You already did exactly that here and the screen has not changed. It is not changing anything; try something different.';
    }
    if ((this.tries.get(key) ?? 0) >= MAX_REPEATS) {
      return `You already did exactly that here ${MAX_REPEATS} times. It is not changing anything useful; try something different.`;
    }
    return null;
  }

  /** Counts a refusal and says how hard to push back. */
  escalate(): Escalation {
    const step =
      LADDER[Math.min(this.refusals, LADDER.length - 1)] ?? 'give_up';
    this.refusals++;
    return step;
  }

  /** Records something that was done. */
  did(action: AgentAction, snapshot: ScreenSnapshot): void {
    const key = keyOf(action, snapshot);
    this.tries.set(key, (this.tries.get(key) ?? 0) + 1);
    if (action.kind === 'type_text' && action.args.submit) {
      this.submitted.set(queryKey(action.args.text), action.args.text);
      this.note(`Query "${action.args.text}" typed and submitted.`);
    }
  }

  /** Compares the screen before and after the last action. */
  observed(
    action: AgentAction,
    before: ScreenSnapshot,
    after: ScreenSnapshot,
  ): void {
    if (
      !REPEATABLE.has(action.kind) &&
      screenKey(before) === screenKey(after)
    ) {
      this.useless.add(keyOf(action, before));
    }
  }

  /** The app was restarted, so what was done in it no longer stands. */
  restarted(): void {
    this.submitted.clear();
    this.note('The app was restarted.');
  }

  note(text: string): void {
    if (!this.notes.includes(text)) {
      this.notes.push(text);
    }
  }

  /** What is already done, for the prompt. */
  get done(): readonly string[] {
    return this.notes;
  }

  get lastQuery(): string | null {
    return [...this.submitted.values()].at(-1) ?? null;
  }
}

function queryKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

/** A screen's identity, ignoring numbers and anything else that ticks. */
export function screenKey(snapshot: ScreenSnapshot): string {
  return (
    snapshot.packageName +
    snapshot.nodes
      .map(
        node =>
          `${node.viewId ?? ''}:${node.className ?? ''}:${labelOf(node).replace(
            /\d+/g,
            '#',
          )}${node.checked ? '+' : ''}`,
      )
      .join('|')
  );
}

/** An action's identity: which control, not which number it has today. */
function keyOf(action: AgentAction, snapshot: ScreenSnapshot): string {
  if (
    action.kind === 'click' ||
    action.kind === 'long_click' ||
    action.kind === 'type_text'
  ) {
    const node = snapshot.nodes.find(n => n.id === action.args.nodeId);
    const target = node
      ? JSON.stringify(identityOf(node, snapshot))
      : `#${action.args.nodeId}`;
    const text = action.kind === 'type_text' ? queryKey(action.args.text) : '';
    return `${action.kind}|${target}|${text}@${screenKey(snapshot)}`;
  }
  return `${JSON.stringify(action)}@${screenKey(snapshot)}`;
}
