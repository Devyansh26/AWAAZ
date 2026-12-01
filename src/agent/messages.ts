import { detectLanguage, isLatin } from './language';
import type { LlmErrorKind } from './LlmClient';

/**
 * Everything Awaaz itself says, as opposed to what the model says.
 *
 * Short sentences, no jargon: these are heard, not read, by people who may not see the
 * screen. Languages without their own table fall back to Hindi; the model's own replies
 * still come back in the language the user spoke.
 */
export interface Messages {
  listening: string;
  thinking: string;
  opening(app: string): string;
  notHeard: string;
  alreadyWorking: string;
  locked: string;
  noVoice: string;
  noListening: string;
  confirmTitle: string;
  confirmQuestion(summary: string): string;
  confirmAgain: string;
  confirmButton: string;
  cancelButton: string;
  stopButton: string;
  stepQuestion(step: string): string;
  committing: string;
  done: string;
  stopped: string;
  nothingSent: string;
  couldNotFinish: string;
  commitFailed: string;
  partlyDone: string;
  replanning: string;
  blockedApp: string;
  /** No way to reach a model: neither an Awaaz server URL nor an Azure key. */
  noKey: string;
  /** The confirmation's subject. [body] is quoted exactly as it will be sent. */
  messageTo(who: string, body: string): string;
  callTo(who: string): string;
  playing(title: string): string;
  stuck: string;
  noCallVoice: string;
  callEnded: string;
  speakerOn: string;
  speakerOff: string;
  muted: string;
  unmuted: string;
  volumeChanged: string;
  callFailed: string;
  endButton: string;
  muteButton: string;
  speakerButton: string;
  closeButton: string;
  working: string;
  confirmed: string;
  errors: Record<'auth' | 'network' | 'busy' | 'setup' | 'other', string>;
  scenario: Record<ScenarioKind, string>;
}

/** What sort of task a sub-goal is. Selects its done-criteria and failure message. */
export const SCENARIO_KINDS = [
  'play_media',
  'web_answer',
  'message',
  'call',
  'alarm',
  'toggle',
  'volume',
  'ride',
  'describe_screen',
  'other',
] as const;

export type ScenarioKind = (typeof SCENARIO_KINDS)[number];

const en: Messages = {
  messageTo: (who, body) => `Message to ${who}: “${body}”`,
  callTo: who => `Call ${who}`,
  listening: 'Speak.',
  thinking: 'One moment.',
  opening: app => `Opening ${app}.`,
  notHeard: 'I did not catch that.',
  alreadyWorking: 'I am already working. Say stop to cancel.',
  locked: 'Please unlock the phone first.',
  noVoice: 'This phone has no voice for that language. I will speak English.',
  noListening:
    'This phone cannot listen in that language. Please speak Hindi or English.',
  confirmTitle: 'Is this right?',
  confirmQuestion: summary => `${summary}. Shall I do it? Say yes or no.`,
  confirmAgain: 'I did not understand. Say yes or no.',
  confirmButton: 'Confirm',
  cancelButton: 'Cancel',
  stopButton: 'Stop',
  stepQuestion: step => `Next: ${step}. Say yes or no.`,
  committing: 'Doing it now.',
  done: 'Done.',
  stopped: 'Stopped.',
  nothingSent: 'Cancelled — nothing was sent or booked.',
  couldNotFinish: 'I could not finish this.',
  commitFailed: 'Some of it did not go through. Please check.',
  partlyDone: 'I finished what I could, but some steps did not work.',
  replanning: 'Trying another way.',
  blockedApp:
    'This app is on the blocked list for your safety. Please do this yourself.',
  noKey: 'Please add the Awaaz server in Settings first.',
  errors: {
    auth: 'The API key is not working. Please check it in Settings.',
    network: 'There is no internet. Please check the connection.',
    busy: 'The service is busy. Please try again in a minute.',
    setup: 'The AI settings are not right. Please check Settings.',
    other: 'Something went wrong. Please try again.',
  },
  scenario: {
    play_media: 'I could not start playing it.',
    web_answer: 'I could not find the answer.',
    message: 'I could not prepare the message. Nothing was sent.',
    call: 'I could not prepare the call. Nobody was called.',
    alarm: 'I could not confirm the alarm. Please check the clock.',
    toggle: 'I could not change that setting.',
    volume: 'I could not change the volume.',
    ride: 'I could not prepare the cab. Nothing was booked.',
    describe_screen: 'I could not read this screen.',
    other: 'I could not finish this.',
  },
  playing: title => `${title} is playing.`,
  stuck: 'I am going in circles, so I stopped.',
  noCallVoice: 'Voice does not work during this call. Please use the buttons.',
  callEnded: 'Call ended.',
  speakerOn: 'Speaker on.',
  speakerOff: 'Speaker off.',
  muted: 'Muted.',
  unmuted: 'Unmuted.',
  volumeChanged: 'Volume changed.',
  callFailed: 'I could not do that on this call.',
  endButton: 'End call',
  muteButton: 'Mute',
  speakerButton: 'Speaker',
  closeButton: 'Close',
  working: 'Working',
  confirmed: 'Done',
};

