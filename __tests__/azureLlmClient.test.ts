import { AzureLlmClient, parseCompletion } from '../src/agent/AzureLlmClient';
import { LlmError } from '../src/agent/LlmClient';
import { DEFAULT_SETTINGS } from '../src/data/AgentConfig';

/**
 * The client is the only thing between the agent and a cloud API that can fail in a dozen
 * ways. These tests pin the two things that matter: the request really is shaped the way
 * the agent's contract needs, and every failure becomes something a person could act on.
 */

const settings = { ...DEFAULT_SETTINGS, requestTimeoutMs: 1_000 };

const toolCallBody = {
  choices: [
    {
      message: {
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            function: { name: 'click', arguments: '{"nodeId": 4}' },
          },
        ],
      },
    },
  ],
  usage: { prompt_tokens: 120, completion_tokens: 8 },
};

function response(body: unknown, init: { status?: number } = {}): Response {
  const status = init.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

const request = {
  messages: [{ role: 'user' as const, content: 'go' }],
  tools: [
    {
      name: 'click',
      description: 'tap',
      parameters: { type: 'object', properties: {} },
    },
  ],
};

let fetchMock: jest.Mock;

beforeEach(() => {
  fetchMock = jest.fn();
  (globalThis as { fetch: unknown }).fetch = fetchMock;
});

describe('request building', () => {
  it('sends the agent contract: one required tool call, no parallel calls', async () => {
    fetchMock.mockResolvedValue(response(toolCallBody));

    await new AzureLlmClient(settings, 'secret-key').complete(request);

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.tool_choice).toBe('required');
    expect(body.parallel_tool_calls).toBe(false);
    expect(body.model).toBe(settings.deploymentName);
    expect(body.tools[0].type).toBe('function');
    expect(body.tools[0].function.name).toBe('click');
  });

  it('posts to the configured endpoint', async () => {
    fetchMock.mockResolvedValue(response(toolCallBody));

    await new AzureLlmClient(settings, 'k').complete(request);

    expect(fetchMock.mock.calls[0][0]).toBe(
      `${settings.azureBaseUrl}/chat/completions`,
    );
  });

  it('sends both token caps, because deployments disagree about which they accept', async () => {
    fetchMock.mockResolvedValue(response(toolCallBody));

    await new AzureLlmClient(settings, 'k').complete(request);

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.max_tokens).toBe(settings.maxCompletionTokens);
    expect(body.max_completion_tokens).toBe(settings.maxCompletionTokens);
  });

  it('prefers a Bearer token', async () => {
    fetchMock.mockResolvedValue(response(toolCallBody));

    await new AzureLlmClient(settings, 'secret-key').complete(request);

    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
      'Bearer secret-key',
    );
  });

  it('falls back to the api-key header when Bearer is rejected', async () => {
    fetchMock
      .mockResolvedValueOnce(response('unauthorized', { status: 401 }))
      .mockResolvedValueOnce(response(toolCallBody));

    const client = new AzureLlmClient(settings, 'secret-key');
    await client.complete(request);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers['api-key']).toBe('secret-key');
  });

  it('remembers which auth style worked and stops trying the other', async () => {
    fetchMock
      .mockResolvedValueOnce(response('unauthorized', { status: 401 }))
      .mockResolvedValue(response(toolCallBody));

    const client = new AzureLlmClient(settings, 'secret-key');
    await client.complete(request);
    fetchMock.mockClear();
    await client.complete(request);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers['api-key']).toBe('secret-key');
  });

  it('sends no key at all when a proxy is configured', async () => {
    fetchMock.mockResolvedValue(response(toolCallBody));

    await new AzureLlmClient(
      { ...settings, proxyBaseUrl: 'https://proxy.example.com/v1' },
      'secret-key',
    ).complete(request);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://proxy.example.com/v1/chat/completions');
    expect(init.headers.Authorization).toBeUndefined();
    expect(init.headers['api-key']).toBeUndefined();
  });
});

