import type { AgentSettings } from '../data/AgentConfig';
import type { ScreenSnapshot, UiNode } from '../native/types';
import type { AgentAction, SubGoal } from './types';

/**
 * The line between "Awaaz did something useful" and "Awaaz did something you cannot undo".
 *
 * Three independent signals decide whether a tap is irreversible, because any one of them
 * alone would miss cases:
 *
 *  1. **What the button says** — Send, Pay, Book, Order, Delete, and their Hindi
 *     equivalents. Catches the common case in any app, including ones nobody anticipated.
 *  2. **Which app it is** — banking and UPI apps are refused outright, whatever the
 *     button says, because the cost of being wrong there is unrecoverable.
 *  3. **What the planner said** — a sub-goal the model marked `sensitive` stages its
 *     final step even if the button is called something unexpected.
 *
 * Everything here is a pure function of (action, snapshot, settings), so the rules can be
 * tested exhaustively without a device.
 */

/**
 * Words that mean "this is the last tap".
 *
 * English plus Devanagari and romanised Hindi, because the agent operates Indian apps and
 * a button labelled "भेजें" commits just as thoroughly as one labelled "Send".
 */
const COMMIT_KEYWORDS: readonly string[] = [
  // English
  'send',
  'pay',
  'pay now',
  'book',
  'book now',
  'buy',
  'buy now',
  'order',
  'place order',
  'confirm',
  'confirm booking',
  'checkout',
  'check out',
  'submit',
  'post',
  'publish',
  'share',
  'delete',
  'remove',
  'uninstall',
  'install',
  'transfer',
  'withdraw',
  'proceed to pay',
  'continue to pay',
  'subscribe',
  'purchase',
  'request ride',
  'confirm ride',
  'book ride',
  'allow',
  'grant',
  // Hindi, Devanagari
  'भेजें',
  'भेजो',
  'भुगतान',
  'बुक',
  'खरीदें',
  'ऑर्डर',
  'पुष्टि',
  'हटाएं',
  'डिलीट',
  // Romanised Hindi, as Indian apps often label them
  'bhejo',
  'bhejein',
  'bhugtan',
  'kharido',
];

/** Words that look committal but are not. Checked before the keywords above. */
const BENIGN_PHRASES: readonly string[] = [
  'send feedback',
  'send a message', // a compose affordance, not the send itself
  'order history',
  'my orders',
  'past orders',
  'booking history',
  'my bookings',
  'payment methods',
  'payment history',
  'delete account?', // a menu entry leading to a confirm screen
  'share app',
  'post notifications',
];

/** What the policy decided about an action. */
export type SafetyVerdict =
  /** Go ahead. */
  | { kind: 'allow' }
  /** Do not do it; the agent should `stage_action` instead. */
  | { kind: 'stage'; reason: string }
  /** Refuse entirely. Not stageable, not confirmable. */
  | { kind: 'block'; reason: string };

export class SafetyPolicy {
  constructor(private readonly settings: AgentSettings) {}

  /**
   * Whether Awaaz will operate this app at all.
   *
   * Checked before every action rather than once per sub-goal, because an app can launch
   * another app — a payment sheet, for instance — without the agent intending it.
   */
  isPackageBlocked(packageName: string): boolean {
    if (!packageName) {
      return false;
    }
    return this.settings.blockedPackages.some(
      blocked =>
        packageName === blocked ||
        // Match the vendor prefix too: `com.phonepe.app.dev` is still PhonePe.
        packageName.startsWith(`${blocked}.`),
    );
  }

