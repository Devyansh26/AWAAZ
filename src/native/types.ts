/**
 * The typed shape of the Kotlin ↔ TypeScript boundary.
 *
 * `NativeBridge` is the interface the agent depends on — never the raw TurboModule — so
 * the whole brain can be unit-tested against a fake phone. `AwaazNative.ts` provides the
 * real implementation; `__tests__/fakes/FakeNativeBridge.ts` provides the test double.
 */

/** Live state of everything Awaaz needs in order to run. */
export interface NativeStatus {
  /** The accessibility service is bound right now and can read/act on the screen. */
  readonly accessibilityConnected: boolean;
  /** The user has ticked Awaaz on in Settings — may be true while not yet bound. */
  readonly accessibilityEnabledInSettings: boolean;
  readonly microphone: boolean;
  readonly notifications: boolean;
  /** "Display over other apps" — required for the overlay and the Android 12+ FGS path. */
  readonly overlay: boolean;
  readonly batteryExempt: boolean;
  /** True while the foreground service holding a run is alive. */
  readonly pipelineRunning: boolean;
  readonly sdkInt: number;
  readonly manufacturer: string;
}

/** System screens Awaaz can deep-link the user to. */
export type SettingsKind =
  | 'accessibility'
  | 'overlay'
  | 'notifications'
  | 'battery'
  | 'appInfo';

/**
 * One node of the screen, as the agent sees it.
 *
 * Flags are present only when true and text fields only when they have content, because
 * this is serialised into every LLM prompt and an absent key is cheaper than `false`.
 * `[left, top, right, bottom]` bounds are in device pixels.
 */
export interface UiNode {
  /** Small integer, unique within one snapshot. Actions refer to nodes by this. */
  readonly id: number;
  readonly text?: string;
  readonly desc?: string;
  readonly hint?: string;
  /** Resource id suffix only, e.g. `search_box`. */
  readonly viewId?: string;
  /** Short widget name, e.g. `EditText`. */
  readonly className?: string;
  readonly clickable?: boolean;
  readonly longClickable?: boolean;
  readonly editable?: boolean;
  readonly scrollable?: boolean;
  readonly checkable?: boolean;
  readonly checked?: boolean;
  readonly focused?: boolean;
  /** A password field: its content is withheld natively and typing into it is refused. */
  readonly password?: boolean;
  readonly bounds: readonly [number, number, number, number];
  /** Nearest ancestor that also survived filtering. */
  readonly parentId?: number;
}

/** One reading of the screen — the agent's entire picture of what is in front of it. */
export interface ScreenSnapshot {
  /** Identifies this reading; actions must quote it so stale taps can be rejected. */
  readonly snapshotId: number;
  readonly packageName: string;
  readonly activityHint: string;
  readonly timestamp: number;
  readonly lastUiChangeAt: number;
  readonly nodes: readonly UiNode[];
  /** Nodes that passed the relevance filter, before the node budget was applied. */
  readonly relevantNodeCount: number;
  readonly totalNodeCount: number;
  /** True when the node budget forced nodes out of `nodes`. */
  readonly truncated: boolean;
  /** Content extends past the visible area; scrolling may reveal more. */
  readonly scrollableHint: boolean;
  /** Nothing readable in this window (FLAG_SECURE, game, canvas-rendered app). */
  readonly limited: boolean;
}

/** Options accepted by `getSnapshot`. Unknown keys are ignored natively. */
export interface SnapshotOptions {
  /** Node budget; defaults to 150. Clamped natively to 1–500. */
  readonly maxNodes?: number;
  /** Per-field text cap; defaults to 80 characters. Clamped natively to 8–500. */
  readonly maxTextLength?: number;
}

/** Why an action failed. The agent branches on these. */
export type ActionErrorType =
  /** The snapshot the action quoted is no longer current. Re-read the screen. */
  | 'STALE_SNAPSHOT'
  /** The node id is not in that snapshot. */
  | 'NODE_NOT_FOUND'
  /** The node has left the window — the screen moved. */
  | 'NODE_DETACHED'
  /** Nothing in the node's ancestry is actionable, and the gesture fallback failed. */
  | 'NOT_ACTIONABLE'
  /** No installed app matched. `candidates` lists near misses. */
  | 'APP_NOT_FOUND'
  | 'NO_SERVICE'
  /** Refused: Awaaz never types into password fields. */
  | 'PASSWORD_FIELD'
  /** Refused by the safety blocklist. */
  | 'BLOCKED'
  | 'GESTURE_FAILED'
  | 'TIMEOUT'
  | 'INTERNAL';

