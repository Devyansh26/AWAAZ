import type { AgentSettings } from '../data/AgentConfig';
import type { ScreenSnapshot, UiNode } from '../native/types';
import { descendants } from './screen';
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
  'call',
  'dial',
  'voice call',
  'video call',
  // Punjabi, Gurmukhi
  'ਭੇਜੋ',
  'ਭੇਜ',
  'ਕਾਲ',
  'ਡਾਇਲ',
  'ਫੋਨ ਕਰੋ',
  'ਬੁੱਕ',
  'ਮਿਟਾਓ',
  'ਮਿਟਾ',
  'ਡਿਲੀਟ',
  'ਹਟਾਓ',
  'ਭੁਗਤਾਨ',
  'ਅਦਾ ਕਰੋ',
  'ਖਰੀਦੋ',
  'ਆਰਡਰ',
  'ਪੁਸ਼ਟੀ',
  'ਕਨਫਰਮ',
  'ਸਬਮਿਟ',
  'ਪੋਸਟ ਕਰੋ',
  'ਸਾਂਝਾ ਕਰੋ',
  'ਸ਼ੇਅਰ',
  'ਇੰਸਟਾਲ',
  'ਸਥਾਪਤ',
  'ਟ੍ਰਾਂਸਫਰ',
  'ਇਜਾਜ਼ਤ ਦਿਓ',
  'ਆਗਿਆ ਦਿਓ',
  // Send, in the other languages Awaaz listens in
  'পাঠান',
  'அனுப்பு',
  'పంపు',
  'पाठवा',
  'મોકલો',
  'ಕಳುಹಿಸಿ',
  'അയയ്ക്കുക',
  'بھیجیں',
  // Hindi, Devanagari
  'भेजें',
  'भेजो',
  'कॉल',
  'डायल',
  'भुगतान',
  'बुक',
  'खरीदें',
  'ऑर्डर',
  'पुष्टि',
  'हटाएं',
  'डिलीट',
  'मिटाएं',
  'कन्फर्म',
  'सबमिट',
  'साझा करें',
  'शेयर',
  'पोस्ट करें',
  'इंस्टॉल',
  'ट्रांसफर',
  'अनुमति दें',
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
  'call history',
  'call log',
  'order history',
  'my orders',
  'past orders',
  'booking history',
  'my bookings',
  'payment methods',
  'payment history',
  'delete account?', // a menu entry leading to a confirm screen
  'share app',
  'कॉल इतिहास',
  'कॉल लॉग',
  'ऑर्डर इतिहास',
  'ਕਾਲ ਇਤਿਹਾਸ',
  'ਕਾਲ ਲੌਗ',
  'post notifications',
];

/** Resource-id words that commit, for icon buttons with no label at all. */
const COMMIT_ID_WORDS =
  /(^|_)(send|call|dial|pay|book|buy|post|submit|delete|checkout)(_|$)/;

/** Dialers place calls from list rows, so nearly every tap in one is a commit. */
const DIALER_PACKAGES = /\.(dialer|incallui)$|^com\.android\.phone$/;

const DIALER_NAVIGATION =
  /^(search|contacts|favou?rites|recents|keypad|back|navigate up|clear|close)\b|^(खोजें?|संपर्क|ਖੋਜੋ?|ਸੰਪਰਕ)$/i;

/** Fields where the keyboard's action key searches rather than sends. */
const SEARCH_FIELD =
  /search|url|address bar|location_bar|omnibox|where to|destination|खोज|ਖੋਜ/i;

/** Fields where it sends, whatever else they say. */
const MESSAGE_FIELD = /message|compose|reply|comment|chat|संदेश|ਸੁਨੇਹਾ/i;

