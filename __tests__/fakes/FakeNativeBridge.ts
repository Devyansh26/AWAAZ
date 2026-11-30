import type {
  ActionResult,
  AgentTaskPayload,
  NativeBridge,
  NativeStatus,
  OverlayState,
  ScreenSnapshot,
  ScrollDirection,
  SettingsKind,
  SnapshotOptions,
  UiNode,
} from '../../src/native/types';

/**
 * A fake phone.
 *
 * The agent only ever talks to `NativeBridge`, so every behaviour that matters — reading
 * the screen, acting on it, staging a sensitive action — can be driven from a test with no
 * device attached. Scripted screens are returned in order; the last one repeats once the
 * script runs out, which is what a settled screen looks like.
 */
export class FakeNativeBridge implements NativeBridge {
  /** Snapshots handed out by successive `getSnapshot` calls. */
  screens: Partial<ScreenSnapshot>[] = [];

  /** When set, the next `getSnapshot` call rejects with this error instead. */
  snapshotError: Error | null = null;

  /** Every call made through the bridge, for assertions. */
  readonly calls: { method: string; args: unknown[] }[] = [];

  status: NativeStatus = {
    accessibilityConnected: true,
    accessibilityEnabledInSettings: true,
    microphone: true,
    notifications: true,
    overlay: true,
    batteryExempt: false,
    pipelineRunning: false,
    sdkInt: 34,
    manufacturer: 'FakeCo',
  };