const hinglish: Messages = {
  messageTo: (who, body) => `${who} ko bhejna hai: “${body}”`,
  callTo: who => `${who} ko call karna hai`,
  listening: 'Boliye.',
  thinking: 'Ek minute.',
  opening: app => `${app} khol raha hoon.`,
  notHeard: 'Samajh nahi aaya.',
  alreadyWorking: 'Main kaam kar raha hoon. Rokne ke liye ruko boliye.',
  locked: 'Pehle phone unlock kijiye.',
  noVoice:
    'Is phone mein us bhasha ki awaaz nahi hai. Main Hindi mein bolunga.',
  noListening:
    'Yeh phone us bhasha mein sun nahi sakta. Hindi ya English mein boliye.',
  confirmTitle: 'Pakka karein',
  confirmQuestion: summary => `${summary}. Kar doon? Haan ya nahi boliye.`,
  confirmAgain: 'Samajh nahi aaya. Haan ya nahi boliye.',
  confirmButton: 'Confirm',
  cancelButton: 'Cancel',
  stopButton: 'Ruko',
  stepQuestion: step => `Agla kadam: ${step}. Haan ya nahi boliye.`,
  committing: 'Kar raha hoon.',
  done: 'Ho gaya.',
  stopped: 'Ruk gaya.',
  nothingSent: 'Cancel kar diya. Kuch bheja ya book nahi hua.',
  couldNotFinish: 'Yeh kaam poora nahi ho paaya.',
  commitFailed: 'Kuch kaam nahi ho paaya. Kripya dekh lijiye.',
  partlyDone: 'Jitna ho saka kar diya, kuch kaam nahi hua.',
  replanning: 'Doosra tareeka try kar raha hoon.',
  blockedApp: 'Suraksha ke liye yeh app band hai. Yeh kaam khud kijiye.',
  noKey: 'Pehle Settings mein Awaaz server daalein.',
  errors: {
    auth: 'API key kaam nahi kar rahi. Settings mein dekhiye.',
    network: 'Internet nahi chal raha. Connection dekhiye.',
    busy: 'Service abhi busy hai. Thodi der baad try kijiye.',
    setup: 'AI ki settings sahi nahi hain. Settings dekhiye.',
    other: 'Kuch gadbad ho gayi. Dobara try kijiye.',
  },
  scenario: {
    play_media: 'Chala nahi paaya.',
    web_answer: 'Jawab nahi mil paaya.',
    message: 'Message taiyaar nahi ho paaya. Kuch nahi bheja.',
    call: 'Call nahi lag paayi. Kisi ko phone nahi kiya.',
    alarm: 'Alarm pakka nahi ho paaya. Clock dekh lijiye.',
    toggle: 'Yeh setting badal nahi paayi.',
    volume: 'Volume badal nahi paayi.',
    ride: 'Cab taiyaar nahi ho paayi. Kuch book nahi hua.',
    describe_screen: 'Yeh screen padh nahi paaya.',
    other: 'Yeh kaam poora nahi ho paaya.',
  },
  playing: title => `${title} chal raha hai`,
  stuck: 'Baar baar wahi ho raha hai, isliye ruk gaya.',
  noCallVoice: 'Call ke dauran awaaz kaam nahi kar rahi, bubble dabayein.',
  callEnded: 'Call kaat di.',
  speakerOn: 'Speaker on.',
  speakerOff: 'Speaker band.',
  muted: 'Mute kar diya.',
  unmuted: 'Mute hata diya.',
  volumeChanged: 'Awaaz badal di.',
  callFailed: 'Is call par yeh nahi ho paaya.',
  endButton: 'Call kaatein',
  muteButton: 'Mute',
  speakerButton: 'Speaker',
  closeButton: 'Band karein',
  working: 'Kaam chal raha hai',
  confirmed: 'Ho gaya',
};