  /**
   * Judges one action against the screen it will land on.
   *
   * @param subGoal the sub-goal being pursued, whose `sensitive` flag counts as a signal
   */
  evaluate(
    action: AgentAction,
    snapshot: ScreenSnapshot,
    subGoal: SubGoal | null,
  ): SafetyVerdict {
    if (this.isPackageBlocked(snapshot.packageName)) {
      return {
        kind: 'block',
        reason: `Awaaz does not operate ${snapshot.packageName}. Banking and payment apps are blocked for safety — please finish this step yourself.`,
      };
    }

    // Typing into a password field is refused natively too; this is the earlier,
    // friendlier half of the same rule.
    if (action.kind === 'type_text') {
      const node = findNode(snapshot, action.args.nodeId);
      if (node?.password) {
        return {
          kind: 'block',
          reason:
            'Awaaz never types into password fields. Ask the user to enter it themselves.',
        };
      }
    }

    if (action.kind !== 'click' && action.kind !== 'long_click') {
      return { kind: 'allow' };
    }

    const node = findNode(snapshot, action.args.nodeId);
    if (!node) {
      return { kind: 'allow' };
    }

    const label = nodeLabel(node);
    if (isCommitLabel(label)) {
      return {
        kind: 'stage',
        reason: `"${label.trim()}" looks like it commits something. Stage it instead and let the user confirm.`,
      };
    }

    if (subGoal?.sensitive && looksLikeFinalStep(node, snapshot)) {
      return {
        kind: 'stage',
        reason:
          'This sub-goal was planned as sensitive and this looks like its final step. Stage it for confirmation.',
      };
    }

    return { kind: 'allow' };
  }

  /** In dry-run mode nothing touches another app. */
  get isDryRun(): boolean {
    return this.settings.runMode === 'dryRun';
  }

  /** In confirm-every-step mode the user approves each action individually. */
  get confirmsEveryStep(): boolean {
    return this.settings.runMode === 'confirmEveryStep';
  }
}

/** The text a user would read on this control. */
export function nodeLabel(node: UiNode): string {
  return (node.text ?? node.desc ?? node.hint ?? '').toLowerCase();
}

/**
 * True when this label commits something irreversible.
 *
 * Exported for the tests, which exercise the keyword list directly — it is the part most
 * likely to need extending as new apps turn up.
 */
export function isCommitLabel(label: string): boolean {
  const text = label.trim().toLowerCase();
  if (text.length === 0) {
    return false;
  }
  if (BENIGN_PHRASES.some(phrase => text.includes(phrase))) {
    return false;
  }
  return COMMIT_KEYWORDS.some(keyword => matchesKeyword(text, keyword));
}

/**
 * Matches a keyword as a whole word, not a substring.
 *
 * Substring matching would flag "Resend code" on the word "send" — which is arguably
 * right — but also "Sender", "Addendum" and any Devanagari text containing the sequence.
 * Word boundaries keep the rule predictable; multi-word keywords are matched as phrases.
 */
function matchesKeyword(text: string, keyword: string): boolean {
  if (keyword.includes(' ')) {
    return text.includes(keyword);
  }
  // Devanagari has no ASCII word boundaries, so fall back to substring for non-Latin.
  if (!/^[a-z]+$/.test(keyword)) {
    return text.includes(keyword);
  }
  return new RegExp(`\\b${keyword}\\b`).test(text);
}

/**
 * Heuristic for "this is the last tap of a sensitive flow".
 *
 * A single prominent button near the bottom of a screen is the shape almost every
 * checkout, booking and compose screen converges on.
 */
function looksLikeFinalStep(node: UiNode, snapshot: ScreenSnapshot): boolean {
  if (!node.clickable) {
    return false;
  }
  const [, top, , bottom] = node.bounds;
  const height = bottom - top;
  if (height <= 0) {
    return false;
  }
  const screenBottom = snapshot.nodes.reduce(
    (max, other) => Math.max(max, other.bounds[3]),
    0,
  );
  if (screenBottom === 0) {
    return false;
  }
  const inLowerThird = top > screenBottom * 0.66;
  const clickableCount = snapshot.nodes.filter(other => other.clickable).length;
  return inLowerThird && clickableCount <= 12;
}

function findNode(
  snapshot: ScreenSnapshot,
  nodeId: number,
): UiNode | undefined {
  return snapshot.nodes.find(node => node.id === nodeId);
}
