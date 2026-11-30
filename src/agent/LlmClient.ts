/**
 * The model, as the agent sees it.
 *
 * `AgentLoop` depends on this interface and nothing else, so the whole brain can be
 * driven by a scripted fake in tests, and a different backend (a Responses-API client, a
 * proxy, a local model) can be dropped in without touching the loop.
 */

/** A message in the conversation sent to the model. */
export interface LlmMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string | readonly LlmContentPart[];
  /** Present on `tool` messages: which call this is the result of. */
  readonly toolCallId?: string;
}

/** Multimodal content. Text unless the vision fallback is sending a screenshot. */
export type LlmContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image_url'; readonly imageUrl: string };

/** One function the model may call, in OpenAI function-calling shape. */
export interface LlmToolDefinition {
  readonly name: string;
  readonly description: string;
  /** JSON Schema for the arguments. */
  readonly parameters: Record<string, unknown>;
}

/** What the model chose to do. Exactly one call per step, by construction. */
export interface LlmToolCall {
  readonly id: string;
  readonly name: string;
  /** Raw JSON string from the model — may be malformed, validate before use. */
  readonly rawArguments: string;
}

export interface LlmRequest {
  readonly messages: readonly LlmMessage[];
  readonly tools: readonly LlmToolDefinition[];
  /** Aborts the request when the user presses Stop. */
  readonly signal?: AbortSignal;
}

export interface LlmResponse {
  readonly toolCall: LlmToolCall;
  /** Any prose the model emitted alongside the call. Usually empty. */
  readonly text: string;
  readonly usage?: {
    readonly promptTokens: number;
    readonly completionTokens: number;
  };
}

/**
 * Why a model call failed, in terms the agent and the user can both act on.
 *
 * These exist because "request failed" is useless to someone holding a phone: a bad key
 * needs a trip to Settings, a rate limit needs patience, no network needs Wi-Fi.
 */
export type LlmErrorKind =
  /** 401/403 — the API key is missing, wrong, or not valid for this resource. */
  | 'auth'
  /** 404 — the deployment name does not exist on that endpoint. */
  | 'deploymentNotFound'
  /** 429 or 5xx that survived every retry. */
  | 'overloaded'
  /** The deployment rejected tools, or returned no tool call when one was required. */
  | 'toolsUnsupported'
  /** The deployment refuses image input. */
  | 'visionUnsupported'
  /** Azure refused the shape of the request; `detail` has its reason. */
  | 'badRequest'
  /** Azure's content filter blocked the prompt or the completion. */
  | 'contentFilter'
  /** No network, DNS failure, TLS failure. */
  | 'network'
  /** The request exceeded the configured timeout. */
  | 'timeout'
  /** The user pressed Stop. */
  | 'aborted'
  /** The response was not shaped like anything we can use. */
  | 'malformedResponse'
  | 'unknown';

/** An LLM failure the agent can branch on and the UI can explain. */
export class LlmError extends Error {
  /** Seconds the server asked us to wait. */
  readonly retryAfterSeconds: number | undefined;
  /** Optional request parameter the deployment refused. */
  readonly rejectedParameter: string | undefined;
  /** The server's own words. For Settings only: never log or speak it. */
  readonly detail: string | undefined;

  constructor(
    readonly kind: LlmErrorKind,
    message: string,
    /** HTTP status, when there was one. */
    readonly status?: number,
    options: {
      cause?: unknown;
      retryAfterSeconds?: number;
      rejectedParameter?: string;
      detail?: string;
    } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'LlmError';
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.rejectedParameter = options.rejectedParameter;
    this.detail = options.detail;
  }

  /** True when retrying the identical request might work. */
  get retryable(): boolean {
    return this.kind === 'overloaded' || this.kind === 'network';
  }
}

export interface LlmClient {
  /**
   * Asks the model for exactly one tool call.
   *
   * Throws [LlmError] rather than returning a failure: unlike an action failure, a model
   * failure is not something the agent can reason its way around mid-step.
   */
  complete(request: LlmRequest): Promise<LlmResponse>;
}