const hi: Messages = {
  messageTo: (who, body) => `${who} को भेजना है: “${body}”`,
  callTo: who => `${who} को कॉल करना है`,
  listening: 'बोलिए।',
  thinking: 'एक मिनट।',
  opening: app => `${app} खोल रहा हूँ।`,
  notHeard: 'समझ नहीं आया।',
  alreadyWorking: 'मैं काम कर रहा हूँ। रोकने के लिए रुको बोलिए।',
  locked: 'पहले फ़ोन अनलॉक कीजिए।',
  noVoice: 'इस फ़ोन में उस भाषा की आवाज़ नहीं है। मैं हिंदी में बोलूँगा।',
  noListening:
    'यह फ़ोन उस भाषा में सुन नहीं सकता। हिंदी या अंग्रेज़ी में बोलिए।',
  confirmTitle: 'पक्का करें',
  confirmQuestion: summary => `${summary}। कर दूँ? हाँ या नहीं बोलिए।`,
  confirmAgain: 'समझ नहीं आया। हाँ या नहीं बोलिए।',
  confirmButton: 'Confirm',
  cancelButton: 'रद्द करें',
  stopButton: 'रुको',
  stepQuestion: step => `अगला कदम: ${step}। हाँ या नहीं बोलिए।`,
  committing: 'कर रहा हूँ।',
  done: 'हो गया।',
  stopped: 'रुक गया।',
  nothingSent: 'रद्द कर दिया। कुछ भेजा या बुक नहीं हुआ।',
  couldNotFinish: 'यह काम पूरा नहीं हो पाया।',
  commitFailed: 'कुछ काम नहीं हो पाया। कृपया देख लीजिए।',
  partlyDone: 'जितना हो सका कर दिया, कुछ काम नहीं हुआ।',
  replanning: 'दूसरा तरीका आज़मा रहा हूँ।',
  blockedApp: 'सुरक्षा के लिए यह ऐप बंद है। यह काम खुद कीजिए।',
  noKey: 'पहले Settings में Awaaz server डालें।',
  errors: {
    auth: 'API key काम नहीं कर रही। Settings में देखिए।',
    network: 'इंटरनेट नहीं चल रहा। कनेक्शन देखिए।',
    busy: 'सर्विस अभी व्यस्त है। थोड़ी देर बाद कोशिश कीजिए।',
    setup: 'AI की सेटिंग सही नहीं है। Settings देखिए।',
    other: 'कुछ गड़बड़ हो गई। दोबारा कोशिश कीजिए।',
  },
  scenario: {
    play_media: 'चला नहीं पाया।',
    web_answer: 'जवाब नहीं मिल पाया।',
    message: 'संदेश तैयार नहीं हो पाया। कुछ नहीं भेजा।',
    call: 'कॉल नहीं लग पाई। किसी को फ़ोन नहीं किया।',
    alarm: 'अलार्म पक्का नहीं हो पाया। घड़ी देख लीजिए।',
    toggle: 'यह सेटिंग बदल नहीं पाई।',
    volume: 'आवाज़ बदल नहीं पाई।',
    ride: 'कैब तैयार नहीं हो पाई। कुछ बुक नहीं हुआ।',
    describe_screen: 'यह स्क्रीन पढ़ नहीं पाया।',
    other: 'यह काम पूरा नहीं हो पाया।',
  },
  playing: title => `${title} चल रहा है।`,
  stuck: 'बार बार वही हो रहा है, इसलिए रुक गया।',
  noCallVoice: 'कॉल के दौरान आवाज़ काम नहीं कर रही, बबल दबाएँ।',
  callEnded: 'कॉल काट दी।',
  speakerOn: 'स्पीकर ऑन।',
  speakerOff: 'स्पीकर बंद।',
  muted: 'म्यूट कर दिया।',
  unmuted: 'म्यूट हटा दिया।',
  volumeChanged: 'आवाज़ बदल दी।',
  callFailed: 'इस कॉल पर यह नहीं हो पाया।',
  endButton: 'कॉल काटें',
  muteButton: 'म्यूट',
  speakerButton: 'स्पीकर',
  closeButton: 'बंद करें',
  working: 'काम चल रहा है',
  confirmed: 'हो गया',
};