/**
 * Outcome of one action.
 *
 * Actions resolve rather than reject even when they fail: the agent has to read the
 * failure and choose differently, which it cannot do with an exception.
 */
export interface ActionResult {
  readonly success: boolean;
  /** Human- and LLM-readable explanation. */
  readonly message: string;
  readonly errorType?: ActionErrorType | null;
  /** `openApp` success. */
  readonly packageName?: string;
  readonly label?: string;
  /** `APP_NOT_FOUND`: the closest installed app labels. */
  readonly candidates?: readonly string[];
}

/** Which way to move scrollable content. */
export type ScrollDirection = 'forward' | 'backward';

/**
 * How a run was started.
 *
 * One vocabulary shared by the task payload, the pipeline and the run history, so a run's
 * origin survives the trip through the Headless JS task without translation.
 */
export type RunSource = 'volume' | 'tile' | 'overlay' | 'text' | 'app';

/** One line of the overlay's plan checklist. */
export interface OverlayPlanItem {
  readonly text: string;
  readonly state: 'pending' | 'active' | 'done' | 'failed' | 'skipped' | string;
}

/** What to show on the native overlay. Omitted fields are left as they are. */
export interface OverlayState {
  readonly status?: string;
  /** Live transcript while listening; empty hides the line. */
  readonly transcript?: string;
  readonly plan?: readonly OverlayPlanItem[];
}

/** Payload handed to the Headless JS agent task. */
export interface AgentTaskPayload {
  /** Discriminates what the task should do. */
  readonly kind: 'spike' | 'run';
  /** `spike`: how long to keep polling. */
  readonly durationMs?: number;
  /** `spike`: delay between snapshots. */
  readonly intervalMs?: number;
  /** `run`: the command, when it is already known (the Home text box). Omit to listen. */
  readonly task?: string;
  /** `run`: how the run was triggered, for the history. */
  readonly source?: RunSource;
}

/**
 * Stable error codes rejected by the native layer.
 *
 * The agent branches on these; messages are for humans and may be translated.
 */
export type NativeErrorCode =
  | 'E_NO_ACCESSIBILITY'
  | 'E_UNKNOWN_SETTING'
  | 'E_SERVICE_START'
  | 'E_SECURE_STORE'
  | 'E_INTERNAL';

/** Everything the JS layer is allowed to ask Android for. */
export interface NativeBridge {
  getStatus(): Promise<NativeStatus>;
  openSettings(kind: SettingsKind): Promise<boolean>;

  getSnapshot(options?: SnapshotOptions): Promise<ScreenSnapshot>;

  openApp(nameOrPackage: string): Promise<ActionResult>;
  click(snapshotId: number, nodeId: number): Promise<ActionResult>;
  longClick(snapshotId: number, nodeId: number): Promise<ActionResult>;
  typeText(
    snapshotId: number,
    nodeId: number,
    text: string,
    submit?: boolean,
  ): Promise<ActionResult>;
  scroll(direction: ScrollDirection): Promise<ActionResult>;
  swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs?: number,
  ): Promise<ActionResult>;
  tapXY(x: number, y: number): Promise<ActionResult>;
  back(): Promise<ActionResult>;
  home(): Promise<ActionResult>;
  recents(): Promise<ActionResult>;
  openNotifications(): Promise<ActionResult>;
  wait(ms: number): Promise<ActionResult>;
  /** Resolves as soon as the screen settles, or when the timeout passes. */
  waitForUiChange(timeoutMs: number): Promise<ActionResult>;

  /** Shows the native status panel. Must precede starting the service. */
  overlayShow(): Promise<boolean>;
  overlayUpdate(state: OverlayState): Promise<boolean>;
  /** Shows the single confirmation card; the answer arrives as an event. */
  overlayShowConfirmation(title: string, body: string): Promise<boolean>;
  overlayHide(): Promise<boolean>;

  startListening(locale: string, preferOffline?: boolean): Promise<boolean>;
  stopListening(): Promise<boolean>;
  speak(text: string, locale: string): Promise<boolean>;
  stopSpeaking(): Promise<boolean>;

  /** Pushes trigger preferences into the accessibility service. */
  configureTrigger(enabled: boolean, windowMs: number): Promise<boolean>;

  startPipelineService(reason: string): Promise<boolean>;
  stopPipelineService(): Promise<boolean>;
  startAgentTask(payload: AgentTaskPayload): Promise<boolean>;
  stopAgentTask(): Promise<boolean>;

  setSecret(key: string, value: string): Promise<boolean>;
  getSecret(key: string): Promise<string | null>;
  deleteSecret(key: string): Promise<boolean>;
  hasSecret(key: string): Promise<boolean>;
}
