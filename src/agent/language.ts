/**
 * Which language someone spoke, and how to write it in Latin letters.
 *
 * Nothing here is a setting: it works on one utterance at a time, so a person who changes
 * language between two sentences, or within one, is never stuck in the first.
 */

/** Scripts of India, by Unicode block. `ur` uses the Arabic block. */
const SCRIPTS: readonly (readonly [string, RegExp])[] = [
  ['hi', /[ऀ-ॿ]/g],
  ['bn', /[ঀ-৿]/g],
  ['pa', /[਀-੿]/g],
  ['gu', /[઀-૿]/g],
  ['or', /[଀-୿]/g],
  ['ta', /[஀-௿]/g],
  ['te', /[ఀ-౿]/g],
  ['kn', /[ಀ-೿]/g],
  ['ml', /[ഀ-ൿ]/g],
  ['ur', /[؀-ۿ]/g],
];

const list = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/));

/** Everyday words that are not English. Loan words such as "video" decide nothing. */
const HINGLISH = list(
  `hai hain ho hoon hun ka ki ke ko se mein main mujhe mera meri mere tum aap kya kaise kab
   kahan kyun nahi nahin haan aur lekin karo kar karna kardo do dijiye kholo chalao chala
   bolo batao bhejo lagao lagado badhao ghatao band chalu par pe wala wali gaana gana mausam
   subah shaam raat kal aaj abhi der aaunga aaungi raha rahi rahe yeh woh sab koi kuch dekho
   dikhao suno sunao`,
);

const PUNJABI_LATIN = list(
  `da di de nu nun ne te ton vich wich main mainu menu tusi tussi sanu saanu kiddan kidda
   haanji hanji karo kholo khol chalao chala dasso dass das lao laa gaana gal karan rihaa
   reha rahe han hega haiga naal nal ja jao oh eh ehda ki kithe kithon kadon changa vadhao
   ghatao bhejo deyo dio diyo kardo koi hun laao sunna`,
);

/** Words only a Punjabi speaker would use; the rest of that list is shared with Hindi. */
const PUNJABI_ONLY = list(
  `nu nun vich wich mainu menu tusi tussi sanu saanu kiddan kidda dasso ton naal haiga hega
   kithe kithon kadon deyo dio diyo rihaa vadhao ehda`,
);

const MARATHI =
  /(^|\s)(आहे|आहेत|मला|माझ[ाीे]|करा|सांगा|उघडा|लावा|काय|नाही)(?=\s|$)/;

/** Codes Awaaz has its own sentences for. Anything else is handled by the model alone. */
export type LanguageCode = string;

/**
 * A first guess from the words alone, used until the planner has read them.
 *
 * Only a guess: a Hindi recogniser writes spoken English in Devanagari, which looks like
 * Hindi here and is recognised for what it is by the planner.
 */
export function detectLanguage(text: string): LanguageCode {
  let best = '';
  let most = 0;
  for (const [code, pattern] of SCRIPTS) {
    const count = text.match(pattern)?.length ?? 0;
    if (count > most) {
      best = code;
      most = count;
    }
  }
  const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
  if (most > 0 && most * 2 >= latin) {
    return best === 'hi' && MARATHI.test(text) ? 'mr' : best;
  }

  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const score = (set: ReadonlySet<string>): number =>
    words.filter(word => set.has(word)).length;
  if (score(PUNJABI_ONLY) > 0 && score(PUNJABI_LATIN) >= score(HINGLISH)) {
    return 'pa-latn';
  }
  // One such word can occur in English ("do", "main"); a fifth of a sentence cannot.
  const hindi = score(HINGLISH);
  return hindi > 0 && hindi * 5 >= words.length && !isEnglish(words)
    ? 'hinglish'
    : 'en';
}

const ENGLISH = list(
  `the a an is are was what when where who how please open play search send call tell show
   to of for in on my me you it this that and with turn set increase`,
);

function isEnglish(words: readonly string[]): boolean {
  const english = words.filter(word => ENGLISH.has(word)).length;
  const hindi = words.filter(word => HINGLISH.has(word)).length;
  return english > hindi;
}

/** True when every letter is Latin. Digits, punctuation and emoji do not count. */
export function isLatin(text: string): boolean {
  return !/[^\P{L}\p{Script=Latin}]/u.test(text);
}

// --- Writing Indian scripts in Latin letters --------------------------------------------

/**
 * Letters by position within a script's block.
 *
 * The Indian scripts' Unicode blocks were laid out in parallel, so one table serves nine of
 * them: the same sound sits at the same offset in each.
 */
