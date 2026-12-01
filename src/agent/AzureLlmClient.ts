import type { AgentSettings } from '../data/AgentConfig';
import { effectiveBaseUrl, requiresApiKey, usesProxy } from '../data/AgentConfig';
import { logger, redact } from '../util/logger';
import type {
  LlmClient,
  LlmContentPart,
  LlmMessage,
  LlmRequest,
  LlmResponse,
  LlmToolCall,
  LlmToolDefinition,
} from './LlmClient';
import { LlmError } from './LlmClient';
import { TOOL_DEFINITIONS } from './ToolDefinitions';

/** Outcome of one part of the connection test. */
export interface ProbeResult {
  readonly ok: boolean;
  readonly detail: string;
}

export interface ConnectionReport {
  readonly reachability: ProbeResult;
  readonly tools: ProbeResult;
  readonly vision: ProbeResult;
}

interface WireResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly text: string;
  readonly retryAfter?: number;
  json(): unknown;
}

const PROBE_TOOL: LlmToolDefinition = {
  name: 'report',
  description: 'Reports that the connection works.',
  parameters: {
    type: 'object',
    properties: { status: { type: 'string' } },
    required: ['status'],
    additionalProperties: false,
  },
};

/** A one-pixel PNG: enough to learn whether images are accepted. */
const PROBE_IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const OPTIONAL_PARAMETERS = [
  'max_completion_tokens',
  'temperature',
  'parallel_tool_calls',
] as const;

/** Function tools are refused while reasoning is on. */
const TOOLS_NEED_NO_REASONING = 'reasoning_effort';

/** Function tools are refused on chat completions altogether. */
const TOOLS_NEED_RESPONSES = 'responses';

/**
 * What each deployment has refused, for the life of the process.
 *
 * A client is built per run, so without this every run would pay for rediscovery.
 */
const learned = new Map<string, Set<string>>();

/** For tests. */
export function forgetDeployments(): void {
  learned.clear();
}

/** Which optional parameter a 400 complains about, if any. */
function rejectedParameter(detail: string): string | undefined {
  if (!/unsupported|unrecognized|not support|unknown|does not/i.test(detail)) {
    return undefined;
  }
  return OPTIONAL_PARAMETERS.find(name => detail.includes(name));
}

interface AzureErrorBody {
  error?: { message?: string; code?: string | null; param?: string | null };
}

function azureError(body: string): AzureErrorBody['error'] {
  try {
    return (JSON.parse(body) as AzureErrorBody).error;
  } catch {
    return undefined;
  }
}

/** Azure's explanation, with anything key-shaped removed. */
function azureReason(body: string): string {
  return redact(azureError(body)?.message ?? body).slice(0, 300);
}

/** The error's code and field: enough to debug from a log, with no request content. */
function azureCode(body: string): string {
  const error = azureError(body);
  const parts = [error?.code, error?.param].filter(Boolean);
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/** A `/responses` payload in the shape `parseCompletion` reads. */
function fromResponses(payload: unknown): unknown {
  const { output, status, usage } = payload as {
    output?: {
      type?: string;
      call_id?: string;
      name?: string;
      arguments?: string;
    }[];
    status?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const calls = (output ?? []).filter(item => item.type === 'function_call');
  return {
    choices: [
      {
        finish_reason: status === 'incomplete' ? 'length' : 'stop',
        message: {
          content: null,
          tool_calls: calls.map(item => ({
            id: item.call_id,
            function: { name: item.name, arguments: item.arguments },
          })),
        },
      },
    ],
    usage: {
      prompt_tokens: usage?.input_tokens,
      completion_tokens: usage?.output_tokens,
    },
  };
}

function toResponsesMessage(message: LlmMessage): Record<string, unknown> {
  if (typeof message.content === 'string') {
    return { role: message.role, content: message.content };
  }
  return {
    role: message.role,
    content: message.content.map(part =>
      part.type === 'text'
        ? { type: 'input_text', text: part.text }
        : { type: 'input_image', image_url: part.imageUrl },
    ),
  };
}

function parseJson(text: string, status: number): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new LlmError(
      'malformedResponse',
      'The model returned something that was not JSON.',
      status,
      { cause: error },
    );
  }
}