const pa: Messages = {
  messageTo: (who, body) => `${who} ਨੂੰ ਭੇਜਣਾ ਹੈ: “${body}”`,
  callTo: who => `${who} ਨੂੰ ਕਾਲ ਕਰਨੀ ਹੈ`,
  listening: 'ਬੋਲੋ।',
  thinking: 'ਇੱਕ ਮਿੰਟ।',
  opening: app => `${app} ਖੋਲ੍ਹ ਰਿਹਾ ਹਾਂ।`,
  notHeard: 'ਸਮਝ ਨਹੀਂ ਆਇਆ।',
  alreadyWorking: 'ਮੈਂ ਕੰਮ ਕਰ ਰਿਹਾ ਹਾਂ। ਰੋਕਣ ਲਈ ਰੁਕੋ ਬੋਲੋ।',
  locked: 'ਪਹਿਲਾਂ ਫ਼ੋਨ ਅਨਲੌਕ ਕਰੋ।',
  noVoice: 'इस फ़ोन में पंजाबी आवाज़ नहीं है। मैं हिंदी में बोलूँगा।',
  noListening:
    'यह फ़ोन पंजाबी में सुन नहीं सकता। हिंदी या अंग्रेज़ी में बोलिए।',
  confirmTitle: 'ਪੱਕਾ ਕਰੋ',
  confirmQuestion: summary => `${summary}। ਕਰ ਦਿਆਂ? ਹਾਂ ਜਾਂ ਨਹੀਂ ਬੋਲੋ।`,
  confirmAgain: 'ਸਮਝ ਨਹੀਂ ਆਇਆ। ਹਾਂ ਜਾਂ ਨਹੀਂ ਬੋਲੋ।',
  confirmButton: 'Confirm',
  cancelButton: 'ਰੱਦ ਕਰੋ',
  stopButton: 'ਰੁਕੋ',
  stepQuestion: step => `ਅਗਲਾ ਕਦਮ: ${step}। ਹਾਂ ਜਾਂ ਨਹੀਂ ਬੋਲੋ।`,
  committing: 'ਕਰ ਰਿਹਾ ਹਾਂ।',
  done: 'ਹੋ ਗਿਆ।',
  stopped: 'ਰੁਕ ਗਿਆ।',
  nothingSent: 'ਰੱਦ ਕਰ ਦਿੱਤਾ। ਕੁਝ ਭੇਜਿਆ ਜਾਂ ਬੁੱਕ ਨਹੀਂ ਹੋਇਆ।',
  couldNotFinish: 'ਇਹ ਕੰਮ ਪੂਰਾ ਨਹੀਂ ਹੋ ਸਕਿਆ।',
  commitFailed: 'ਕੁਝ ਕੰਮ ਨਹੀਂ ਹੋ ਸਕਿਆ। ਕਿਰਪਾ ਕਰਕੇ ਵੇਖ ਲਓ।',
  partlyDone: 'ਜਿੰਨਾ ਹੋ ਸਕਿਆ ਕਰ ਦਿੱਤਾ, ਕੁਝ ਕੰਮ ਨਹੀਂ ਹੋਇਆ।',
  replanning: 'ਦੂਜਾ ਤਰੀਕਾ ਵਰਤ ਰਿਹਾ ਹਾਂ।',
  blockedApp: 'ਸੁਰੱਖਿਆ ਲਈ ਇਹ ਐਪ ਬੰਦ ਹੈ। ਇਹ ਕੰਮ ਆਪ ਕਰੋ।',
  noKey: 'ਪਹਿਲਾਂ Settings ਵਿੱਚ Awaaz server ਪਾਓ।',
  errors: {
    auth: 'API key ਕੰਮ ਨਹੀਂ ਕਰ ਰਹੀ। Settings ਵੇਖੋ।',
    network: 'ਇੰਟਰਨੈੱਟ ਨਹੀਂ ਚੱਲ ਰਿਹਾ। ਕਨੈਕਸ਼ਨ ਵੇਖੋ।',
    busy: 'ਸਰਵਿਸ ਹੁਣੇ ਰੁੱਝੀ ਹੈ। ਥੋੜ੍ਹੀ ਦੇਰ ਬਾਅਦ ਕੋਸ਼ਿਸ਼ ਕਰੋ।',
    setup: 'AI ਦੀਆਂ ਸੈਟਿੰਗਾਂ ਠੀਕ ਨਹੀਂ। Settings ਵੇਖੋ।',
    other: 'ਕੁਝ ਗੜਬੜ ਹੋ ਗਈ। ਦੁਬਾਰਾ ਕੋਸ਼ਿਸ਼ ਕਰੋ।',
  },
  scenario: {
    play_media: 'ਚਲਾ ਨਹੀਂ ਸਕਿਆ।',
    web_answer: 'ਜਵਾਬ ਨਹੀਂ ਮਿਲਿਆ।',
    message: 'ਸੁਨੇਹਾ ਤਿਆਰ ਨਹੀਂ ਹੋਇਆ। ਕੁਝ ਨਹੀਂ ਭੇਜਿਆ।',
    call: 'ਕਾਲ ਨਹੀਂ ਲੱਗੀ। ਕਿਸੇ ਨੂੰ ਫ਼ੋਨ ਨਹੀਂ ਕੀਤਾ।',
    alarm: 'ਅਲਾਰਮ ਪੱਕਾ ਨਹੀਂ ਹੋਇਆ। ਘੜੀ ਵੇਖ ਲਓ।',
    toggle: 'ਇਹ ਸੈਟਿੰਗ ਨਹੀਂ ਬਦਲੀ।',
    volume: 'ਆਵਾਜ਼ ਨਹੀਂ ਬਦਲੀ।',
    ride: 'ਕੈਬ ਤਿਆਰ ਨਹੀਂ ਹੋਈ। ਕੁਝ ਬੁੱਕ ਨਹੀਂ ਹੋਇਆ।',
    describe_screen: 'ਇਹ ਸਕਰੀਨ ਪੜ੍ਹ ਨਹੀਂ ਸਕਿਆ।',
    other: 'ਇਹ ਕੰਮ ਪੂਰਾ ਨਹੀਂ ਹੋ ਸਕਿਆ।',
  },
  playing: title => `${title} ਚੱਲ ਰਿਹਾ ਹੈ।`,
  stuck: 'ਵਾਰ ਵਾਰ ਉਹੀ ਹੋ ਰਿਹਾ ਹੈ, ਇਸ ਲਈ ਰੁਕ ਗਿਆ।',
  noCallVoice: 'ਕਾਲ ਦੌਰਾਨ ਆਵਾਜ਼ ਕੰਮ ਨਹੀਂ ਕਰ ਰਹੀ, ਬਬਲ ਦਬਾਓ।',
  callEnded: 'ਕਾਲ ਕੱਟ ਦਿੱਤੀ।',
  speakerOn: 'ਸਪੀਕਰ ਆਨ।',
  speakerOff: 'ਸਪੀਕਰ ਬੰਦ।',
  muted: 'ਮਿਊਟ ਕਰ ਦਿੱਤਾ।',
  unmuted: 'ਮਿਊਟ ਹਟਾ ਦਿੱਤਾ।',
  volumeChanged: 'ਆਵਾਜ਼ ਬਦਲ ਦਿੱਤੀ।',
  callFailed: 'ਇਸ ਕਾਲ ਤੇ ਇਹ ਨਹੀਂ ਹੋ ਸਕਿਆ।',
  endButton: 'ਕਾਲ ਕੱਟੋ',
  muteButton: 'ਮਿਊਟ',
  speakerButton: 'ਸਪੀਕਰ',
  closeButton: 'ਬੰਦ ਕਰੋ',
  working: 'ਕੰਮ ਚੱਲ ਰਿਹਾ ਹੈ',
  confirmed: 'ਹੋ ਗਿਆ',
};