const VOWELS: Record<number, string> = {
  0x05: 'a',
  0x06: 'aa',
  0x07: 'i',
  0x08: 'i',
  0x09: 'u',
  0x0a: 'u',
  0x0b: 'ri',
  0x0d: 'e',
  0x0e: 'e',
  0x0f: 'e',
  0x10: 'ai',
  0x11: 'o',
  0x12: 'o',
  0x13: 'o',
  0x14: 'au',
};

const CONSONANTS: Record<number, string> = {
  0x15: 'k',
  0x16: 'kh',
  0x17: 'g',
  0x18: 'gh',
  0x19: 'n',
  0x1a: 'ch',
  0x1b: 'chh',
  0x1c: 'j',
  0x1d: 'jh',
  0x1e: 'n',
  0x1f: 't',
  0x20: 'th',
  0x21: 'd',
  0x22: 'dh',
  0x23: 'n',
  0x24: 't',
  0x25: 'th',
  0x26: 'd',
  0x27: 'dh',
  0x28: 'n',
  0x29: 'n',
  0x2a: 'p',
  0x2b: 'ph',
  0x2c: 'b',
  0x2d: 'bh',
  0x2e: 'm',
  0x2f: 'y',
  0x30: 'r',
  0x31: 'r',
  0x32: 'l',
  0x33: 'l',
  0x34: 'l',
  0x35: 'v',
  0x36: 'sh',
  0x37: 'sh',
  0x38: 's',
  0x39: 'h',
  0x58: 'q',
  0x59: 'kh',
  0x5a: 'g',
  0x5b: 'z',
  0x5c: 'r',
  0x5d: 'rh',
  0x5e: 'f',
  0x5f: 'y',
};

const SIGNS: Record<number, string> = {
  0x3e: 'a',
  0x3f: 'i',
  0x40: 'i',
  0x41: 'u',
  0x42: 'u',
  0x43: 'ri',
  0x45: 'e',
  0x46: 'e',
  0x47: 'e',
  0x48: 'ai',
  0x49: 'o',
  0x4a: 'o',
  0x4b: 'o',
  0x4c: 'au',
};

const VIRAMA = 0x4d;
const NUKTA = 0x3c;
/** Gurmukhi's own nasal and doubling signs. */
const TIPPI = 0x70;
const ADDAK = 0x71;

/**
 * Writes Indian-script text in Latin letters, the way people type it.
 *
 * A fallback: the planner knows that डेस्पासिटो is "Despacito" and this does not. It is for
 * comparing names, and for never typing the wrong script when the planner slips.
 */
export function transliterate(text: string): string {
  let out = '';
  let inherent = false;
  const flush = (): void => {
    if (inherent) {
      out += 'a';
      inherent = false;
    }
  };
  for (const char of text.normalize('NFC')) {
    const code = char.codePointAt(0) ?? 0;
    const offset = code >= 0x0900 && code <= 0x0d7f ? code % 0x80 : -1;
    if (offset < 0) {
      // The last consonant of a word is spoken without its vowel.
      inherent = false;
      out += char;
      continue;
    }
    const consonant = CONSONANTS[offset];
    const vowel = VOWELS[offset];
    const sign = SIGNS[offset];
    if (consonant !== undefined) {
      flush();
      out += consonant;
      inherent = true;
    } else if (sign !== undefined) {
      out += sign;
      inherent = false;
    } else if (offset === VIRAMA) {
      inherent = false;
    } else if (vowel !== undefined) {
      flush();
      out += vowel;
    } else if (offset === 0x01 || offset === 0x02 || offset === TIPPI) {
      flush();
      out += 'n';
    } else if (offset !== NUKTA && offset !== ADDAK) {
      flush();
    }
    if (offset === 0x64 || offset === 0x65) {
      out += '.';
    }
    if (offset >= 0x66 && offset <= 0x6f) {
      out += String(offset - 0x66);
    }
  }
  return out;
}

/**
 * How a word sounds, roughly: consonants only, with the spellings people mix up made equal.
 * राहुल, ਰਾਹੁਲ, Rahul and Raahul all come out the same.
 */
export function soundKey(text: string): string {
  return transliterate(text)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(word =>
      word
        .replace(/ph/g, 'f')
        .replace(/w/g, 'v')
        .replace(/ck|q/g, 'k')
        .replace(/z/g, 'j')
        .replace(/(.)h/g, '$1')
        .replace(/(?!^)[aeiouy]/g, '')
        .replace(/(.)\1+/g, '$1'),
    )
    .join(' ');
}

/** True when [label] shows [name], in whichever script either is written. */
export function showsName(label: string, name: string): boolean {
  const wanted = soundKey(name).split(' ').filter(Boolean);
  const words = new Set(soundKey(label).split(' '));
  return wanted.length > 0 && wanted.every(word => words.has(word));
}

