import { matchCallCommand } from '../src/agent/callCommands';
import { askToConfirm, type ConfirmationIo } from '../src/agent/confirmation';
import { languageCode, messagesFor, speechLocale } from '../src/agent/messages';
import { interpretAnswer, isStopCommand } from '../src/agent/voiceIntent';
import { StopListener } from '../src/stt/StopListener';
import type { SttEngine, SttOptions, SttResult } from '../src/stt/SttEngine';
import { nextStep, spokenStep } from '../src/ui/onboardingSteps';
import { FakeNativeBridge } from './fakes/FakeNativeBridge';

jest.mock('../src/native/AwaazNative', () => ({ AwaazNative: {} }));

describe('interpretAnswer', () => {
  it.each([
    ['haan', 'yes'],
    ['Haan ji, bhej do', 'yes'],
    ['हाँ भेज दो', 'yes'],
    ['ਹਾਂ ਜੀ', 'yes'],
    ['yes please', 'yes'],
    ['nahi', 'no'],
    ['mat bhejo', 'no'],
    ['haan nahi nahi', 'no'],
    ["don't send", 'no'],
    ['ਨਹੀਂ', 'no'],
    ['ruko', 'stop'],
    ['stop', 'stop'],
    ['haan ruko', 'stop'],
    ['रुको', 'stop'],
    ['', 'unclear'],
    ['haan par pehle Rahul ko', 'unclear'],
    ['confirm', 'yes'],
    ['kar do', 'yes'],
    ['theek hai kar do', 'yes'],
    ['send it', 'yes'],
    ['go ahead', 'yes'],
    ['ठीक है भेज दो', 'yes'],
    ['ਠੀਕ ਹੈ', 'yes'],
    ['ਹਾਂ ਜੀ ਭੇਜ ਦਿਓ', 'yes'],
    // Mixed languages, noise, stretched vowels, punctuation.
    ['haan yes ठीक है', 'yes'],
    ['um, haan', 'yes'],
    ['achha theek hai', 'yes'],
    ['Haaaan!', 'yes'],
    ['हां', 'yes'],
    // Cancel words win wherever they are.
    ['yes yes no', 'no'],
    ['confirm mat karo', 'no'],
    ['haan cancel', 'stop'],
    ['theek hai ruko', 'stop'],
    ['ok ਨਹੀਂ', 'no'],
    // Conditions and unrelated speech are not agreement.
    ['haan lekin kal', 'unclear'],
    ['yes but wait', 'unclear'],
    ['Rahul ko bhejna hai', 'unclear'],
    ['confirm kya hai', 'unclear'],
    // Filler alone agrees to nothing.
    ['acha', 'unclear'],
    ['kar', 'unclear'],
    // The question itself, if the microphone catches it.
    ['kar doon', 'unclear'],
  ])('%s -> %s', (text, intent) => {
    expect(interpretAnswer(text)).toBe(intent);
  });

  it('never hears a yes in anything Awaaz itself says', () => {
    for (const language of ['en', 'hi', 'hinglish', 'pa']) {
      const m = messagesFor(language);
      for (const text of [
        m.confirmQuestion('x'),
        m.confirmAgain,
        m.confirmTitle,
        m.cancelButton,
        m.stopButton,
      ]) {
        expect(interpretAnswer(text)).not.toBe('yes');
      }
    }
  });

  it('does not take TalkBack reading the button for the user', () => {
    for (const language of ['en', 'hi', 'hinglish', 'pa']) {
      const label = messagesFor(language).confirmButton;
      expect(interpretAnswer(label, { screenReader: true })).not.toBe('yes');
    }
    expect(interpretAnswer('haan', { screenReader: true })).toBe('yes');
  });
});

describe('isStopCommand', () => {
  it.each(['ruko', 'Stop!', 'रुको', 'ਰੁਕੋ', 'bas karo', 'awaaz ruko'])(
    '%s stops',
    text => {
      expect(isStopCommand(text)).toBe(true);
    },
  );

  it.each(['', 'haan', 'the bus will not stop here today', 'kar do'])(
    '"%s" does not',
    text => {
      expect(isStopCommand(text)).toBe(false);
    },
  );
});

describe('stopping Awaaz while it speaks', () => {
  it('hears a stop at the end of its own echo', () => {
    expect(
      isStopCommand('YouTube khol raha hoon ruko', 'YouTube khol raha hoon.'),
    ).toBe(true);
  });

  it('is not stopped by its own words', () => {
    const own = messagesFor('hinglish').alreadyWorking;
    expect(isStopCommand('rokne ke liye ruko', own)).toBe(false);
  });
});

