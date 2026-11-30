import type { NativeStatus } from '../native/types';

export type StepId =
  | 'accessibility'
  | 'microphone'
  | 'overlay'
  | 'notifications'
  | 'battery';

type Language = 'hi' | 'en' | 'pa';

/** What each step says, in words that make sense without seeing the screen. */
const SPOKEN: Record<StepId | 'done', Record<Language, string>> = {
  accessibility: {
    hi: 'सबसे ज़रूरी कदम। नीचे का बड़ा बटन दबाइए। सूची में Awaaz चुनकर उसे चालू कीजिए, फिर वापस आइए।',
    en: 'The most important step. Press the big button. Choose Awaaz in the list, turn it on, then come back.',
    pa: 'ਸਭ ਤੋਂ ਜ਼ਰੂਰੀ ਕਦਮ। ਵੱਡਾ ਬਟਨ ਦਬਾਓ। ਸੂਚੀ ਵਿੱਚ Awaaz ਚੁਣ ਕੇ ਚਾਲੂ ਕਰੋ, ਫਿਰ ਵਾਪਸ ਆਓ।',
  },
  microphone: {
    hi: 'अब माइक। बड़ा बटन दबाइए और अनुमति दीजिए, ताकि मैं आपको सुन सकूँ।',
    en: 'Now the microphone. Press the big button and allow it, so I can hear you.',
    pa: 'ਹੁਣ ਮਾਈਕ। ਵੱਡਾ ਬਟਨ ਦਬਾਓ ਅਤੇ ਇਜਾਜ਼ਤ ਦਿਓ, ਤਾਂ ਜੋ ਮੈਂ ਤੁਹਾਨੂੰ ਸੁਣ ਸਕਾਂ।',
  },
  overlay: {
    hi: 'अब रुको बटन के लिए अनुमति। बड़ा बटन दबाइए, Awaaz चुनिए, चालू कीजिए, फिर वापस आइए।',
    en: 'Now permission for the Stop button. Press the big button, choose Awaaz, turn it on, then come back.',
    pa: 'ਹੁਣ ਰੁਕੋ ਬਟਨ ਲਈ ਇਜਾਜ਼ਤ। ਵੱਡਾ ਬਟਨ ਦਬਾਓ, Awaaz ਚੁਣੋ, ਚਾਲੂ ਕਰੋ, ਫਿਰ ਵਾਪਸ ਆਓ।',
  },
  notifications: {
    hi: 'अब सूचना की अनुमति। बड़ा बटन दबाइए और अनुमति दीजिए।',
    en: 'Now notifications. Press the big button and allow them.',
    pa: 'ਹੁਣ ਸੂਚਨਾ ਦੀ ਇਜਾਜ਼ਤ। ਵੱਡਾ ਬਟਨ ਦਬਾਓ ਅਤੇ ਇਜਾਜ਼ਤ ਦਿਓ।',
  },
  battery: {
    hi: 'आख़िरी कदम, बैटरी। बड़ा बटन दबाकर अनुमति दीजिए, ताकि काम बीच में न रुके।',
    en: 'Last step, the battery. Press the big button and allow it, so a task is not cut off.',
    pa: 'ਆਖ਼ਰੀ ਕਦਮ, ਬੈਟਰੀ। ਵੱਡਾ ਬਟਨ ਦਬਾ ਕੇ ਇਜਾਜ਼ਤ ਦਿਓ, ਤਾਂ ਜੋ ਕੰਮ ਵਿਚਕਾਰ ਨਾ ਰੁਕੇ।',
  },
  done: {
    hi: 'सब तैयार है। आवाज़ कम करने वाला बटन दो बार दबाइए और बोलिए।',
    en: 'All set. Press volume down twice, then speak.',
    pa: 'ਸਭ ਤਿਆਰ ਹੈ। ਆਵਾਜ਼ ਘਟਾਉਣ ਵਾਲਾ ਬਟਨ ਦੋ ਵਾਰ ਦਬਾਓ ਅਤੇ ਬੋਲੋ।',
  },
};

/** The first thing still missing, in the order they should be granted. */
export function nextStep(status: NativeStatus | null): StepId | 'done' {
  if (!status?.accessibilityConnected) {
    return 'accessibility';
  }
  if (!status.microphone) {
    return 'microphone';
  }
  if (!status.overlay) {
    return 'overlay';
  }
  if (!status.notifications) {
    return 'notifications';
  }
  return status.batteryExempt ? 'done' : 'battery';
}

export function spokenStep(step: StepId | 'done', language: string): string {
  const table = SPOKEN[step];
  return language === 'en' || language === 'pa' ? table[language] : table.hi;
}