/** A nested label longer than this is content, not a button. */
const MAX_NESTED_LABEL = 24;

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

    if (
      subGoal?.kind === 'describe_screen' &&
      !READ_ONLY_ACTIONS.has(action.kind)
    ) {
      return {
        kind: 'block',
        reason: 'This task only reads the screen. Nothing may be touched.',
      };
    }

    // The keyboard's action key is Send in many chat apps, so outside a search field it
    // would commit without ever touching a button.
    if (action.kind === 'type_text' && action.args.submit) {
      const node = findNode(snapshot, action.args.nodeId);
      const field = `${node?.viewId ?? ''} ${node?.hint ?? ''} ${
        node?.desc ?? ''
      }`;
      // The field's own text counts only while it is not something already typed.
      const isSearch =
        SEARCH_FIELD.test(field) ||
        (!subGoal?.sensitive && SEARCH_FIELD.test(node?.text ?? ''));
      if (!node || !isSearch || MESSAGE_FIELD.test(field)) {
        return {
          kind: 'block',
          reason:
            'Submitting is only allowed in a search or address field. Type with submit=false, then use the button on screen.',
        };
      }
    }

    if (action.kind === 'swipe') {
      const { x1, y1, x2, y2 } = action.args;
      const startsOnCommit = snapshot.nodes.some(
        node => contains(node, x1, y1) && commits(node, snapshot),
      );
      const sideways = Math.abs(x2 - x1) > Math.abs(y2 - y1);
      if (startsOnCommit || (subGoal?.sensitive && sideways)) {
        return {
          kind: 'block',
          reason:
            'That swipe could confirm something. Stage the action instead.',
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
    if (
      DIALER_PACKAGES.test(snapshot.packageName) &&
      !node.editable &&
      !DIALER_NAVIGATION.test(label.trim())
    ) {
      return {
        kind: 'stage',
        reason: `Tapping "${label.trim()}" in the phone app may place a call. Stage it instead.`,
      };
    }

    if (commits(node, snapshot)) {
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

const READ_ONLY_ACTIONS: ReadonlySet<AgentAction['kind']> = new Set([
  'wait',
  'remember',
  'request_screenshot',
  'ask_user',
  'goal_done',
  'finish',
  'fail',
]);

/** The text a user would read on this control. */
export function nodeLabel(node: UiNode): string {
  const own = [node.text, node.desc].filter(Boolean).join(' ');
  return (own || node.hint || '').toLowerCase();
}

/**
 * True when tapping this node would commit something.
 *
 * Looks past the node itself, because apps put the label on a child of the thing that is
 * clickable, or on a label inside it, or only in the resource id of an icon.
 */
function commits(node: UiNode, snapshot: ScreenSnapshot): boolean {
  if (isCommitLabel(nodeLabel(node))) {
    return true;
  }
  const nested = (other: UiNode): boolean => {
    const label = nodeLabel(other);
    return label.length <= MAX_NESTED_LABEL && isCommitLabel(label);
  };
  if (
    !nodeLabel(node) &&
    (COMMIT_ID_WORDS.test(node.viewId ?? '') ||
      descendants(node, snapshot).some(
        child => !child.clickable && nested(child),
      ))
  ) {
    return true;
  }
  if (!node.clickable) {
    // The tap will land on the nearest clickable ancestor.
    let parent = snapshot.nodes.find(n => n.id === node.parentId);
    while (parent && !parent.clickable) {
      const next = parent.parentId;
      parent = snapshot.nodes.find(n => n.id === next);
    }
    return (
      parent !== undefined &&
      (nested(parent) || COMMIT_ID_WORDS.test(parent.viewId ?? ''))
    );
  }
  return false;
}

function contains(node: UiNode, x: number, y: number): boolean {
  const [left, top, right, bottom] = node.bounds;
  return (
    (node.clickable ?? false) &&
    x >= left &&
    x <= right &&
    y >= top &&
    y <= bottom
  );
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
  if (BENIGN_PHRASES.some(phrase => fold(text).includes(fold(phrase)))) {
    return false;
  }
  return COMMIT_KEYWORDS.some(keyword => matchesKeyword(text, keyword));
}

/**
 * One spelling per word: a dot below a letter may be part of it or a mark of its own, and
 * apps disagree, so both compare equal without it. Chandrabindu likewise.
 */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u093C\u0A3C]/g, '')
    .replace(/\u0901/g, '\u0902');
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
    return fold(text).includes(fold(keyword));
  }
  // Devanagari has no ASCII word boundaries, so fall back to substring for non-Latin.
  if (!/^[a-z]+$/.test(keyword)) {
    return fold(text).includes(fold(keyword));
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
