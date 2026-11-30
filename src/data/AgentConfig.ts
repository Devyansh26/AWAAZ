/**
 * Everything about how Awaaz talks to its model and how hard it tries.
 *
 * Defaults live here; every one is editable in Settings and persisted by `settingsStore`.
 * The API key is deliberately **not** part of this — it lives in the Android Keystore,
 * reached through `AwaazNative.getSecret`.
 */

/** Key the Azure API key is stored under in the Keystore. */
export const AZURE_API_KEY_SECRET = 'azure.apiKey';

/** Azure AI Foundry project endpoint, OpenAI-compatible v1 surface. */
export const DEFAULT_AZURE_BASE_URL =
  'https://devyans-resource.services.ai.azure.com/openai/v1';

/** Deployment name, sent as the `model` field. Not the base model name. */
export const DEFAULT_DEPLOYMENT_NAME = 'gpt-6-luna';

/** Which speech recogniser to use. */
export type SttEngineKind = 'android' | 'cloud';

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
   * When set, requests go here instead and carry no API key.
   *
   * This is the production-shaped deployment: the key lives on a server you control
   * rather than on the phone. See SECURITY.md.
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
  /** BCP-47 locale for recognition, e.g. `hi-IN`, `en-IN`. */
  readonly sttLocale: string;
  /** Azure deployment used when `sttEngine` is `cloud`. */
  readonly cloudSttDeployment: string;
  readonly ttsEnabled: boolean;
  readonly preferBluetoothMic: boolean;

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
  proxyBaseUrl: '',
  maxCompletionTokens: 1024,
  // Low but not zero: the planner needs a little freedom to phrase sub-goals, and a
  // stuck agent benefits from not repeating the identical failing action.
  temperature: 0.2,
  requestTimeoutMs: 30_000,

  maxStepsPerGoal: 20,
  maxStepsTotal: 60,
  runMode: 'normal',
  visionFallback: false,
  maxNodesPerSnapshot: 150,

  sttEngine: 'android',
  sttLocale: 'hi-IN',
  cloudSttDeployment: 'whisper',
  ttsEnabled: true,
  preferBluetoothMic: false,

  doublePressWindowMs: 400,
  volumeTriggerEnabled: true,

  blockedPackages: DEFAULT_BLOCKED_PACKAGES,
};

/** Locales offered in Settings. The model replies in whatever the user actually spoke. */
export const SUPPORTED_STT_LOCALES: readonly {
  code: string;
  label: string;
}[] = [
  { code: 'hi-IN', label: 'Hindi / Hinglish' },
  { code: 'en-IN', label: 'English (India)' },
  { code: 'en-US', label: 'English (US)' },
  { code: 'bn-IN', label: 'Bengali' },
  { code: 'ta-IN', label: 'Tamil' },
  { code: 'te-IN', label: 'Telugu' },
  { code: 'mr-IN', label: 'Marathi' },
  { code: 'gu-IN', label: 'Gujarati' },
  { code: 'kn-IN', label: 'Kannada' },
  { code: 'ml-IN', label: 'Malayalam' },
  { code: 'pa-IN', label: 'Punjabi' },
  { code: 'ur-IN', label: 'Urdu' },
];

/** The base URL requests actually go to: the proxy when configured, else Azure. */
export function effectiveBaseUrl(settings: AgentSettings): string {
  const proxy = settings.proxyBaseUrl.trim();
  return (proxy || settings.azureBaseUrl).replace(/\/+$/, '');
}

/** True when the key should be sent — a proxy holds its own credential. */
export function requiresApiKey(settings: AgentSettings): boolean {
  return settings.proxyBaseUrl.trim().length === 0;
}
