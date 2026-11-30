import { DeviceEventEmitter, type EmitterSubscription } from 'react-native';

/**
 * Typed subscriptions for the native → JS event stream.
 *
 * Kotlin emits on `RCTDeviceEventEmitter` from services, the overlay and the voice
 * controllers — places that hold no React context — through `AwaazEventBus`. Event names
 * are namespaced so they can never collide with React Native's own.
 *
 * Every `on*` helper returns an unsubscribe function, which is what React effects want.
 */

const EVENTS = {
  accessibilityConnection: 'awaaz:accessibilityConnection',
  trigger: 'awaaz:trigger',
  stopRequested: 'awaaz:stopRequested',
  confirmationResult: 'awaaz:confirmationResult',
  sttReady: 'awaaz:sttReady',
  audioChunk: 'awaaz:audioChunk',
  audioError: 'awaaz:audioError',
  ttsStart: 'awaaz:ttsStart',
  callButton: 'awaaz:callButton',
  sttEnd: 'awaaz:sttEnd',
  sttPartial: 'awaaz:sttPartial',
  sttFinal: 'awaaz:sttFinal',
  sttLanguage: 'awaaz:sttLanguage',
  sttError: 'awaaz:sttError',
} as const;

/** How the user asked Awaaz to listen. */
export type TriggerSource = 'volume' | 'tile' | 'overlay' | 'app';

export interface AccessibilityConnectionEvent {
  readonly connected: boolean;
  /** `unbound` or `destroyed` when disconnecting; absent when connecting. */
  readonly reason?: string;
}

export interface TriggerEvent {
  readonly source: TriggerSource;
  /** When the gesture completed, device clock. */
  readonly at?: number;
}

export interface StopRequestedEvent {
  readonly source: 'notification' | 'overlay' | 'api' | 'keys' | 'tile';
}

export interface ConfirmationResultEvent {
  readonly confirmed: boolean;
  /** Present when the card could not be shown at all. */
  readonly reason?: string;
}

/** Which listening session an event belongs to. */
export interface SttSessionEvent {
  readonly session: number;
}

export interface SttTextEvent extends SttSessionEvent {
  readonly text: string;
  /** Finals only; -1 when the recogniser does not say. */
  readonly confidence?: number;
}

export interface AudioChunkEvent extends SttSessionEvent {
  /** Base64 PCM: 16 kHz, mono, 16-bit little-endian. */
  readonly data: string;
}

export interface AudioErrorEvent extends SttSessionEvent {
  readonly code: 'AUDIO' | 'CALL_SILENT';
}

/** Recognition failed. `code` is stable; `message` is for the user. */
export interface SttErrorEvent {
  readonly session?: number;
  readonly code:
    | 'AUDIO'
    | 'CLIENT'
    | 'PERMISSION'
    | 'NETWORK'
    | 'NO_SPEECH'
    | 'BUSY'
    | 'SERVER'
    | 'NO_RECOGNIZER'
    /** In a call: every audio source was silenced by Android. */
    | 'CALL_SILENT'
    /** In a call: this Android version cannot feed the recogniser our own audio. */
    | 'CALL_UNSUPPORTED'
    /** A streaming engine could not be reached or lost its connection. */
    | 'ENGINE'
    /** The recogniser does not know this language, or has not downloaded it. */
    | 'LANGUAGE'
    | 'START_FAILED'
    | 'UNKNOWN';
  readonly message: string;
}

export type Unsubscribe = () => void;

function subscribe<T>(
  event: string,
  handler: (payload: T) => void,
): Unsubscribe {
  const subscription: EmitterSubscription = DeviceEventEmitter.addListener(
    event,
    handler,
  );
  return () => subscription.remove();
}

/** The accessibility service bound or unbound. */
export function onAccessibilityConnection(
  handler: (event: AccessibilityConnectionEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.accessibilityConnection, handler);
}

/** The user triggered Awaaz (volume double-press, Quick Settings tile, overlay button). */
export function onTrigger(handler: (event: TriggerEvent) => void): Unsubscribe {
  return subscribe(EVENTS.trigger, handler);
}

/** The user asked for an immediate stop; cancel in-flight work at once. */
export function onStopRequested(
  handler: (event: StopRequestedEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.stopRequested, handler);
}

/** The user answered the overlay's confirmation card. */
export function onConfirmationResult(
  handler: (event: ConfirmationResultEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.confirmationResult, handler);
}

/** The recogniser is open and listening. */
export function onSttReady(
  handler: (event: SttSessionEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.sttReady, handler);
}

export function onAudioChunk(
  handler: (event: AudioChunkEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.audioChunk, handler);
}

export function onAudioError(
  handler: (event: AudioErrorEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.audioError, handler);
}

/** A sentence became audible, `ms` after it was requested. */
export function onTtsStart(
  handler: (event: { readonly ms: number }) => void,
): Unsubscribe {
  return subscribe(EVENTS.ttsStart, handler);
}

/** The user pressed a button on the in-call card. */
export function onCallButton(
  handler: (event: {
    readonly action: 'end' | 'mute' | 'speaker_on' | 'close';
  }) => void,
): Unsubscribe {
  return subscribe(EVENTS.callButton, handler);
}

/** The user stopped speaking; a final result should follow shortly. */
export function onSttEnd(
  handler: (event: SttSessionEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.sttEnd, handler);
}

/** Live transcript while the user is still speaking. */
export function onSttPartial(
  handler: (event: SttTextEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.sttPartial, handler);
}

/** The recogniser is confident which language it is hearing. */
export function onSttLanguage(
  handler: (event: SttSessionEvent & { readonly locale: string }) => void,
): Unsubscribe {
  return subscribe(EVENTS.sttLanguage, handler);
}

/** The finished transcript. */
export function onSttFinal(
  handler: (event: SttTextEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.sttFinal, handler);
}

/** Recognition failed. */
export function onSttError(
  handler: (event: SttErrorEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.sttError, handler);
}