/**
 * True when a label in an Indian script says [text], written in Latin letters.
 *
 * Too loose for short words, so those match only exactly, elsewhere.
 */
export function saysInAnyScript(label: string, text: string): boolean {
  const wanted = soundKey(text);
  return (
    !isLatin(label) &&
    wanted.replace(/ /g, '').length >= 3 &&
    ` ${soundKey(label)} `.includes(` ${wanted} `)
  );
}

// --- App names ---------------------------------------------------------------------------

/** What people call apps in their own script. Labels on the phone are nearly always English. */
const APPS: readonly (readonly [string, readonly string[]])[] = [
  [
    'YouTube',
    [
      'यूट्यूब',
      'यू ट्यूब',
      'ਯੂਟਿਊਬ',
      'ਯੂ ਟਿਊਬ',
      'ইউটিউব',
      'யூடியூப்',
      'యూట్యూబ్',
      'યુટ્યુબ',
    ],
  ],
  [
    'WhatsApp',
    [
      'व्हाट्सएप',
      'व्हाट्सऐप',
      'वॉट्सऐप',
      'वाट्सएप',
      'ਵਟਸਐਪ',
      'ਵਟਸਐਪ',
      'ਵਾਟਸਐਪ',
      'হোয়াটসঅ্যাপ',
      'வாட்ஸ்அப்',
      'వాట్సాప్',
      'વોટ્સએપ',
    ],
  ],
  ['Chrome', ['क्रोम', 'ਕ੍ਰੋਮ', 'ਕਰੋਮ', 'ক্রোম', 'குரோம்', 'క్రోమ్', 'ક્રોમ']],
  ['Clock', ['घड़ी', 'क्लॉक', 'ਘੜੀ', 'ਕਲਾਕ']],
  ['Settings', ['सेटिंग', 'सेटिंग्स', 'ਸੈਟਿੰਗ', 'ਸੈਟਿੰਗਾਂ', 'ਸੈਟਿੰਗਜ਼']],
  ['Phone', ['फोन', 'फ़ोन', 'ਫੋਨ', 'ਫ਼ੋਨ']],
  ['Contacts', ['संपर्क', 'कॉन्टैक्ट्स', 'ਸੰਪਰਕ']],
  ['Messages', ['मैसेज', 'संदेश', 'ਮੈਸੇਜ', 'ਸੁਨੇਹੇ']],
  ['Camera', ['कैमरा', 'ਕੈਮਰਾ']],
  ['Photos', ['फोटो', 'फ़ोटो', 'गैलरी', 'ਫੋਟੋ', 'ਗੈਲਰੀ']],
  ['Maps', ['मैप', 'मैप्स', 'नक्शा', 'ਮੈਪ', 'ਨਕਸ਼ਾ']],
  ['Uber', ['उबर', 'ऊबर', 'ਉਬਰ']],
  ['Ola', ['ओला', 'ਓਲਾ']],
  ['Instagram', ['इंस्टाग्राम', 'ਇੰਸਟਾਗ੍ਰਾਮ']],
  ['Facebook', ['फेसबुक', 'फ़ेसबुक', 'ਫੇਸਬੁੱਕ']],
  ['Gmail', ['जीमेल', 'ਜੀਮੇਲ']],
  ['Calculator', ['कैलकुलेटर', 'ਕੈਲਕੁਲੇਟਰ']],
];

const appKey = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[़਼\s]/g, '')
    .toLowerCase();

const APP_BY_NAME = new Map(
  APPS.flatMap(([english, names]) =>
    names.map(name => [appKey(name), english] as const),
  ),
);

/** The name to look an app up by. Latin names pass through untouched. */
export function englishAppName(name: string): string {
  if (isLatin(name)) {
    return name;
  }
  return APP_BY_NAME.get(appKey(name)) ?? transliterate(name);
}

// --- Before anything has been said ---------------------------------------------------------

/**
 * The phone's own language, for what must be said before the user has spoken.
 *
 * Only for that: from the first transcript on, the user's words decide.
 */
export function deviceLanguage(): LanguageCode {
  const locale = Intl.DateTimeFormat().resolvedOptions().locale ?? '';
  const code = locale.toLowerCase().split('-')[0] ?? '';
  return code === 'pa' || code === 'en' ? code : 'hi';
}

/** Where the Android recogniser starts: it copes with Hinglish and Indian English too. */
export const FIRST_LOCALE = 'hi-IN';

/** Languages the recogniser is asked to tell apart, where it can. */
export const LISTEN_LOCALES: readonly string[] = [
  'hi-IN',
  'en-IN',
  'pa-IN',
  'bn-IN',
  'ta-IN',
  'te-IN',
  'mr-IN',
  'gu-IN',
  'kn-IN',
  'ml-IN',
  'ur-IN',
];