/**
 * Azure OpenAI through its OpenAI-compatible `v1` surface.
 *
 * Written against `fetch` directly rather than the `openai` package, which does not work
 * reliably in React Native. Three things it is careful about:
 *
 *  - **Auth.** Azure's own header is `api-key`; some gateways only take
 *    `Authorization: Bearer`. It tries `api-key` first and falls back once on 401,
 *    remembering which worked for the rest of the session.
 *  - **Exactly one tool call.** `tool_choice: "required"` with
 *    `parallel_tool_calls: false`, so a step is always one decision.
 *  - **Giving up well.** Retries only what is worth retrying, honours `Retry-After`, and
 *    turns every other failure into an `LlmError` the UI can explain to a person.
 */
export class AzureLlmClient implements LlmClient {
  /** Which auth header worked. Null until the first successful call. */
  private authStyle: 'bearer' | 'apiKey' | null = null;

  /** Optional parameters this deployment has rejected; left out from then on. */
  private get rejected(): Set<string> {
    const key = `${effectiveBaseUrl(this.settings)}|${
      this.settings.deploymentName
    }`;
    const known = learned.get(key) ?? new Set<string>();
    learned.set(key, known);
    return known;
  }

  constructor(
    private readonly settings: AgentSettings,
    /** Null when a proxy holds the credential instead. */
    private readonly apiKey: string | null,
    /**
     * Shared password for the `awaaz_server`, when it asks for one.
     *
     * Not an Azure credential and never sent to Azure: it only proves to your own proxy
     * that this phone is allowed to spend your quota.
     */
    private readonly proxyToken: string | null = null,
  ) {}

  /** Attempts for a retryable failure, including the first try. */
  private static readonly MAX_ATTEMPTS = 4;