describe('error mapping', () => {
  const expectKind = async (
    status: number,
    body: unknown,
    kind: string,
  ): Promise<LlmError> => {
    fetchMock.mockResolvedValue(response(body, { status }));
    try {
      await new AzureLlmClient(settings, 'k').complete(request);
      throw new Error('expected a failure');
    } catch (error) {
      expect(error).toBeInstanceOf(LlmError);
      expect((error as LlmError).kind).toBe(kind);
      return error as LlmError;
    }
  };

  it('maps a bad key to an actionable auth error', async () => {
    const error = await expectKind(401, 'nope', 'auth');

    expect(error.message).toContain('Settings');
  });

  it('maps a missing deployment and names it', async () => {
    const error = await expectKind(404, 'not found', 'deploymentNotFound');

    expect(error.message).toContain(settings.deploymentName);
  });

  it('maps a content filter block', async () => {
    await expectKind(
      400,
      { error: { message: 'content_filter triggered' } },
      'contentFilter',
    );
  });

  it('maps a deployment that cannot do tools', async () => {
    await expectKind(
      400,
      { error: { message: 'tools are not supported' } },
      'toolsUnsupported',
    );
  });

  it('maps a lost connection', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));

    await expect(
      new AzureLlmClient(settings, 'k').complete(request),
    ).rejects.toMatchObject({ kind: 'network' });
  }, 20_000);
});

describe('retries', () => {
  it('retries a 429 and succeeds', async () => {
    fetchMock
      .mockResolvedValueOnce(response('slow down', { status: 429 }))
      .mockResolvedValueOnce(response(toolCallBody));

    const result = await new AzureLlmClient(settings, 'k').complete(request);

    expect(result.toolCall.name).toBe('click');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a 500 and succeeds', async () => {
    fetchMock
      .mockResolvedValueOnce(response('boom', { status: 503 }))
      .mockResolvedValueOnce(response(toolCallBody));

    await new AzureLlmClient(settings, 'k').complete(request);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up after the attempt limit', async () => {
    fetchMock.mockResolvedValue(response('slow down', { status: 429 }));

    await expect(
      new AzureLlmClient(settings, 'k').complete(request),
    ).rejects.toMatchObject({ kind: 'overloaded' });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    // Three backoffs of 700/1400/2800ms plus jitter outlast Jest's 5s default.
  }, 20_000);

  it('does not retry an auth failure — the key will not fix itself', async () => {
    fetchMock.mockResolvedValue(response('nope', { status: 401 }));

    await expect(
      new AzureLlmClient(settings, 'k').complete(request),
    ).rejects.toMatchObject({ kind: 'auth' });
    // Two calls: Bearer, then the api-key fallback. No further retries.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('parseCompletion', () => {
  it('extracts the tool call and usage', () => {
    const parsed = parseCompletion(toolCallBody);

    expect(parsed.toolCall).toEqual({
      id: 'call_1',
      name: 'click',
      rawArguments: '{"nodeId": 4}',
    });
    expect(parsed.usage).toEqual({ promptTokens: 120, completionTokens: 8 });
  });

  it('treats prose instead of a tool call as a deployment problem', () => {
    const prose = { choices: [{ message: { content: 'I will tap send.' } }] };

    expect(() => parseCompletion(prose)).toThrow(
      expect.objectContaining({ kind: 'toolsUnsupported' }),
    );
  });

  it('reports an empty response as malformed', () => {
    expect(() => parseCompletion({})).toThrow(
      expect.objectContaining({ kind: 'malformedResponse' }),
    );
  });

  it('defaults missing arguments to an empty object', () => {
    const noArgs = {
      choices: [
        { message: { tool_calls: [{ id: 'c', function: { name: 'back' } }] } },
      ],
    };

    expect(parseCompletion(noArgs).toolCall.rawArguments).toBe('{}');
  });
});
