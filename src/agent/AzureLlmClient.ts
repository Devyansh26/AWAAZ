import type { AgentSettings } from '../data/AgentConfig';
import { effectiveBaseUrl, requiresApiKey } from '../data/AgentConfig';
import { logger } from '../util/logger';
import type {
  LlmClient,
  LlmContentPart,
  LlmMessage,
  LlmRequest,
  LlmResponse,
  LlmToolCall,
} from './LlmClient';
import { LlmError } from './LlmClient';

/**
 * Azure OpenAI through its OpenAI-compatible `v1` surface.
 *
 * Written against `fetch` directly rather than the `openai` package, which does not work
 * reliably in React Native. Three things it is careful about:
 *
 *  - **Auth.** The v1 endpoint takes `Authorization: Bearer`, the classic Azure endpoints
 *    take `api-key`. Rather than guess, it tries Bearer and falls back once on 401,
 *    remembering which worked for the rest of the session.
 *  - **Exactly one tool call.** `tool_choice: "required"` with
 *    `parallel_tool_calls: false`, so a step is always one decision.
 *  - **Giving up well.** Retries only what is worth retrying, honours `Retry-After`, and
 *    turns every other failure into an `LlmError` the UI can explain to a person.
 */
export class AzureLlmClient implements LlmClient {
  /** Which auth header worked. Null until the first successful call. */
  private authStyle: 'bearer' | 'apiKey' | null = null;

  constructor(
    private readonly settings: AgentSettings,
    /** Null when a proxy holds the credential instead. */
    private readonly apiKey: string | null,
  ) {}

  /** Attempts for a retryable failure, including the first try. */
  private static readonly MAX_ATTEMPTS = 4;

  private static readonly BASE_BACKOFF_MS = 700;

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const body = this.buildBody(request);
    const payload = await this.post('/chat/completions', body, request.signal);
    return parseCompletion(payload);
  }

  /**
   * Checks the deployment really can do what Awaaz needs.
   *
   * Reachability, auth and a trivial tool call in one round trip — because a deployment
   * that answers chat but refuses tools looks healthy right up until the first real run.
   */
  async testConnection(
    signal?: AbortSignal,
  ): Promise<{ ok: true; detail: string }> {
    await this.complete({
      messages: [
        {
          role: 'system',
          content:
            'You are a connectivity probe. Call the report tool once and stop.',
        },
        { role: 'user', content: 'Report that you are reachable.' },
      ],
      tools: [
        {
          name: 'report',
          description: 'Reports that the connection works.',
          parameters: {
            type: 'object',
            properties: {
              status: { type: 'string', description: 'Any short string.' },
            },
            required: ['status'],
            additionalProperties: false,
          },
        },
      ],
      ...(signal ? { signal } : {}),
    });
    const auth =
      this.authStyle === 'apiKey' ? 'api-key header' : 'Bearer token';
    return {
      ok: true,
      detail: `${this.settings.deploymentName} replied with a tool call (auth: ${auth}).`,
    };
  }

  private buildBody(request: LlmRequest): Record<string, unknown> {
    return {
      model: this.settings.deploymentName,
      messages: request.messages.map(toWireMessage),
      tools: request.tools.map(tool => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
      // The agent's contract: every step is exactly one decision.
      tool_choice: 'required',
      parallel_tool_calls: false,
      temperature: this.settings.temperature,
      // Deployments disagree about which of these they accept; sending both lets the
      // same client work against a reasoning model and a classic chat model.
      max_completion_tokens: this.settings.maxCompletionTokens,
      max_tokens: this.settings.maxCompletionTokens,
    };
  }

  /** POSTs with retries, timeout and the auth fallback. */
  private async post(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const url = `${effectiveBaseUrl(this.settings)}${path}`;
    let lastError: LlmError | null = null;

    for (let attempt = 1; attempt <= AzureLlmClient.MAX_ATTEMPTS; attempt++) {
      try {
        return await this.postOnce(url, body, signal);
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

  private async postOnce(
    url: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const styles: ('bearer' | 'apiKey')[] = this.authStyle
      ? [this.authStyle]
      : ['bearer', 'apiKey'];

    let authFailure: LlmError | null = null;
    for (const style of styles) {
      const response = await this.send(url, body, style, signal);
      if (response.status === 401 || response.status === 403) {
        authFailure = await this.describeFailure(response);
        // Only worth trying the other header style while we still do not know which
        // this endpoint wants.
        continue;
      }
      if (!response.ok) {
        throw await this.describeFailure(response);
      }
      this.authStyle = style;
      return await this.readJson(response);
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
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey && requiresApiKey(this.settings)) {
      if (style === 'bearer') {
        headers.Authorization = `Bearer ${this.apiKey}`;
      } else {
        headers['api-key'] = this.apiKey;
      }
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
      return await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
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

  private async readJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch (error) {
      throw new LlmError(
        'malformedResponse',
        'The model returned something that was not JSON.',
        response.status,
        { cause: error },
      );
    }
  }

  /** Turns an HTTP failure into something a person could act on. */
  private async describeFailure(response: Response): Promise<LlmError> {
    const text = await response.text().catch(() => '');
    const detail = text.slice(0, 400);

    switch (response.status) {
      case 401:
      case 403:
        return new LlmError(
          'auth',
          'Azure rejected the API key. Check it in Settings.',
          response.status,
        );
      case 404:
        return new LlmError(
          'deploymentNotFound',
          `No deployment named "${this.settings.deploymentName}" at that endpoint. Check the deployment name in Settings.`,
          404,
        );
      case 400:
        if (/content[_ ]filter/i.test(detail)) {
          return new LlmError(
            'contentFilter',
            "Azure's content filter blocked this request.",
            400,
          );
        }
        if (/tool|function/i.test(detail)) {
          return new LlmError(
            'toolsUnsupported',
            'This deployment does not support tool calling, which Awaaz needs. Deploy a model that does.',
            400,
          );
        }
        return new LlmError(
          'unknown',
          `Azure rejected the request: ${detail}`,
          400,
        );
      case 429:
        return new LlmError('overloaded', 'Rate limited by Azure.', 429);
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
          `Azure returned ${response.status}: ${detail}`,
          response.status,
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
  const header = (error as { retryAfterSeconds?: number }).retryAfterSeconds;
  return typeof header === 'number' ? header * 1000 : null;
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