  private static readonly BASE_BACKOFF_MS = 700;

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const payload = await this.post(request);
    return parseCompletion(payload);
  }

  /**
   * Checks reachability, tool calling and vision separately.
   *
   * Never throws: each part reports its own outcome, because "connection failed" does not
   * tell anyone whether to fix the Wi-Fi, the key or the deployment.
   */
  async testConnection(signal?: AbortSignal): Promise<ConnectionReport> {
    const skipped: ProbeResult = { ok: false, detail: 'Not checked.' };
    const reachability = await this.probe(
      {
        messages: [{ role: 'user', content: 'Reply with: ok' }],
        tools: [],
        ...(signal ? { signal } : {}),
      },
      `${this.settings.deploymentName} answered.`,
    );
    if (!reachability.ok) {
      return { reachability, tools: skipped, vision: skipped };
    }
    const tools = await this.probe(
      {
        messages: [{ role: 'user', content: 'Call the report tool once.' }],
        // With the agent's real tools, so a schema it refuses shows up here too.
        tools: [PROBE_TOOL, ...TOOL_DEFINITIONS],
        ...(signal ? { signal } : {}),
      },
      'Tool calling works.',
    );
    const vision = await this.probe(
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'What colour is this image?' },
              { type: 'image_url', imageUrl: PROBE_IMAGE },
            ],
          },
        ],
        tools: [],
        ...(signal ? { signal } : {}),
      },
      'Image input works.',
    );
    return { reachability, tools, vision };
  }

  private async probe(
    request: LlmRequest,
    success: string,
  ): Promise<ProbeResult> {
    try {
      const payload = await this.post(request);
      if (request.tools.length > 0) {
        parseCompletion(payload);
      } else if (!(payload as { choices?: unknown[] })?.choices?.length) {
        return { ok: false, detail: 'The model returned no answer.' };
      }
      return { ok: true, detail: success };
    } catch (error) {
      const { message, detail } = toLlmError(error);
      const who = usesProxy(this.settings) ? 'The server' : 'Azure';
      return {
        ok: false,
        detail: detail ? `${message} ${who} says: ${detail}` : message,
      };
    }
  }

  private buildBody(request: LlmRequest): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.settings.deploymentName,
      messages: request.messages.map(toWireMessage),
      temperature: this.settings.temperature,
      // Reasoning deployments reject `max_tokens`, older ones reject this; a rejection
      // swaps to the other. Sending both is itself rejected by many deployments.
      max_completion_tokens: this.settings.maxCompletionTokens,
    };
    if (request.tools.length > 0) {
      body.tools = request.tools.map(tool => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }));
      // The agent's contract: every step is exactly one decision.
      body.tool_choice = 'required';
      body.parallel_tool_calls = false;
      if (this.rejected.has(TOOLS_NEED_NO_REASONING)) {
        body.reasoning_effort = 'none';
      }
    }
    if (this.rejected.has('max_completion_tokens')) {
      delete body.max_completion_tokens;
      body.max_tokens = this.settings.maxCompletionTokens;
    }
    if (this.rejected.has('temperature')) {
      delete body.temperature;
    }
    if (this.rejected.has('parallel_tool_calls')) {
      delete body.parallel_tool_calls;
    }
    return body;
  }

  /** The same request in the shape `/responses` takes. */
  private buildResponsesBody(request: LlmRequest): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.settings.deploymentName,
      input: request.messages.map(toResponsesMessage),
      tools: request.tools.map(tool => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        // Strict is the default here and would refuse optional arguments.
        strict: false,
      })),
      tool_choice: 'required',
      max_output_tokens: this.settings.maxCompletionTokens,
      // This endpoint keeps conversations by default. Screen contents must not be kept.
      store: false,
    };
    if (!this.rejected.has('parallel_tool_calls')) {
      body.parallel_tool_calls = false;
    }
    return body;
  }

  /** POSTs with retries, timeout and the auth fallback. */
  private async post(request: LlmRequest): Promise<unknown> {
    const { signal } = request;
    let lastError: LlmError | null = null;

    for (let attempt = 1; attempt <= AzureLlmClient.MAX_ATTEMPTS; attempt++) {
      try {
        return await this.postAdapting(request);
      } catch (error) {
        const llmError = error instanceof LlmError ? error : toLlmError(error);
        lastError = llmError;
        if (!llmError.retryable || attempt === AzureLlmClient.MAX_ATTEMPTS) {
          throw llmError;
        }
        const waitMs = this.backoffMs(attempt, llmError);
        logger.warn(
          `LLM call failed (${llmError.kind}); retry ${attempt} in ${waitMs}ms`,
        );
        await sleep(waitMs, signal);
      }
    }
    throw lastError ?? new LlmError('unknown', 'The model call failed.');
  }

  /** Retries at once when a deployment rejects one of our optional parameters. */
  private async postAdapting(request: LlmRequest): Promise<unknown> {
    const base = effectiveBaseUrl(this.settings);
    while (true) {
      try {
        if (
          request.tools.length > 0 &&
          this.rejected.has(TOOLS_NEED_RESPONSES)
        ) {
          return fromResponses(
            await this.postOnce(
              `${base}/responses`,
              this.buildResponsesBody(request),
              request.signal,
            ),
          );
        }
        return await this.postOnce(
          `${base}/chat/completions`,
          this.buildBody(request),
          request.signal,
        );
      } catch (error) {
        const parameter =
          error instanceof LlmError ? error.rejectedParameter : undefined;
        if (
          parameter === TOOLS_NEED_NO_REASONING &&
          this.rejected.has(parameter) &&
          !this.rejected.has(TOOLS_NEED_RESPONSES)
        ) {
          // Turning reasoning off was not enough; the other endpoint is the last resort.
          logger.info('Deployment needs the responses endpoint for tools');
          this.rejected.add(TOOLS_NEED_RESPONSES);
          continue;
        }
        if (!parameter || this.rejected.has(parameter)) {
          throw error;
        }
        logger.info(`Deployment rejects ${parameter}; continuing without it`);
        this.rejected.add(parameter);
      }
    }
  }

  private async postOnce(
    url: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const styles: ('bearer' | 'apiKey')[] = this.authStyle
      ? [this.authStyle]
      : requiresApiKey(this.settings)
      ? ['apiKey', 'bearer']
      : ['apiKey'];

    let authFailure: LlmError | null = null;
    for (const style of styles) {
      const response = await this.send(url, body, style, signal);
      if (response.status === 401 || response.status === 403) {
        authFailure = this.describeFailure(response);
        // Only worth trying the other header style while we still do not know which
        // this endpoint wants.
        continue;
      }
      if (!response.ok) {
        throw this.describeFailure(response);
      }
      this.authStyle = style;
      return response.json();
    }
    throw (
      authFailure ?? new LlmError('auth', 'Azure rejected the API key.', 401)
    );
  }

  private async send(
    url: string,
    body: Record<string, unknown>,
    style: 'bearer' | 'apiKey',
    signal?: AbortSignal,
  ): Promise<WireResponse> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey && requiresApiKey(this.settings)) {
      if (style === 'bearer') {
        headers.Authorization = `Bearer ${this.apiKey}`;
      } else {
        headers['api-key'] = this.apiKey;
      }
    } else if (this.proxyToken) {
      // The proxy strips this before forwarding; Azure never sees it.
      headers['x-awaaz-token'] = this.proxyToken;
    }

    // One controller so the request honours both the user's Stop and our own timeout.
    const controller = new AbortController();
    const onAbort = (): void => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timeout = setTimeout(
      () => controller.abort(),
      this.settings.requestTimeoutMs,
    );

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      // Read the body inside the timeout: a server that sends headers and then stalls
      // would otherwise hang the run.
      const text = await response.text();
      const { status } = response;
      const retryAfter = Number(response.headers?.get('retry-after') ?? NaN);
      return {
        ok: response.ok,
        status,
        text,
        ...(Number.isFinite(retryAfter) ? { retryAfter } : {}),
        json: () => parseJson(text, status),
      };
    } catch (error) {
      if (signal?.aborted) {
        throw new LlmError('aborted', 'Stopped.');
      }
      if (controller.signal.aborted) {
        throw new LlmError(
          'timeout',
          `The model did not answer within ${Math.round(
            this.settings.requestTimeoutMs / 1000,
          )}s.`,
        );
      }
      throw new LlmError('network', 'No connection to the model.', undefined, {
        cause: error,
      });
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Turns an HTTP failure into something a person could act on. */
  private describeFailure(response: WireResponse): LlmError {
    const detail = response.text.slice(0, 2000);

    switch (response.status) {
      case 401:
      case 403:
        // Which credential is wrong depends entirely on who answered.
        return new LlmError(
          'auth',
          usesProxy(this.settings)
            ? 'The Awaaz server rejected this phone. Check the server token in Settings.'
            : 'Azure rejected the API key. Check it in Settings.',
          response.status,
        );
      case 404:
        return new LlmError(
          'deploymentNotFound',
          usesProxy(this.settings)
            ? 'The Awaaz server has no model endpoint at that URL. Check the server URL in Settings.'
            : `No deployment named "${this.settings.deploymentName}" at that endpoint. Check the deployment name in Settings.`,
          404,
        );
      case 400: {
        if (/content[_ ]filter/i.test(detail)) {
          return new LlmError(
            'contentFilter',
            "Azure's content filter blocked this request.",
            400,
          );
        }
        const parameter = /reasoning_effort/.test(detail)
          ? TOOLS_NEED_NO_REASONING
          : rejectedParameter(detail);
        if (parameter) {
          return new LlmError(
            'unknown',
            `This deployment rejects the ${parameter} setting.`,
            400,
            { rejectedParameter: parameter, detail: azureReason(detail) },
          );
        }
        if (/\b(image|vision)\b|image_url/i.test(detail)) {
          return new LlmError(
            'visionUnsupported',
            'This deployment does not accept images.',
            400,
          );
        }
        // Only when Azure says so: a 400 that merely mentions a tool is usually something
        // fixable, and "deploy another model" would be the wrong advice.
        if (
          /(tools?|tool_choice|function calling)['"`]? (is|are) not supported|does not support (tools?|function)|support tool/i.test(
            detail,
          )
        ) {
          return new LlmError(
            'toolsUnsupported',
            'This deployment does not support tool calling, which Awaaz needs. Deploy a model that does.',
            400,
            { detail: azureReason(detail) },
          );
        }
        return new LlmError(
          'badRequest',
          `Azure rejected the request${azureCode(detail)}.`,
          400,
          { detail: azureReason(detail) },
        );
      }
      case 429:
        return new LlmError('overloaded', 'Rate limited by Azure.', 429, {
          ...(response.retryAfter !== undefined
            ? { retryAfterSeconds: response.retryAfter }
            : {}),
        });
      default:
        if (response.status >= 500) {
          return new LlmError(
            'overloaded',
            `Azure error ${response.status}.`,
            response.status,
          );
        }
        return new LlmError(
          'unknown',
          `Azure returned ${response.status}.`,
          response.status,
          { detail: azureReason(detail) },
        );
    }
  }

  /** Exponential backoff with jitter, unless the server named a delay. */
  private backoffMs(attempt: number, error: LlmError): number {
    const retryAfter = retryAfterMs(error);
    if (retryAfter !== null) {
      return retryAfter;
    }
    const base = AzureLlmClient.BASE_BACKOFF_MS * 2 ** (attempt - 1);
    // Jitter keeps several retrying clients from synchronising.
    return Math.round(base * (0.7 + Math.random() * 0.6));
  }
}