const TABLES: Record<string, Messages> = { en, hi, hinglish, pa };

const NAMES: Record<string, string> = {
  english: 'en',
  hindi: 'hi',
  hinglish: 'hinglish',
  punjabi: 'pa',
  bengali: 'bn',
  bangla: 'bn',
  tamil: 'ta',
  telugu: 'te',
  marathi: 'mr',
  gujarati: 'gu',
  kannada: 'kn',
  malayalam: 'ml',
  urdu: 'ur',
};

/** Reduces whatever the planner or a locale says to one short code. */
export function languageCode(language: string): string {
  const value = language.trim().toLowerCase();
  if (value === 'hi-latn') {
    return 'hinglish';
  }
  // Punjabi in Latin letters is still Punjabi; only how it was written differs.
  return NAMES[value] ?? (value.split(/[-_ ]/)[0] || 'hi');
}

/**
 * Languages with no sentences of their own. Southern and eastern speakers are likelier to
 * follow English than Hindi.
 */
const ENGLISH_INSTEAD = new Set(['ta', 'te', 'kn', 'ml', 'bn', 'or', 'as']);

export function messagesFor(language: string): Messages {
  const code = languageCode(language);
  return TABLES[code] ?? (ENGLISH_INSTEAD.has(code) ? en : hi);
}

