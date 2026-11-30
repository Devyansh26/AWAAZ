import type {
  LlmClient,
  LlmRequest,
  LlmResponse,
  LlmToolCall,
} from '../../src/agent/LlmClient';
import { LlmError } from '../../src/agent/LlmClient';

/** A scripted model reply: the tool it calls and the arguments it passes. */
export interface ScriptedCall {
  readonly name: string;
  readonly args?: Record<string, unknown>;
  /** Raw string, when the test wants to exercise malformed output. */
  readonly raw?: string;
  /** Throw this instead of replying. */
  readonly error?: LlmError;
}

/**
 * A model that says exactly what the test tells it to.
 *
 * Replies are consumed in order; the last one repeats once the script runs out, which is
 * what lets a test say "and then it keeps failing the same way" in one line. Every request
 * is recorded, so a test can assert on what the agent actually showed the model — the
 * plan, the facts, the screen.
 */
export class FakeLlmClient implements LlmClient {
  private index = 0;

  readonly requests: LlmRequest[] = [];

  constructor(private readonly script: ScriptedCall[]) {}

  /** The prompt text of every request, for asserting on what the model was told. */
  get prompts(): string[] {
    return this.requests.map(request =>
      request.messages
        .map(message =>
          typeof message.content === 'string'
            ? message.content
            : message.content
                .map(part => (part.type === 'text' ? part.text : ''))
                .join(''),
        )
        .join('\n'),
    );
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    this.requests.push(request);
    if (request.signal?.aborted) {
      throw new LlmError('aborted', 'Stopped.');
    }

    const step =
      this.script[Math.min(this.index, this.script.length - 1)] ??
      ({ name: 'finish', args: { summary: 'done' } } as ScriptedCall);
    if (this.index < this.script.length - 1) {
      this.index += 1;
    }

    if (step.error) {
      throw step.error;
    }

    const toolCall: LlmToolCall = {
      id: `call_${this.index}`,
      name: step.name,
      rawArguments: step.raw ?? JSON.stringify(step.args ?? {}),
    };
    return { toolCall, text: '' };
  }
}

/** Shorthand for the planner's reply. */
export function planCall(
  subGoals: {
    id: number;
    goal: string;
    targetApp?: string;
    sensitive?: boolean;
    kind?: string;
    expect?: string[];
    wantOn?: boolean;
    searchQueryEnglish?: string;
    contactName?: string;
    messageBody?: string;
    messageTranslated?: boolean;
  }[],
  extra: {
    language?: string;
    replyLanguage?: string;
    intent?: string;
    searchQueryEnglish?: string;
    appNameEnglish?: string;
    contactName?: string;
    messageBody?: string;
  } = {},
): ScriptedCall {
  return {
    name: 'submit_plan',
    args: {
      detectedLanguage: extra.language ?? 'en',
      replyLanguage: extra.replyLanguage ?? extra.language ?? 'en',
      intentEnglish: extra.intent ?? 'test plan',
      searchQueryEnglish: extra.searchQueryEnglish,
      appNameEnglish: extra.appNameEnglish,
      contactName: extra.contactName,
      messageBody: extra.messageBody,
      subGoals,
    },
  };
}