/** `Retry-After` carried on the error, in milliseconds. */
function retryAfterMs(error: LlmError): number | null {
  const seconds = error.retryAfterSeconds;
  // Capped: a person is waiting, and a minute of silence reads as a crash.
  return seconds === undefined ? null : Math.min(seconds, 20) * 1000;
}

function toWireMessage(message: LlmMessage): Record<string, unknown> {
  const base: Record<string, unknown> = { role: message.role };
  if (message.toolCallId) {
    base.tool_call_id = message.toolCallId;
  }
  if (typeof message.content === 'string') {
    base.content = message.content;
    return base;
  }
  base.content = message.content.map((part: LlmContentPart) =>
    part.type === 'text'
      ? { type: 'text', text: part.text }
      : { type: 'image_url', image_url: { url: part.imageUrl } },
  );
  return base;
}

/**
 * Pulls the single tool call out of a completion.
 *
 * Models occasionally answer with prose despite `tool_choice: "required"`; that is a
 * `toolsUnsupported` signal rather than a parse bug, and saying so points the user at the
 * actual problem (their deployment) instead of at Awaaz.
 */
export function parseCompletion(payload: unknown): LlmResponse {
  const choice = (payload as { choices?: { message?: unknown }[] })
    ?.choices?.[0];
  if (!choice) {
    const filtered = (payload as { prompt_filter_results?: unknown })
      ?.prompt_filter_results;
    if (filtered) {
      throw new LlmError(
        'contentFilter',
        "Azure's content filter blocked this request.",
      );
    }
    throw new LlmError('malformedResponse', 'The model returned no choices.');
  }

  const message = choice.message as
    | {
        content?: string | null;
        tool_calls?: {
          id?: string;
          function?: { name?: string; arguments?: string };
        }[];
      }
    | undefined;

  if (
    (choice as { finish_reason?: string }).finish_reason === 'length' &&
    !message?.tool_calls?.length
  ) {
    throw new LlmError(
      'malformedResponse',
      'The model ran out of room before answering.',
    );
  }

  const call = message?.tool_calls?.[0];
  if (!call?.function?.name) {
    throw new LlmError(
      'toolsUnsupported',
      'The model replied without calling a tool. The deployment may not support tool calling.',
    );
  }

  const toolCall: LlmToolCall = {
    id: call.id ?? 'call_0',
    name: call.function.name,
    rawArguments: call.function.arguments ?? '{}',
  };

  const usageRaw = (
    payload as {
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    }
  ).usage;

  return {
    toolCall,
    text: message?.content ?? '',
    ...(usageRaw
      ? {
          usage: {
            promptTokens: usageRaw.prompt_tokens ?? 0,
            completionTokens: usageRaw.completion_tokens ?? 0,
          },
        }
      : {}),
  };
}

function toLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) {
    return error;
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new LlmError('aborted', 'Stopped.');
  }
  return new LlmError(
    'unknown',
    error instanceof Error ? error.message : String(error),
    undefined,
    { cause: error },
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort(): void {
      clearTimeout(timer);
      reject(new LlmError('aborted', 'Stopped.'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
