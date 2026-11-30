import type { ScreenSnapshot, UiNode } from '../native/types';
import { saysInAnyScript } from './language';

/** Pure questions about a snapshot, shared by the loop, the policy and done-criteria. */

/** The text a user would read or hear for this control. */
export function labelOf(node: UiNode): string {
  return [node.text, node.desc].filter(Boolean).join(' ').trim();
}

/** What makes a control the same control on a later reading of the screen. */
export interface NodeIdentity {
  readonly text: string;
  readonly desc: string;
  readonly viewId: string;
  readonly className: string;
  /** Labels inside an unlabelled control, so rows are told apart by their content. */
  readonly inner: string;
}

export function identityOf(
  node: UiNode,
  snapshot: ScreenSnapshot,
): NodeIdentity {
  return {
    text: node.text ?? '',
    desc: node.desc ?? '',
    viewId: node.viewId ?? '',
    className: node.className ?? '',
    inner: descendants(node, snapshot).map(labelOf).join('|'),
  };
}

export function descendants(node: UiNode, snapshot: ScreenSnapshot): UiNode[] {
  const found: UiNode[] = [];
  const ids = new Set([node.id]);
  // Parents precede children in document order, so one pass is enough.
  for (const other of snapshot.nodes) {
    if (other.parentId !== undefined && ids.has(other.parentId)) {
      ids.add(other.id);
      found.push(other);
    }
  }
  return found;
}

/** The one node matching [identity], or undefined when there is none or several. */
export function findByIdentity(
  identity: NodeIdentity,
  snapshot: ScreenSnapshot,
): UiNode | undefined {
  const matches = snapshot.nodes.filter(node => {
    const other = identityOf(node, snapshot);
    return (
      other.text === identity.text &&
      other.desc === identity.desc &&
      other.viewId === identity.viewId &&
      other.className === identity.className &&
      other.inner === identity.inner
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function labelsOf(snapshot: ScreenSnapshot): string[] {
  return snapshot.nodes.map(labelOf).filter(Boolean);
}

/** Text already entered into fields: the message or destination about to be committed. */
export function draftsOf(snapshot: ScreenSnapshot): string[] {
  return snapshot.nodes
    .filter(node => node.editable && !node.password && node.text)
    .map(node => node.text ?? '');
}

/** True while the screen is visibly still arriving. */
export function isLoading(snapshot: ScreenSnapshot): boolean {
  if (snapshot.nodes.length === 0) {
    return true;
  }
  return (
    snapshot.nodes.length <= 12 &&
    snapshot.nodes.some(
      node =>
        node.className === 'ProgressBar' ||
        /^(loading|please wait|लोड हो रहा|ਲੋਡ ਹੋ ਰਿਹਾ)/i.test(labelOf(node)),
    )
  );
}

export type Interruption =
  | { readonly kind: 'back'; readonly what: string }
  | { readonly kind: 'click'; readonly nodeId: number; readonly what: string };

const INTERRUPTING =
  /\b(rate (this|our|us|the)|enjoying|leave a review|update available|new version|update (the )?app|turn on notifications|advertisement)\b|ऐप को रेट|अपडेट उपलब्ध|ਅੱਪਡੇਟ/i;

const DISMISS =
  /^(not now|no thanks|no, thanks|later|maybe later|remind me later|skip|close|dismiss|अभी नहीं|बाद में|बंद करें|ਹੁਣ ਨਹੀਂ|ਬਾਅਦ ਵਿੱਚ)$/i;

const SKIP_AD = /^(skip|skip ads?|skip ad in .*|विज्ञापन छोड़ें)$/i;

/**
 * Something in the way that is always safe to wave off.
 *
 * Permission and install prompts are backed out of, never answered: granting is the
 * user's decision, and tapping "Don't allow" twice would deny it permanently.
 */
export function findInterruption(
  snapshot: ScreenSnapshot,
): Interruption | null {
  if (
    /permissioncontroller|packageinstaller/.test(snapshot.packageName) &&
    snapshot.nodes.length > 0
  ) {
    return { kind: 'back', what: 'permission prompt' };
  }
  const clickable = snapshot.nodes.filter(node => node.clickable);
  const ad = clickable.find(
    node =>
      SKIP_AD.test(labelOf(node)) &&
      (/ad/i.test(labelOf(node)) || /skip_ad/.test(node.viewId ?? '')),
  );
  if (ad) {
    return { kind: 'click', nodeId: ad.id, what: 'ad' };
  }
  // Only small windows: a long page that mentions an update is content, not a dialog.
  if (
    snapshot.nodes.length <= 40 &&
    labelsOf(snapshot).some(label => INTERRUPTING.test(label))
  ) {
    const dismiss = clickable.find(node => DISMISS.test(labelOf(node)));
    if (dismiss) {
      return { kind: 'click', nodeId: dismiss.id, what: 'prompt' };
    }
  }
  return null;
}

/** Promotions and Shorts: never what someone asking for a song or video means. */
const NOT_A_RESULT =
  /(^|[^\p{L}])(ad|ads|sponsored|promoted|shorts?|विज्ञापन|प्रायोजित)([^\p{L}]|$)/iu;

function plain(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * The first ordinary result matching any of [wanted], once a search has been submitted.
 *
 * The box showing the query also contains the query, so anything that looks like it is passed
 * over, and an exact copy of the query is chosen only when nothing longer matches.
 */
export function findResult(
  snapshot: ScreenSnapshot,
  wanted: readonly string[],
  query: string,
): UiNode | undefined {
  const terms = wanted.map(plain).filter(Boolean);
  const results = snapshot.nodes.filter(node => {
    if (!node.clickable || node.editable) {
      return false;
    }
    if (/search|query|suggest|reel|short|chip/.test(node.viewId ?? '')) {
      return false;
    }
    const label = [node, ...descendants(node, snapshot)].map(labelOf).join(' ');
    return (
      !NOT_A_RESULT.test(label) &&
      terms.some(
        term => plain(label).includes(term) || saysInAnyScript(label, term),
      )
    );
  });
  return (
    results.find(node => plain(labelOf(node)) !== plain(query)) ?? results[0]
  );
}

/** True when a full player is showing; the docked mini player does not count. */
export function isPlayerShowing(snapshot: ScreenSnapshot): boolean {
  return snapshot.nodes.some(node => {
    const id = node.viewId ?? '';
    if (/mini|floaty|collapsed/i.test(id)) {
      return false;
    }
    return (
      /player|watch_|pause|time_bar|seek_bar/.test(id) ||
      /\bpause( video)?\b|रोकें|ਰੋਕੋ/i.test(labelOf(node)) ||
      (node.className === 'SeekBar' &&
        !/volume|brightness/i.test(labelOf(node)))
    );
  });
}