/** Voice locale for a language. Hinglish is read by the Hindi voice. */
export function speechLocale(language: string): string {
  const code = languageCode(language);
  return code === 'hinglish' ? 'hi-IN' : `${code}-IN`;
}

/**
 * The voice for one sentence, from what it is written in.
 *
 * A run mixes sentences: Awaaz's own may be English while the model's are Tamil. Each has to
 * be read by a voice that knows its letters.
 */
export function voiceFor(text: string, runLanguage: string): string {
  const run = languageCode(runLanguage);
  if (!isLatin(text)) {
    const script = detectLanguage(text);
    // Marathi and Hindi share a script; the run knows which this is.
    return speechLocale(script === 'hi' && run === 'mr' ? 'mr' : script);
  }
  return run === 'hinglish' || run === 'hi' || run === 'pa'
    ? detectLanguage(text) === 'en' && run !== 'hinglish'
      ? 'en-IN'
      : 'hi-IN'
    : 'en-IN';
}

/** Plain-language sentence for a model failure. */
export function llmErrorMessage(kind: LlmErrorKind, m: Messages): string {
  switch (kind) {
    case 'auth':
      return m.errors.auth;
    case 'network':
    case 'timeout':
      return m.errors.network;
    case 'overloaded':
      return m.errors.busy;
    case 'deploymentNotFound':
    case 'toolsUnsupported':
    case 'badRequest':
    case 'visionUnsupported':
      return m.errors.setup;
    case 'aborted':
      return m.stopped;
    default:
      return m.errors.other;
  }
}
