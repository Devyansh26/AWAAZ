import type { ScreenSnapshot, UiNode } from '../native/types';
import { isLatin, showsName, transliterate } from './language';
import type { SubGoal } from './types';

/**
 * What may be typed where.
 *
 * Searches are typed in English, in Latin letters, whatever language was spoken. A message to
 * a person keeps the words and script it was dictated in. Both are enforced here rather than
 * asked for, because the model sometimes does what the sentence looks like instead.
 */
const SEARCH =
  /search|url|address|location_bar|omnibox|where to|destination|query|find|खोज|ढूंढ|ਖੋਜ|ਲੱਭ/i;

const MESSAGE =
  /message|compose|reply|comment|entry|chat|संदेश|मैसेज|ਸੁਨੇਹਾ|ਮੈਸੇਜ/i;

/** Tasks in which every field is somewhere to search. */
const SEARCHING: ReadonlySet<SubGoal['kind']> = new Set([
  'play_media',
  'web_answer',
  'ride',
]);

export function isMessageField(node: UiNode): boolean {
  return MESSAGE.test(`${node.hint ?? ''} ${node.viewId ?? ''}`);
}

export function isSearchField(
  node: UiNode | undefined,
  subGoal: SubGoal,
  submit: boolean,
): boolean {
  const label = `${node?.hint ?? ''} ${node?.viewId ?? ''} ${node?.desc ?? ''}`;
  if (SEARCH.test(label)) {
    return true;
  }
  if (node && isMessageField(node)) {
    return false;
  }
  return submit || SEARCHING.has(subGoal.kind);
}

/** The text to type instead of [text], which is usually [text] itself. */
export function textToType(
  text: string,
  nodeId: number,
  submit: boolean,
  subGoal: SubGoal,
  snapshot: ScreenSnapshot,
): string {
  const node = snapshot.nodes.find(candidate => candidate.id === nodeId);

  if (!isSearchField(node, subGoal, submit)) {
    // Dictated words go to the person exactly as they were said.
    const isBody =
      subGoal.kind === 'message' &&
      subGoal.messageBody !== undefined &&
      (!node || isMessageField(node));
    return isBody ? subGoal.messageBody ?? text : text;
  }
  if (isLatin(text)) {
    return text;
  }
  // A contact may be saved in either script, so the name is searched for as it was given.
  if (
    (subGoal.kind === 'message' || subGoal.kind === 'call') &&
    subGoal.contactName &&
    showsName(text, subGoal.contactName)
  ) {
    return text;
  }
  return subGoal.searchQueryEnglish ?? transliterate(text);
}
