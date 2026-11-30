import type { CallAction } from '../native/types';
import { normaliseSpeech } from './voiceIntent';

/**
 * The few things worth saying during a call, matched without the planner.
 *
 * Whole phrases only, never keywords: a call must not end because someone said "cut" in a
 * sentence meant for the other person.
 */
const PHRASES: Record<CallAction, readonly string[]> = {
  end: [
    'cut the call',
    'cut call',
    'end the call',
    'end call',
    'hang up',
    'disconnect',
    'disconnect the call',
    'call kaat do',
    'call kaato',
    'call kat do',
    'call cut karo',
    'call cut kar do',
    'call band karo',
    'call band kar do',
    'phone kaat do',
    'phone kat do',
    'phone rakh do',
    'phone band karo',
    // English, as the Hindi and Punjabi recognisers write it.
    'कट द कॉल',
    'कट कॉल',
    'एंड द कॉल',
    'एंड कॉल',
    'हैंग अप',
    'ਕੱਟ ਦ ਕਾਲ',
    'ਐਂਡ ਕਾਲ',
    'कॉल काट दो',
    'कॉल काटो',
    'कॉल कट करो',
    'कॉल कट कर दो',
    'कॉल बंद करो',
    'फोन काट दो',
    'फोन रख दो',
    'ਕਾਲ ਕੱਟ ਦਿਓ',
    'ਕਾਲ ਕੱਟ ਦੋ',
    'ਕਾਲ ਕੱਟੋ',
    'ਕਾਲ ਬੰਦ ਕਰੋ',
    'ਫੋਨ ਕੱਟ ਦਿਓ',
    'ਫੋਨ ਰੱਖ ਦਿਓ',
  ],
  speaker_on: [
    'speaker on',
    'speaker',
    'speaker on karo',
    'speaker on kar do',
    'speaker chalu karo',
    'speaker pe karo',
    'turn on speaker',
    'turn on the speaker',
    'स्पीकर ऑन',
    'स्पीकर ऑन करो',
    'स्पीकर चालू करो',
    'ਸਪੀਕਰ ਆਨ',
    'ਸਪੀਕਰ ਆਨ ਕਰੋ',
    'ਸਪੀਕਰ ਚਾਲੂ ਕਰੋ',
  ],
  speaker_off: [
    'speaker off',
    'speaker off karo',
    'speaker band karo',
    'turn off speaker',
    'turn off the speaker',
    'स्पीकर ऑफ',
    'स्पीकर बंद करो',
    'ਸਪੀਕਰ ਬੰਦ ਕਰੋ',
  ],
  mute: [
    'mute',
    'mute karo',
    'mute kar do',
    'mute the call',
    'mic band karo',
    'म्यूट',
    'म्यूट करो',
    'ਮਿਊਟ',
    'ਮਿਊਟ ਕਰੋ',
  ],
  unmute: [
    'unmute',
    'unmute karo',
    'unmute kar do',
    'mute hatao',
    'mic on karo',
    'अनम्यूट',
    'अनम्यूट करो',
    'म्यूट हटाओ',
    'ਅਨਮਿਊਟ',
    'ਅਨਮਿਊਟ ਕਰੋ',
    'ਮਿਊਟ ਹਟਾਓ',
  ],
  volume_up: [
    'volume up',
    'volume badhao',
    'volume badha do',
    'awaaz badhao',
    'awaaz badha do',
    'louder',
    'वॉल्यूम अप',
    'वॉल्यूम बढ़ाओ',
    'आवाज़ बढ़ाओ',
    'ਆਵਾਜ਼ ਵਧਾਓ',
    'ਵਾਲੀਅਮ ਵਧਾਓ',
  ],
  volume_down: [
    'volume down',
    'volume kam karo',
    'awaaz kam karo',
    'volume ghatao',
    'softer',
    'वॉल्यूम डाउन',
    'वॉल्यूम कम करो',
    'आवाज़ कम करो',
    'ਆਵਾਜ਼ ਘਟਾਓ',
    'ਵਾਲੀਅਮ ਘਟਾਓ',
  ],
};

/** Politeness that does not change what is being asked. */
const EDGES =
  /^(please|awaaz|zara|arre|ok|okay|प्लीज|जरा|ਜ਼ਰਾ)\s+|\s+(please|ji|na|प्लीज|जी|ਜੀ)$/;

/** Speech engines return any of several spellings; compare what they share. */
function key(text: string): string {
  let value = normaliseSpeech(text).replace(/਼/g, '');
  for (let i = 0; i < 3; i++) {
    value = value.replace(EDGES, '');
  }
  return value;
}

const TABLE = new Map<string, CallAction>(
  (Object.entries(PHRASES) as [CallAction, readonly string[]][]).flatMap(
    ([action, phrases]) =>
      phrases.map(phrase => [key(phrase), action] as [string, CallAction]),
  ),
);

/** The call action this utterance asks for, or null when it is anything else. */
export function matchCallCommand(text: string): CallAction | null {
  return TABLE.get(key(text)) ?? null;
}
