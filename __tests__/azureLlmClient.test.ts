import {
  AzureLlmClient,
  forgetDeployments,
  parseCompletion,
} from '../src/agent/AzureLlmClient';
import { LlmError } from '../src/agent/LlmClient';
import { DEFAULT_SETTINGS } from '../src/data/AgentConfig';

/**
 * The client is the only thing between the agent and a cloud API that can fail in a dozen
 * ways. These tests pin the two things that matter: the request really is shaped the way
 * the agent's contract needs, and every failure becomes something a person could act on.
 */

// `proxyBaseUrl` is pinned empty rather than inherited: a build that ships with a default
// Awaaz server URL must not quietly turn every test below into a proxy test.
const settings = {
  ...DEFAULT_SETTINGS,
  proxyBaseUrl: '',
  requestTimeoutMs: 1_000,
};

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
  forgetDeployments();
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

  it('sends one token cap, and swaps it when the deployment rejects it', async () => {
    fetchMock
      .mockResolvedValueOnce(
        response("Unsupported parameter: 'max_completion_tokens'", {
          status: 400,
        }),
      )
      .mockResolvedValue(response(toolCallBody));

    const client = new AzureLlmClient(settings, 'k');
    await client.complete(request);
    await client.complete(request);

    const bodies = fetchMock.mock.calls.map(call => JSON.parse(call[1].body));
    expect(bodies[0].max_tokens).toBeUndefined();
    expect(bodies[1].max_tokens).toBe(settings.maxCompletionTokens);
    expect(bodies[1].max_completion_tokens).toBeUndefined();
    // Remembered: the second call does not pay for the discovery again.
    expect(bodies).toHaveLength(3);
  });

  it('drops temperature for deployments that reject it', async () => {
    fetchMock
      .mockResolvedValueOnce(
        response("'temperature' does not support 0.2", { status: 400 }),
      )
      .mockResolvedValue(response(toolCallBody));

    await new AzureLlmClient(settings, 'k').complete(request);

    expect(
      JSON.parse(fetchMock.mock.calls[1][1].body).temperature,
    ).toBeUndefined();
  });

  it('sends the api-key header first', async () => {
    fetchMock.mockResolvedValue(response(toolCallBody));

    await new AzureLlmClient(settings, 'secret-key').complete(request);

    const { headers } = fetchMock.mock.calls[0][1];
    expect(headers['api-key']).toBe('secret-key');
    expect(headers.Authorization).toBeUndefined();
  });

  it('falls back to Bearer once and remembers it', async () => {
    fetchMock
      .mockResolvedValueOnce(response('unauthorized', { status: 401 }))
      .mockResolvedValue(response(toolCallBody));

    const client = new AzureLlmClient(settings, 'secret-key');
    await client.complete(request);
    await client.complete(request);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe(
      'Bearer secret-key',
    );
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

  it('proves itself to its own proxy with the server token', async () => {
    fetchMock.mockResolvedValue(response(toolCallBody));

    await new AzureLlmClient(
      { ...settings, proxyBaseUrl: 'https://proxy.example.com' },
      null,
      'shared-server-token',
    ).complete(request);

    const { headers } = fetchMock.mock.calls[0][1];
    expect(headers['x-awaaz-token']).toBe('shared-server-token');
    // Still not an Azure credential: the proxy adds that itself.
    expect(headers['api-key']).toBeUndefined();
    expect(headers.Authorization).toBeUndefined();
  });

  it('never sends the server token to Azure directly', async () => {
    fetchMock.mockResolvedValue(response(toolCallBody));

    await new AzureLlmClient(settings, 'secret-key', 'shared-server-token')
      .complete(request);

    const { headers } = fetchMock.mock.calls[0][1];
    expect(headers['x-awaaz-token']).toBeUndefined();
    expect(headers['api-key']).toBe('secret-key');
  });

  it('blames the server, not the key, when a proxy returns 401', async () => {
    fetchMock.mockResolvedValue(
      response({ error: { message: 'bad token' } }, { status: 401 }),
    );

    await expect(
      new AzureLlmClient(
        { ...settings, proxyBaseUrl: 'https://proxy.example.com' },
        null,
        'wrong',
      ).complete(request),
    ).rejects.toThrow(/Awaaz server rejected this phone/);
  });

  it('tries only one auth style against a proxy', async () => {
    fetchMock.mockResolvedValue(
      response({ error: { message: 'bad token' } }, { status: 401 }),
    );

    await new AzureLlmClient(
      { ...settings, proxyBaseUrl: 'https://proxy.example.com' },
      null,
      'wrong',
    )
      .complete(request)
      .catch(() => undefined);

    // Retrying a second header style would only be guessing at Azure's shape.
    expect(fetchMock).toHaveBeenCalledTimes(1);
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

describe('testConnection', () => {
  const ok = { choices: [{ message: { content: 'ok' } }] };

  it('reports reachability, tools and vision separately', async () => {
    fetchMock
      .mockResolvedValueOnce(response(ok))
      .mockResolvedValueOnce(response(toolCallBody))
      .mockResolvedValueOnce(
        response('image input is invalid', { status: 400 }),
      );

    const report = await new AzureLlmClient(settings, 'k').testConnection();

    expect(report.reachability.ok).toBe(true);
    expect(report.tools.ok).toBe(true);
    expect(report.vision).toEqual({
      ok: false,
      detail: 'This deployment does not accept images.',
    });
  });

  it('checks nothing further when the endpoint is unreachable', async () => {
    fetchMock.mockResolvedValue(response('nope', { status: 404 }));

    const report = await new AzureLlmClient(settings, 'k').testConnection();

    expect(report.reachability.ok).toBe(false);
    expect(report.tools.detail).toBe('Not checked.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

it('says the model ran out of room instead of blaming tool support', () => {
  expect(() =>
    parseCompletion({
      choices: [{ finish_reason: 'length', message: { content: '' } }],
    }),
  ).toThrow('ran out of room');
});

it('times out when the body stalls after the headers', async () => {
  fetchMock.mockImplementation(async (_url, init) => ({
    ok: true,
    status: 200,
    text: () =>
      new Promise((_resolve, reject) =>
        init.signal.addEventListener('abort', () =>
          reject(new Error('aborted')),
        ),
      ),
  }));

  await expect(
    new AzureLlmClient({ ...settings, requestTimeoutMs: 20 }, 'k').complete(
      request,
    ),
  ).rejects.toMatchObject({ kind: 'timeout' });
});

describe('deployments that refuse tools while reasoning is on', () => {
  const refusal = {
    error: {
      message:
        "Function tools with reasoning_effort are not supported for gpt-6-luna in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.",
      code: null,
      param: 'reasoning_effort',
    },
  };
  const temperature = {
    error: { message: "Unsupported value: 'temperature' does not support 0.2" },
  };
  const sent = (index: number) =>
    JSON.parse(fetchMock.mock.calls[index][1].body);
  const url = (index: number) => fetchMock.mock.calls[index][0] as string;
  const bad = (body: unknown) => response(body, { status: 400 });

  it('turns reasoning off and carries on', async () => {
    fetchMock
      .mockResolvedValueOnce(bad(temperature))
      .mockResolvedValueOnce(bad(refusal))
      .mockResolvedValue(response(toolCallBody));

    const reply = await new AzureLlmClient(settings, 'k').complete(request);

    expect(reply.toolCall.name).toBe('click');
    expect(sent(0).reasoning_effort).toBeUndefined();
    expect(sent(2).reasoning_effort).toBe('none');
    expect(sent(2).tool_choice).toBe('required');
  });

  it('remembers across runs, which each build a new client', async () => {
    fetchMock
      .mockResolvedValueOnce(bad(refusal))
      .mockResolvedValue(response(toolCallBody));

    await new AzureLlmClient(settings, 'k').complete(request);
    await new AzureLlmClient(settings, 'k').complete(request);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sent(2).reasoning_effort).toBe('none');
  });

  it('does not carry what it learned to a different deployment', async () => {
    fetchMock
      .mockResolvedValueOnce(bad(refusal))
      .mockResolvedValue(response(toolCallBody));

    await new AzureLlmClient(settings, 'k').complete(request);
    await new AzureLlmClient(
      { ...settings, deploymentName: 'other' },
      'k',
    ).complete(request);

    expect(sent(2).reasoning_effort).toBeUndefined();
  });

  it('moves to the responses endpoint when that is still refused', async () => {
    fetchMock
      .mockResolvedValueOnce(bad(refusal))
      .mockResolvedValueOnce(bad(refusal))
      .mockResolvedValue(
        response({
          status: 'completed',
          output: [
            { type: 'reasoning' },
            {
              type: 'function_call',
              call_id: 'c1',
              name: 'click',
              arguments: '{"nodeId":4}',
            },
          ],
        }),
      );

    const reply = await new AzureLlmClient(settings, 'k').complete(request);

    expect(url(2)).toBe(`${settings.azureBaseUrl}/responses`);
    expect(sent(2).store).toBe(false);
    expect(sent(2).tools[0]).toMatchObject({ name: 'click', strict: false });
    expect(reply.toolCall).toEqual({
      id: 'c1',
      name: 'click',
      rawArguments: '{"nodeId":4}',
    });
  });

  it('gives up rather than looping when everything is refused', async () => {
    fetchMock.mockResolvedValue(bad(refusal));

    await expect(
      new AzureLlmClient(settings, 'k').complete(request),
    ).rejects.toBeInstanceOf(LlmError);
    expect(fetchMock.mock.calls.length).toBeLessThan(6);
  });

  it('passes Test connection, using the real tools', async () => {
    fetchMock
      .mockResolvedValueOnce(
        response({ choices: [{ message: { content: 'ok' } }] }),
      )
      .mockResolvedValueOnce(bad(refusal))
      .mockResolvedValue(response(toolCallBody));

    const report = await new AzureLlmClient(settings, 'k').testConnection();

    expect(report.tools.ok).toBe(true);
    expect(
      sent(1).tools.map((t: { function: { name: string } }) => t.function.name),
    ).toContain('open_app');
  });
});

it("shows Azure's own reason in Settings, and does not blame the model", async () => {
  fetchMock
    .mockResolvedValueOnce(response({ choices: [{ message: {} }] }))
    .mockResolvedValue(
      response(
        {
          error: {
            message: "Invalid schema for function 'open_app'",
            code: 'invalid_function_parameters',
          },
        },
        { status: 400 },
      ),
    );

  const { tools } = await new AzureLlmClient(settings, 'k').testConnection();

  expect(tools.detail).toContain("Invalid schema for function 'open_app'");
  expect(tools.detail).not.toContain('Deploy a model');
});

it("keeps Azure's free text out of the message that gets logged", async () => {
  fetchMock.mockResolvedValue(
    response(
      { error: { message: 'bad input: private text', code: 'invalid_value' } },
      { status: 400 },
    ),
  );

  await expect(
    new AzureLlmClient(settings, 'k').complete(request),
  ).rejects.toMatchObject({
    kind: 'badRequest',
    message: 'Azure rejected the request (invalid_value).',
  });
});
