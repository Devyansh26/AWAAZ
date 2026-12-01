/**
 * Everything about how Awaaz talks to its model and how hard it tries.
 *
 * Defaults live here; every one is editable in Settings and persisted by `settingsStore`.
 * The API key is deliberately **not** part of this — it lives in the Android Keystore,
 * reached through `AwaazNative.getSecret`.
 */

/** Key the Azure API key is stored under in the Keystore. */
export const AZURE_API_KEY_SECRET = 'azure.apiKey';

/** Key the Awaaz server token is stored under in the Keystore. */
export const PROXY_TOKEN_SECRET = 'proxy.token';

/**
 * The `awaaz_server` this build talks to. **The one line to change when it moves.**
 *
 * Compiled in rather than typed into Settings: a tester should install the APK and have it
 * work, with no URL to paste and no Azure key anywhere on the phone. There is deliberately
 * no screen that edits this — see `settingsStore.loadSettings`, which forces the stored
 * value back to this constant on every launch so that changing it here always takes
 * effect, and a URL saved by an older build can never shadow it.
 *
 * Use the public URL of your running `awaaz_server/` — a tunnel (`cloudflared tunnel
 * --url http://localhost:8787`) or a LAN address. Either `https://host` or
 * `https://host/v1` works. Leaving it empty falls back to calling Azure directly, which
 * needs a key in the Keystore and has no UI to put one there: development only.
 */
export const AWAAZ_SERVER_URL = 'https://kq9k7kfn-8787.inc1.devtunnels.ms';

/** Azure AI Foundry project endpoint, OpenAI-compatible v1 surface. */
export const DEFAULT_AZURE_BASE_URL =
  'https://devyans-resource.services.ai.azure.com/openai/v1';

/** Deployment name, sent as the `model` field. Not the base model name. */
export const DEFAULT_DEPLOYMENT_NAME = 'gpt-6-luna';

/** Which speech recogniser to use. */
export type SttEngineKind = 'android' | 'vexyl';

/** Key the Vexyl API key is stored under in the Keystore. */
export const VEXYL_API_KEY_SECRET = 'vexyl.apiKey';

/** How the agent should behave when it is about to do something. */
export type RunMode =
  /** Normal: act freely, stage anything irreversible for one confirmation. */
  | 'normal'
  /** Plan and narrate but never touch another app. */
  | 'dryRun'
  /** Ask before every single action. For debugging a misbehaving run. */
  | 'confirmEveryStep';

export interface AgentSettings {
  // --- Model ---
  readonly azureBaseUrl: string;
  readonly deploymentName: string;
  /**
   * The `awaaz_server` to call instead of Azure. When set, no API key leaves the phone.
   *
   * Not user-editable and not persisted: `loadSettings` overwrites it with
   * [AWAAZ_SERVER_URL] every launch. It stays a settings field rather than being read
   * straight from the constant only so that tests can drive both paths.
   */
  readonly proxyBaseUrl: string;
  /** Deployments differ on which token cap they accept; both are sent configurably. */
  readonly maxCompletionTokens: number;
  readonly temperature: number;
  readonly requestTimeoutMs: number;

  // --- Agent ---
  readonly maxStepsPerGoal: number;
  readonly maxStepsTotal: number;
  readonly runMode: RunMode;
  /** Let the agent ask for a screenshot when a screen exposes no usable nodes. */
  readonly visionFallback: boolean;
  /** Node budget per snapshot. Lower is cheaper and blunter. */
  readonly maxNodesPerSnapshot: number;

  // --- Voice ---
  readonly sttEngine: SttEngineKind;
  /** VEXYL-STT server, e.g. `ws://127.0.0.1:8091` or `wss://…`. */
  readonly vexylUrl: string;
  readonly ttsEnabled: boolean;
  /** Listen for a spoken stop while a voice-started run is working. */
  readonly voiceStop: boolean;

  // --- Triggers ---
  /** Window in which two Volume-Down presses count as a double press. */
  readonly doublePressWindowMs: number;
  readonly volumeTriggerEnabled: boolean;

  // --- Safety ---
  /** Packages Awaaz refuses to operate, whatever the plan says. */
  readonly blockedPackages: readonly string[];
}

/**
 * Banking, UPI and payment apps are blocked by default.
 *
 * Not because the agent would necessarily get them wrong, but because the cost of being
 * wrong there is unrecoverable. Editable in Settings for anyone who disagrees.
 */
export const DEFAULT_BLOCKED_PACKAGES: readonly string[] = [
  'com.google.android.apps.nbu.paisa.user', // Google Pay India
  'net.one97.paytm',
  'in.org.npci.upiapp', // BHIM
  'com.phonepe.app',
  'com.whatsapp.w4b', // WhatsApp Business (payments)
  'com.sbi.lotusintouch',
  'com.csam.icici.bank.imobile',
  'com.snapwork.hdfc',
  'com.axis.mobile',
  'com.msf.kbank.mobile', // Kotak
  'com.awaaz.app', // Awaaz never operates itself
];

export const DEFAULT_SETTINGS: AgentSettings = {
  azureBaseUrl: DEFAULT_AZURE_BASE_URL,
  deploymentName: DEFAULT_DEPLOYMENT_NAME,
  proxyBaseUrl: AWAAZ_SERVER_URL,
  // Reasoning deployments spend this budget thinking before they call a tool.
  maxCompletionTokens: 4096,
  // Low but not zero: the planner needs a little freedom to phrase sub-goals, and a
  // stuck agent benefits from not repeating the identical failing action.
  temperature: 0.2,
  requestTimeoutMs: 30_000,

  maxStepsPerGoal: 20,
  maxStepsTotal: 60,
  runMode: 'normal',
  visionFallback: false,
  maxNodesPerSnapshot: 100,

  sttEngine: 'android',
  vexylUrl: 'ws://127.0.0.1:8091',
  ttsEnabled: true,
  voiceStop: true,

  doublePressWindowMs: 400,
  volumeTriggerEnabled: true,

  blockedPackages: DEFAULT_BLOCKED_PACKAGES,
};

/** The base URL requests actually go to: the proxy when configured, else Azure. */
export function effectiveBaseUrl(settings: AgentSettings): string {
  const proxy = settings.proxyBaseUrl.trim();
  return (proxy || settings.azureBaseUrl).replace(/\/+$/, '');
}

/** True when requests go to an `awaaz_server` rather than straight to Azure. */
export function usesProxy(settings: AgentSettings): boolean {
  return settings.proxyBaseUrl.trim().length > 0;
}

/** True when the key should be sent — a proxy holds its own credential. */
export function requiresApiKey(settings: AgentSettings): boolean {
  return !usesProxy(settings);
}
