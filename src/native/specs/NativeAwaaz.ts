import type { CodegenTypes, TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

/**
 * Codegen spec for `AwaazNative` — the single bridge between the JS agent brain and
 * the Kotlin layer that owns Android's system APIs.
 *
 * This file is consumed by React Native codegen and is therefore restricted to
 * codegen-compatible types: structured payloads cross as `UnsafeObject` and are given
 * real shapes by the hand-written wrapper in `src/native/AwaazNative.ts`, which is what
 * the rest of the app imports. Nothing outside `src/native/` should touch this module.
 *
 * Events travel the other way via `DeviceEventEmitter` (see `src/native/events.ts`).
 *
 * The surface grows milestone by milestone; screen actions, overlay and voice land in
 * Milestones 3, 5 and 6 respectively.
 */
export interface Spec extends TurboModule {
  // --- Status and permissions -------------------------------------------------
  /** Live permission + service state; shape: `NativeStatus`. */
  getStatus(): Promise<CodegenTypes.UnsafeObject>;
  /** Deep-links to the system screen that grants `kind`; shape: `SettingsKind`. */
  openSettings(kind: string): Promise<boolean>;

  // --- Screen -----------------------------------------------------------------
  /** Reads the active window; `options`: `SnapshotOptions`, result: `ScreenSnapshot`. */
  getSnapshot(
    options: CodegenTypes.UnsafeObject,
  ): Promise<CodegenTypes.UnsafeObject>;

  // --- Actions ----------------------------------------------------------------
  // Each resolves an `ActionResult`; node actions quote the snapshot they target so a
  // stale one is refused rather than landing on whatever has since moved into place.
  openApp(nameOrPackage: string): Promise<CodegenTypes.UnsafeObject>;
  click(snapshotId: number, nodeId: number): Promise<CodegenTypes.UnsafeObject>;
  longClick(
    snapshotId: number,
    nodeId: number,
  ): Promise<CodegenTypes.UnsafeObject>;
  typeText(
    snapshotId: number,
    nodeId: number,
    text: string,
    submit: boolean,
  ): Promise<CodegenTypes.UnsafeObject>;
  /** `direction`: `forward` or `backward`. */
  scroll(direction: string): Promise<CodegenTypes.UnsafeObject>;
  swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs: number,
  ): Promise<CodegenTypes.UnsafeObject>;
  tapXY(x: number, y: number): Promise<CodegenTypes.UnsafeObject>;
  back(): Promise<CodegenTypes.UnsafeObject>;
  home(): Promise<CodegenTypes.UnsafeObject>;
  recents(): Promise<CodegenTypes.UnsafeObject>;
  openNotifications(): Promise<CodegenTypes.UnsafeObject>;
  systemControl(control: string): Promise<CodegenTypes.UnsafeObject>;
  /** Result shape: `{ value: string | null }`. */
  takeScreenshot(): Promise<CodegenTypes.UnsafeObject>;
  wait(ms: number): Promise<CodegenTypes.UnsafeObject>;
  awaitSettled(
    sinceMs: number,
    changeMs: number,
    quietMs: number,
    maxMs: number,
  ): Promise<CodegenTypes.UnsafeObject>;
  isInCall(): Promise<boolean>;
  muteCallForCommand(): Promise<boolean>;
  restoreCallMic(): Promise<boolean>;
  /** `name`: `CallAction`. */
  callAction(name: string): Promise<CodegenTypes.UnsafeObject>;
  overlayShowCallControls(
    title: string,
    end: string,
    mute: string,
    speaker: string,
    close: string,
  ): Promise<boolean>;
  startAudioStream(session: number, inCall: boolean): Promise<boolean>;
  stopAudioStream(session: number): Promise<boolean>;
  waitForUiChange(timeoutMs: number): Promise<CodegenTypes.UnsafeObject>;

  // --- Overlay ----------------------------------------------------------------
  // Native Views, so the panel survives the RN activity going to the background.
  overlayShow(): Promise<boolean>;
  /** `state`: `OverlayState`. */
  overlayUpdate(state: CodegenTypes.UnsafeObject): Promise<boolean>;
  /** Shows the single confirmation card; the answer arrives as an event. */
  overlayShowConfirmation(
    title: string,
    body: string,
    confirmLabel: string,
    cancelLabel: string,
  ): Promise<boolean>;
  overlayHideConfirmation(): Promise<boolean>;
  overlayHide(): Promise<boolean>;

  // --- Voice ------------------------------------------------------------------
  startListening(
    locale: string,
    preferOffline: boolean,
    session: number,
    inCall: boolean,
    detectLanguage: boolean,
  ): Promise<boolean>;
  stopListening(session: number): Promise<boolean>;
  speak(text: string, locale: string): Promise<boolean>;
  /** Result shape: `VoiceLanguages`. */
  voiceLanguages(): Promise<CodegenTypes.UnsafeObject>;
  /** Result shape: `VoiceSupport`. */
  checkVoice(locale: string): Promise<CodegenTypes.UnsafeObject>;
  stopSpeaking(): Promise<boolean>;

  // --- Triggers ---------------------------------------------------------------
  /** Pushes the user's trigger preferences into the accessibility service. */
  configureTrigger(enabled: boolean, windowMs: number): Promise<boolean>;

  // --- Services ---------------------------------------------------------------
  /** Starts the overlay-exempt microphone/agent foreground service. */
  startPipelineService(reason: string): Promise<boolean>;
  stopPipelineService(): Promise<boolean>;
  /** Starts the Headless JS agent task (`AwaazAgentTask`) inside that service. */
  startAgentTask(payload: CodegenTypes.UnsafeObject): Promise<boolean>;
  /** Signals the running task to stop and tears the service down. */
  stopAgentTask(): Promise<boolean>;

  // --- Secrets (Keystore-backed) ----------------------------------------------
  setSecret(key: string, value: string): Promise<boolean>;
  /** Result shape: `{ value: string | null }` — never logged. */
  getSecret(key: string): Promise<CodegenTypes.UnsafeObject>;
  deleteSecret(key: string): Promise<boolean>;
  /** True when a value exists, without decrypting it. */
  hasSecret(key: string): Promise<boolean>;

  // --- NativeEventEmitter protocol --------------------------------------------
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

export default TurboModuleRegistry.getEnforcing<Spec>('AwaazNative');