  private secrets = new Map<string, string>();
  private snapshotIndex = 0;
  private nextSnapshotId = 1;

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }

  /** Calls made to [method], in order. */
  callsTo(method: string): unknown[][] {
    return this.calls
      .filter(call => call.method === method)
      .map(call => call.args);
  }

  async getStatus(): Promise<NativeStatus> {
    this.record('getStatus');
    return this.status;
  }

  async openSettings(kind: SettingsKind): Promise<boolean> {
    this.record('openSettings', kind);
    return true;
  }

  async getSnapshot(options?: SnapshotOptions): Promise<ScreenSnapshot> {
    this.record('getSnapshot', options);
    if (this.snapshotError) {
      const error = this.snapshotError;
      this.snapshotError = null;
      throw error;
    }
    const scripted =
      this.screens[
        Math.min(this.snapshotIndex, Math.max(0, this.screens.length - 1))
      ] ?? {};
    if (this.snapshotIndex < this.screens.length - 1) {
      this.snapshotIndex += 1;
    }
    const nodes = scripted.nodes ?? [];
    return {
      snapshotId: this.nextSnapshotId++,
      packageName: 'com.example.app',
      activityHint: 'FakeScreen',
      timestamp: Date.now(),
      lastUiChangeAt: Date.now(),
      relevantNodeCount: nodes.length,
      totalNodeCount: nodes.length * 3,
      truncated: false,
      scrollableHint: false,
      limited: nodes.length < 3,
      ...scripted,
      nodes,
    };
  }

  /**
   * Results to return for named actions, e.g. `{click: {success: false, ...}}`.
   *
   * Anything not listed succeeds, which keeps happy-path tests short.
   */
  actionResults: Partial<Record<string, ActionResult>> = {};

  /** Returns the scripted result for [method], or a generic success. */
  private actionResult(method: string): ActionResult {
    return (
      this.actionResults[method] ?? { success: true, message: `fake ${method}` }
    );
  }

  async openApp(nameOrPackage: string): Promise<ActionResult> {
    this.record('openApp', nameOrPackage);
    return this.actionResult('openApp');
  }

  async click(snapshotId: number, nodeId: number): Promise<ActionResult> {
    this.record('click', snapshotId, nodeId);
    return this.actionResult('click');
  }

  async longClick(snapshotId: number, nodeId: number): Promise<ActionResult> {
    this.record('longClick', snapshotId, nodeId);
    return this.actionResult('longClick');
  }

  async typeText(
    snapshotId: number,
    nodeId: number,
    text: string,
    submit?: boolean,
  ): Promise<ActionResult> {
    this.record('typeText', snapshotId, nodeId, text, submit);
    return this.actionResult('typeText');
  }

  async scroll(direction: ScrollDirection): Promise<ActionResult> {
    this.record('scroll', direction);
    return this.actionResult('scroll');
  }

  async swipe(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs?: number,
  ): Promise<ActionResult> {
    this.record('swipe', x1, y1, x2, y2, durationMs);
    return this.actionResult('swipe');
  }

  async tapXY(x: number, y: number): Promise<ActionResult> {
    this.record('tapXY', x, y);
    return this.actionResult('tapXY');
  }

  async back(): Promise<ActionResult> {
    this.record('back');
    return this.actionResult('back');
  }

  async home(): Promise<ActionResult> {
    this.record('home');
    return this.actionResult('home');
  }

  async recents(): Promise<ActionResult> {
    this.record('recents');
    return this.actionResult('recents');
  }

  async openNotifications(): Promise<ActionResult> {
    this.record('openNotifications');
    return this.actionResult('openNotifications');
  }

  async wait(ms: number): Promise<ActionResult> {
    this.record('wait', ms);
    return this.actionResult('wait');
  }

  async waitForUiChange(timeoutMs: number): Promise<ActionResult> {
    this.record('waitForUiChange', timeoutMs);
    return this.actionResult('waitForUiChange');
  }

  /** Answer the fake gives to `overlayShowConfirmation`, via the pipeline's event. */
  confirmAnswer = true;

  async overlayShow(): Promise<boolean> {
    this.record('overlayShow');
    return true;
  }

  async overlayUpdate(state: OverlayState): Promise<boolean> {
    this.record('overlayUpdate', state);
    return true;
  }

  async overlayShowConfirmation(title: string, body: string): Promise<boolean> {
    this.record('overlayShowConfirmation', title, body);
    return true;
  }

  async overlayHide(): Promise<boolean> {
    this.record('overlayHide');
    return true;
  }

  async startListening(
    locale: string,
    preferOffline?: boolean,
  ): Promise<boolean> {
    this.record('startListening', locale, preferOffline);
    return true;
  }

  async stopListening(): Promise<boolean> {
    this.record('stopListening');
    return true;
  }

  async speak(text: string, locale: string): Promise<boolean> {
    this.record('speak', text, locale);
    return true;
  }

  async stopSpeaking(): Promise<boolean> {
    this.record('stopSpeaking');
    return true;
  }

  async configureTrigger(enabled: boolean, windowMs: number): Promise<boolean> {
    this.record('configureTrigger', enabled, windowMs);
    return true;
  }

  async startPipelineService(reason: string): Promise<boolean> {
    this.record('startPipelineService', reason);
    this.status = { ...this.status, pipelineRunning: true };
    return true;
  }

  async stopPipelineService(): Promise<boolean> {
    this.record('stopPipelineService');
    this.status = { ...this.status, pipelineRunning: false };
    return true;
  }

  async startAgentTask(payload: AgentTaskPayload): Promise<boolean> {
    this.record('startAgentTask', payload);
    return true;
  }

  async stopAgentTask(): Promise<boolean> {
    this.record('stopAgentTask');
    return true;
  }

  async setSecret(key: string, value: string): Promise<boolean> {
    this.record('setSecret', key);
    this.secrets.set(key, value);
    return true;
  }

  async getSecret(key: string): Promise<string | null> {
    this.record('getSecret', key);
    return this.secrets.get(key) ?? null;
  }

  async deleteSecret(key: string): Promise<boolean> {
    this.record('deleteSecret', key);
    return this.secrets.delete(key);
  }

  async hasSecret(key: string): Promise<boolean> {
    this.record('hasSecret', key);
    return this.secrets.has(key);
  }
}

/**
 * Builds a `UiNode` with sensible defaults, so a test can state only what it cares about.
 *
 * Mirrors what `SnapshotBuilder` produces on the Kotlin side: ids start at 1, flags are
 * present only when true, bounds are `[left, top, right, bottom]`.
 */
export function node(
  id: number,
  overrides: Partial<Omit<UiNode, 'id'>> = {},
): UiNode {
  return {
    id,
    bounds: [0, id * 100, 1080, id * 100 + 90],
    ...overrides,
  };
}
