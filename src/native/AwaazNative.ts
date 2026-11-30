import NativeAwaaz from './specs/NativeAwaaz';
import type {
  ActionResult,
  AgentTaskPayload,
  CallAction,
  NativeBridge,
  NativeErrorCode,
  NativeStatus,
  OverlayState,
  ScreenSnapshot,
  ScrollDirection,
  SettingsKind,
  SnapshotOptions,
  SystemControl,
  VoiceLanguages,
  VoiceSupport,
} from './types';

/**
 * The real `NativeBridge`: a thin, fully typed wrapper over the `AwaazNative` TurboModule.
 *
 * Codegen can only carry loose objects across the boundary, so this is where those become
 * the types the rest of the app uses. Keep it dumb — no retries, no policy, no state. Any
 * behaviour belongs in the agent, which talks to the `NativeBridge` interface and can
 * therefore be tested without a phone.
 */
export const AwaazNative: NativeBridge = {
  async getStatus(): Promise<NativeStatus> {
    return (await NativeAwaaz.getStatus()) as NativeStatus;
  },

  openSettings(kind: SettingsKind): Promise<boolean> {
    return NativeAwaaz.openSettings(kind);
  },

  async getSnapshot(options: SnapshotOptions = {}): Promise<ScreenSnapshot> {
    return (await NativeAwaaz.getSnapshot(options)) as ScreenSnapshot;
  },

  async openApp(nameOrPackage: string): Promise<ActionResult> {
    return (await NativeAwaaz.openApp(nameOrPackage)) as ActionResult;
  },

  async click(snapshotId: number, nodeId: number): Promise<ActionResult> {
    return (await NativeAwaaz.click(snapshotId, nodeId)) as ActionResult;
  },

  async longClick(snapshotId: number, nodeId: number): Promise<ActionResult> {
    return (await NativeAwaaz.longClick(snapshotId, nodeId)) as ActionResult;
  },

  async typeText(
    snapshotId: number,
    nodeId: number,
    text: string,
    submit = false,
  ): Promise<ActionResult> {
    return (await NativeAwaaz.typeText(
      snapshotId,
      nodeId,
      text,
      submit,
    )) as ActionResult;
  },

  async scroll(direction: ScrollDirection): Promise<ActionResult> {
    return (await NativeAwaaz.scroll(direction)) as ActionResult;
  },

  async swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs = 300,
  ): Promise<ActionResult> {
    return (await NativeAwaaz.swipe(
      x1,
      y1,
      x2,
      y2,
      durationMs,
    )) as ActionResult;
  },

  async tapXY(x: number, y: number): Promise<ActionResult> {
    return (await NativeAwaaz.tapXY(x, y)) as ActionResult;
  },

  async back(): Promise<ActionResult> {
    return (await NativeAwaaz.back()) as ActionResult;
  },

  async home(): Promise<ActionResult> {
    return (await NativeAwaaz.home()) as ActionResult;
  },

  async recents(): Promise<ActionResult> {
    return (await NativeAwaaz.recents()) as ActionResult;
  },

  async openNotifications(): Promise<ActionResult> {
    return (await NativeAwaaz.openNotifications()) as ActionResult;
  },

  async systemControl(control: SystemControl): Promise<ActionResult> {
    return (await NativeAwaaz.systemControl(control)) as ActionResult;
  },

  async takeScreenshot(): Promise<string | null> {
    const wrapped = (await NativeAwaaz.takeScreenshot()) as {
      value?: string | null;
    };
    return wrapped.value ?? null;
  },

  async wait(ms: number): Promise<ActionResult> {
    return (await NativeAwaaz.wait(ms)) as ActionResult;
  },

  async waitForUiChange(timeoutMs: number): Promise<ActionResult> {
    return (await NativeAwaaz.waitForUiChange(timeoutMs)) as ActionResult;
  },

  overlayShow(): Promise<boolean> {
    return NativeAwaaz.overlayShow();
  },

  overlayUpdate(state: OverlayState): Promise<boolean> {
    return NativeAwaaz.overlayUpdate(state);
  },

  overlayShowConfirmation(
    title: string,
    body: string,
    confirmLabel: string,
    cancelLabel: string,
  ): Promise<boolean> {
    return NativeAwaaz.overlayShowConfirmation(
      title,
      body,
      confirmLabel,
      cancelLabel,
    );
  },

  overlayHideConfirmation(): Promise<boolean> {
    return NativeAwaaz.overlayHideConfirmation();
  },

  overlayHide(): Promise<boolean> {
    return NativeAwaaz.overlayHide();
  },

  async awaitSettled(
    sinceMs: number,
    changeMs: number,
    quietMs: number,
    maxMs: number,
  ): Promise<ActionResult> {
    return (await NativeAwaaz.awaitSettled(
      sinceMs,
      changeMs,
      quietMs,
      maxMs,
    )) as ActionResult;
  },

  isInCall(): Promise<boolean> {
    return NativeAwaaz.isInCall();
  },

  muteCallForCommand(): Promise<boolean> {
    return NativeAwaaz.muteCallForCommand();
  },

  restoreCallMic(): Promise<boolean> {
    return NativeAwaaz.restoreCallMic();
  },

  async callAction(action: CallAction): Promise<ActionResult> {
    return (await NativeAwaaz.callAction(action)) as ActionResult;
  },

  overlayShowCallControls(
    title: string,
    end: string,
    mute: string,
    speaker: string,
    close: string,
  ): Promise<boolean> {
    return NativeAwaaz.overlayShowCallControls(
      title,
      end,
      mute,
      speaker,
      close,
    );
  },

  startAudioStream(session: number, inCall: boolean): Promise<boolean> {
    return NativeAwaaz.startAudioStream(session, inCall);
  },

  stopAudioStream(session: number): Promise<boolean> {
    return NativeAwaaz.stopAudioStream(session);
  },

  startListening(
    locale: string,
    preferOffline: boolean,
    session: number,
    inCall: boolean,
    detectLanguage: boolean,
  ): Promise<boolean> {
    return NativeAwaaz.startListening(
      locale,
      preferOffline,
      session,
      inCall,
      detectLanguage,
    );
  },

  stopListening(session: number): Promise<boolean> {
    return NativeAwaaz.stopListening(session);
  },

  speak(text: string, locale: string): Promise<boolean> {
    return NativeAwaaz.speak(text, locale);
  },

  async checkVoice(locale: string): Promise<VoiceSupport> {
    return (await NativeAwaaz.checkVoice(locale)) as VoiceSupport;
  },

  async voiceLanguages(): Promise<VoiceLanguages> {
    return (await NativeAwaaz.voiceLanguages()) as VoiceLanguages;
  },

  stopSpeaking(): Promise<boolean> {
    return NativeAwaaz.stopSpeaking();
  },

  configureTrigger(enabled: boolean, windowMs: number): Promise<boolean> {
    return NativeAwaaz.configureTrigger(enabled, windowMs);
  },

  startPipelineService(reason: string): Promise<boolean> {
    return NativeAwaaz.startPipelineService(reason);
  },

  stopPipelineService(): Promise<boolean> {
    return NativeAwaaz.stopPipelineService();
  },

  startAgentTask(payload: AgentTaskPayload): Promise<boolean> {
    return NativeAwaaz.startAgentTask(payload);
  },

  stopAgentTask(): Promise<boolean> {
    return NativeAwaaz.stopAgentTask();
  },

  setSecret(key: string, value: string): Promise<boolean> {
    return NativeAwaaz.setSecret(key, value);
  },

  async getSecret(key: string): Promise<string | null> {
    const wrapped = (await NativeAwaaz.getSecret(key)) as {
      value?: string | null;
    };
    return wrapped.value ?? null;
  },

  deleteSecret(key: string): Promise<boolean> {
    return NativeAwaaz.deleteSecret(key);
  },

  hasSecret(key: string): Promise<boolean> {
    return NativeAwaaz.hasSecret(key);
  },
};

/** Narrowed view of a promise rejection coming from the native layer. */
export interface NativeError extends Error {
  readonly code?: NativeErrorCode | string;
}

/** Reads the stable error code off a rejection, or null for ordinary JS errors. */
export function nativeErrorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error as NativeError;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

/** Human-readable message for a rejection, safe to show in the UI. */
export function nativeErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return String(error);
}