describe('call commands', () => {
  it.each([
    ['cut the call', 'end'],
    ['Call kaat do', 'end'],
    ['please call kaat do ji', 'end'],
    ['कॉल काट दो', 'end'],
    ['ਕਾਲ ਕੱਟ ਦਿਓ', 'end'],
    ['Speaker on.', 'speaker_on'],
    ['स्पीकर ऑन करो', 'speaker_on'],
    ['mute', 'mute'],
    ['unmute karo', 'unmute'],
    ['volume badhao', 'volume_up'],
    ['आवाज़ बढ़ाओ', 'volume_up'],
    ['ਆਵਾਜ਼ ਵਧਾਓ', 'volume_up'],
  ])('%s -> %s', (text, action) => {
    expect(matchCallCommand(text)).toBe(action);
  });

  it.each([
    '',
    'cut',
    'do not cut the call',
    'call mat kaato',
    'cut the call after five minutes',
    'he said cut the call',
    'haan call kaat do kya',
  ])('"%s" does nothing to the call', text => {
    expect(matchCallCommand(text)).toBeNull();
  });
});

describe('askToConfirm', () => {
  const m = messagesFor('hinglish');

  function io(answers: string[]) {
    const said: string[] = [];
    let tap: (confirmed: boolean) => void = () => undefined;
    const fake: ConfirmationIo & { said: string[]; tap(c: boolean): void } = {
      said,
      tap: confirmed => tap(confirmed),
      say: async text => {
        said.push(text);
      },
      listen: async () => ({ text: answers.shift() ?? '' }),
      showCard: jest.fn(async () => true),
      hideCard: jest.fn(async () => true),
      onTap: handler => {
        tap = handler;
        return () => undefined;
      },
    };
    return fake;
  }

  it('commits on a spoken yes', async () => {
    const fake = io(['haan']);
    expect(await askToConfirm(fake, m, 'Rahul ko bhejna hai')).toBe(true);
    expect(fake.said[0]).toContain('Rahul ko bhejna hai');
    expect(fake.hideCard).toHaveBeenCalled();
  });

  it.each([['nahi'], ['ruko'], ['cancel']])(
    'commits nothing on "%s"',
    async answer => {
      expect(await askToConfirm(io([answer]), m, 'x')).toBe(false);
    },
  );

  it('asks again when unclear', async () => {
    const fake = io(['hmm', 'haan']);
    expect(await askToConfirm(fake, m, 'x')).toBe(true);
    expect(fake.said[1]).toBe(m.confirmAgain);
  });

  it('does nothing after a second unclear answer', async () => {
    const fake = io(['hmm', 'kya', 'haan']);
    expect(await askToConfirm(fake, m, 'x')).toBe(false);
  });

  it('opens the microphone only after the question has been spoken', async () => {
    const order: string[] = [];
    const fake = io([]);
    fake.say = async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 20));
      order.push('spoken');
    };
    fake.listen = async () => {
      order.push('listening');
      return { text: 'haan' };
    };
    await askToConfirm(fake, m, 'x');
    expect(order).toEqual(['spoken', 'listening']);
  });

  it('a long question does not eat into the time to answer', async () => {
    const fake = io(['haan']);
    fake.say = () => new Promise(resolve => setTimeout(resolve, 60));
    expect(await askToConfirm(fake, m, 'x', { timeoutMs: 100 })).toBe(true);
  });

  it('a partial refusal acts at once, before a final can say otherwise', async () => {
    const fake = io([]);
    fake.listen = (_signal, onPartial) => {
      onPartial('nahi');
      return new Promise(() => undefined);
    };
    expect(await askToConfirm(fake, m, 'x', { timeoutMs: 5_000 })).toBe(false);
  });

  it('a partial yes that turns into a no commits nothing', async () => {
    const fake = io([]);
    fake.listen = (_signal, onPartial) => {
      onPartial('haan');
      setTimeout(() => onPartial('haan nahi nahi'), 50);
      return new Promise(() => undefined);
    };
    expect(await askToConfirm(fake, m, 'x', { timeoutMs: 5_000 })).toBe(false);
  });

  it('a partial yes that grows a condition commits nothing', async () => {
    const fake = io([]);
    fake.listen = (_signal, onPartial) => {
      onPartial('haan');
      setTimeout(() => onPartial('haan lekin'), 50);
      return new Promise(() => undefined);
    };
    expect(await askToConfirm(fake, m, 'x', { timeoutMs: 1_200 })).toBe(false);
  });

  it('commits nothing on silence', async () => {
    expect(await askToConfirm(io([]), m, 'x', { timeoutMs: 400 })).toBe(false);
  });

  it('accepts a tap after the voice attempts run out', async () => {
    const fake = io([]);
    const pending = askToConfirm(fake, m, 'x', { timeoutMs: 1_000 });
    setTimeout(() => fake.tap(true), 10);
    expect(await pending).toBe(true);
  });

  it('commits nothing when the card cannot be shown', async () => {
    const fake = io(['haan']);
    fake.showCard = async () => {
      throw new Error('no overlay');
    };
    expect(await askToConfirm(fake, m, 'x')).toBe(false);
  });

  it('Stop cancels at once, and a late yes is ignored', async () => {
    const stop = new AbortController();
    const fake = io([]);
    let answer: (heard: { text: string }) => void = () => undefined;
    fake.listen = () => new Promise(resolve => (answer = resolve));
    const pending = askToConfirm(fake, m, 'x', { signal: stop.signal });
    await new Promise<void>(resolve => setTimeout(resolve, 5));
    stop.abort();
    answer({ text: 'haan' });
    expect(await pending).toBe(false);
  });
});

