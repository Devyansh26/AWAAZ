/**
 * What a spoken answer means.
 *
 * Yes commits something irreversible, so the rule is asymmetric: one refusal word anywhere
 * wins, while yes needs a yes-word and nothing that is not a known filler. "Haan, but first
 * tell Rahul" is therefore unclear, and unclear commits nothing.
 */
export type VoiceIntent = 'yes' | 'no' | 'stop' | 'unclear';

const words = (list: string): ReadonlySet<string> =>
  new Set(list.split(/\s+/).map(normalise).filter(Boolean));

const STOP = words(
  `stop ruko ruk rukiye rukna roko rok cancel bas bass band abort
   रुको रुक रुकिए रुकिये रोको बस बंद कैंसल कैंसिल स्टॉप
   ਰੁਕੋ ਰੁਕ ਰੋਕੋ ਬੱਸ ਬਸ ਬੰਦ ਕੈਂਸਲ ਸਟਾਪ
   থামো থামুন நிறுத்து ఆపు थांब थांबा રોકો ನಿಲ್ಲಿಸು നിർത്തൂ روکو رکو`,
);

const NO = words(
  `no nope nah nahi nahin nahii nai naa na mat dont not never
   नहीं नही नहि ना मत नको नाही नो
   ਨਹੀਂ ਨਹੀ ਨਾ ਨਾਂ ਮਤ ਨੋ
   না வேண்டாம் இல்லை వద్దు కాదు ના નહીં ಬೇಡ ಇಲ್ಲ വേണ്ട ഇല്ല نہیں مت`,
);

const YES = words(
  `yes yeah yep yup ya ok okay sure right haan han haa ha haanji ji jee bilkul
   bhejo bhej bhejdo send theek thik sahi done proceed
   हाँ हां हा हाँजी जी बिल्कुल भेजो भेज भेजिए ठीक सही ओके यस सेंड
   ਹਾਂ ਹਾਂਜੀ ਜੀ ਬਿਲਕੁਲ ਭੇਜੋ ਭੇਜ ਠੀਕ ਸਹੀ ਓਕੇ ਯੈੱਸ
   হ্যাঁ ஆம் ஆமா అవును हो હા ಹೌದು അതെ ہاں`,
);

/** Agreement only as a pair: "kar do" is a yes, "kar" alone is not. */
const YES_PHRASES = [
  'kar do',
  'kardo',
  'kar dijiye',
  'kar de',
  'go ahead',
  'do it',
  'bhej do',
  'कर दो',
  'करदो',
  'कर दीजिए',
  'भेज दो',
  'ਕਰ ਦਿਓ',
  'ਕਰ ਦੋ',
  'ਭੇਜ ਦਿਓ',
].map(normalise);

/** The card's own button label; see [AnswerOptions.screenReader]. */
const CONFIRM = words('confirm confirmed कन्फर्म कन्फ़र्म ਕਨਫਰਮ');

const FILLER = words(
  `please do it de dijiye hai hain kar karo kardo go ahead the message um uh umm hmm
   arre are acha achha accha toh to bhai beta awaaz aawaz now abhi
   दो दीजिए है हैं कर करो करदो अच्छा अरे तो भाई बेटा आवाज़ अभी
   ਦਿਓ ਦੋ ਹੈ ਕਰ ਕਰੋ ਅੱਛਾ ਹੁਣੇ`,
);

/** Lower case, one spelling per word, no punctuation. */
function normalise(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[.,!?;:"“”…।॥-]/g, ' ')
    .replace(/ँ/g, 'ं')
    .replace(/़/g, '')
    .replace(/([a-z])\1{2,}/g, '$1$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(text: string): string[] {
  return normalise(text).split(' ').filter(Boolean);
}

export interface AnswerOptions {
  /**
   * TalkBack is on. It may read the Confirm button into the microphone, so "confirm" on its
   * own is not accepted as the user's voice.
   */
  readonly screenReader?: boolean;
}

/** Reads an answer to a yes/no question. */
export function interpretAnswer(
  text: string,
  options: AnswerOptions = {},
): VoiceIntent {
  const parts = tokens(text);
  if (parts.length === 0) {
    return 'unclear';
  }
  if (parts.some(part => STOP.has(part))) {
    return 'stop';
  }
  if (parts.some(part => NO.has(part))) {
    return 'no';
  }
  const isYes = (part: string): boolean =>
    YES.has(part) || (!options.screenReader && CONFIRM.has(part));
  const joined = ` ${parts.join(' ')} `;
  const agrees =
    parts.some(isYes) ||
    YES_PHRASES.some(phrase => joined.includes(` ${phrase} `));
  return agrees && parts.every(part => isYes(part) || FILLER.has(part))
    ? 'yes'
    : 'unclear';
}

/**
 * True for a spoken stop during a run.
 *
 * The whole utterance must be a stop: media playing aloud, or a sentence that happens to
 * contain "band", must not end the run. While Awaaz is talking the recogniser also hears
 * Awaaz, so there [ownSpeech] allows a stop at the end of that echo — unless Awaaz's own
 * sentence contains a stop word, when nothing can be concluded.
 */
export function isStopCommand(text: string, ownSpeech = ''): boolean {
  const parts = tokens(text);
  const last = parts.at(-1);
  if (!last) {
    return false;
  }
  if (
    ownSpeech &&
    STOP.has(last) &&
    !tokens(ownSpeech).some(part => STOP.has(part))
  ) {
    return true;
  }
  return (
    parts.length <= 3 &&
    parts.some(part => STOP.has(part)) &&
    parts.every(part => STOP.has(part) || FILLER.has(part))
  );
}

export { normalise as normaliseSpeech };
