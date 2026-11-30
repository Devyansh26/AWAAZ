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
  sttLevel: 'awaaz:sttLevel',
  sttEnd: 'awaaz:sttEnd',
  sttPartial: 'awaaz:sttPartial',
  sttFinal: 'awaaz:sttFinal',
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
}

export interface StopRequestedEvent {
  readonly source: 'notification' | 'overlay' | 'api' | 'keys' | 'tile';
}

export interface ConfirmationResultEvent {
  readonly confirmed: boolean;
  /** Present when the card could not be shown at all. */
  readonly reason?: string;
}

export interface SttTextEvent {
  readonly text: string;
}

export interface SttLevelEvent {
  /** Microphone level in dB, as the recogniser reports it. */
  readonly level: number;
}

/** Recognition failed. `code` is stable; `message` is for the user. */
export interface SttErrorEvent {
  readonly code:
    | 'AUDIO'
    | 'CLIENT'
    | 'PERMISSION'
    | 'NETWORK'
    | 'NO_SPEECH'
    | 'BUSY'
    | 'SERVER'
    | 'NO_RECOGNIZER'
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
export function onSttReady(handler: () => void): Unsubscribe {
  return subscribe(EVENTS.sttReady, handler);
}

/** Microphone level, for the listening indicator. */
export function onSttLevel(
  handler: (event: SttLevelEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.sttLevel, handler);
}

/** The user stopped speaking; a final result should follow shortly. */
export function onSttEnd(handler: () => void): Unsubscribe {
  return subscribe(EVENTS.sttEnd, handler);
}

/** Live transcript while the user is still speaking. */
export function onSttPartial(
  handler: (event: SttTextEvent) => void,
): Unsubscribe {
  return subscribe(EVENTS.sttPartial, handler);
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