describe('StopListener', () => {
  class FakeEngine implements SttEngine {
    readonly name = 'fake';
    sessions: SttOptions[] = [];
    result: SttResult | null = null;
    listen(options: SttOptions): Promise<SttResult> {
      this.sessions.push(options);
      if (this.result) {
        return Promise.resolve(this.result);
      }
      return new Promise(resolve =>
        options.signal?.addEventListener('abort', () => resolve({ text: '' })),
      );
    }
  }

  it('reacts to a partial, without waiting for the sentence to end', async () => {
    const engine = new FakeEngine();
    const onStop = jest.fn();
    const listener = new StopListener(engine, () => 'hi-IN', onStop);
    listener.start();
    engine.sessions[0]?.onPartial?.('gaana chal raha hai');
    expect(onStop).not.toHaveBeenCalled();
    engine.sessions[0]?.onPartial?.('ruko');
    expect(onStop).toHaveBeenCalledTimes(1);
    await listener.pause();
  });

  it('hears nothing while paused', async () => {
    const engine = new FakeEngine();
    const onStop = jest.fn();
    const listener = new StopListener(engine, () => 'hi-IN', onStop);
    listener.start();
    await listener.pause();
    engine.sessions[0]?.onPartial?.('ruko');
    expect(onStop).not.toHaveBeenCalled();
  });

  it('gives up quietly when there is no microphone', async () => {
    const engine = new FakeEngine();
    engine.result = { text: '', error: { code: 'PERMISSION', message: 'no' } };
    const listener = new StopListener(engine, () => 'hi-IN', jest.fn());
    listener.start();
    await new Promise<void>(resolve => setTimeout(resolve, 1_300));
    await listener.pause();
    expect(engine.sessions).toHaveLength(3);
  });
});

describe('languages', () => {
  it.each([
    ['Punjabi', 'pa', 'pa-IN'],
    ['pa-IN', 'pa', 'pa-IN'],
    ['hinglish', 'hinglish', 'hi-IN'],
    ['hi-Latn', 'hinglish', 'hi-IN'],
    ['en', 'en', 'en-IN'],
  ])('%s', (input, code, locale) => {
    expect(languageCode(input)).toBe(code);
    expect(speechLocale(input)).toBe(locale);
  });

  it('falls back to Hindi sentences for languages without a table', () => {
    expect(messagesFor('mr')).toBe(messagesFor('hi'));
  });
});

describe('onboarding', () => {
  const { status } = new FakeNativeBridge();

  it('walks through one missing permission at a time', () => {
    expect(nextStep(null)).toBe('accessibility');
    expect(nextStep({ ...status, microphone: false })).toBe('microphone');
    expect(nextStep({ ...status, overlay: false })).toBe('overlay');
    expect(nextStep({ ...status, notifications: false })).toBe('notifications');
    expect(nextStep({ ...status, batteryExempt: false })).toBe('battery');
    expect(nextStep({ ...status, batteryExempt: true })).toBe('done');
  });

  it('speaks in the chosen language, Hindi otherwise', () => {
    expect(spokenStep('microphone', 'en')).toContain('microphone');
    expect(spokenStep('microphone', 'ta')).toBe(spokenStep('microphone', 'hi'));
  });
});
