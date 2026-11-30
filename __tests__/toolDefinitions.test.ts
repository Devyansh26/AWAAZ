import { parseArguments, parseToolCall } from '../src/agent/ToolDefinitions';
import type { LlmToolCall } from '../src/agent/LlmClient';

/**
 * The model's output is untrusted input: a JSON string that can be truncated, fenced,
 * mistyped or simply wrong. Nothing reaches the phone without passing through here, so
 * these tests cover the malformed cases as seriously as the happy path.
 */

const call = (name: string, args: string): LlmToolCall => ({
  id: 'call_1',
  name,
  rawArguments: args,
});

describe('parseArguments', () => {
  it('parses ordinary JSON', () => {
    expect(parseArguments('{"nodeId": 3}')).toEqual({
      ok: true,
      value: { nodeId: 3 },
    });
  });

  it('treats an empty string as no arguments', () => {
    expect(parseArguments('')).toEqual({ ok: true, value: {} });
    expect(parseArguments('   ')).toEqual({ ok: true, value: {} });
  });

  it('unwraps a markdown fence the model added anyway', () => {
    const fenced = '```json\n{"app": "Chrome"}\n```';

    expect(parseArguments(fenced)).toEqual({
      ok: true,
      value: { app: 'Chrome' },
    });
  });

  it('repairs a trailing comma', () => {
    expect(parseArguments('{"nodeId": 3,}')).toEqual({
      ok: true,
      value: { nodeId: 3 },
    });
  });

  it('repairs an object truncated by the token limit', () => {
    const result = parseArguments('{"key": "flightStatus", "value": "on time"');

    expect(result).toEqual({
      ok: true,
      value: { key: 'flightStatus', value: 'on time' },
    });
  });

  it('repairs an unterminated string', () => {
    const result = parseArguments('{"summary": "all done');

    expect(result.ok).toBe(true);
  });

  it('gives up honestly on something that is not JSON at all', () => {
    const result = parseArguments('I will now tap the send button');

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('valid JSON');
  });
});

describe('parseToolCall', () => {
  it('parses a click', () => {
    const result = parseToolCall(call('click', '{"nodeId": 7}'));

    expect(result).toEqual({
      ok: true,
      action: { kind: 'click', args: { nodeId: 7 } },
    });
  });

  it('parses argument-free tools', () => {
    expect(parseToolCall(call('back', '{}'))).toEqual({
      ok: true,
      action: { kind: 'back', args: {} },
    });
    expect(parseToolCall(call('home', ''))).toEqual({
      ok: true,
      action: { kind: 'home', args: {} },
    });
  });

  it('applies schema defaults', () => {
    const result = parseToolCall(
      call('type_text', '{"nodeId": 2, "text": "hi"}'),
    );

    expect(result.ok && result.action.kind).toBe('type_text');
    expect(
      result.ok &&
        result.action.kind === 'type_text' &&
        result.action.args.submit,
    ).toBe(false);
  });

  it('defaults a missing scroll direction to forward', () => {
    const result = parseToolCall(call('scroll', '{}'));

    expect(
      result.ok &&
        result.action.kind === 'scroll' &&
        result.action.args.direction,
    ).toBe('forward');
  });

  it('rejects a tool it does not know, and says what is available', () => {
    const result = parseToolCall(call('send_whatsapp', '{}'));

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('Unknown tool');
    expect(result.ok === false && result.error).toContain('open_app');
  });

  it('rejects a missing required argument and names it', () => {
    const result = parseToolCall(call('open_app', '{}'));

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('app');
  });

  it('rejects a wrongly typed argument', () => {
    const result = parseToolCall(
      call('click', '{"nodeId": "the send button"}'),
    );

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('nodeId');
  });

  it('rejects a negative node id', () => {
    expect(parseToolCall(call('click', '{"nodeId": -1}')).ok).toBe(false);
  });

  it('rejects an out-of-range enum', () => {
    expect(parseToolCall(call('scroll', '{"direction": "sideways"}')).ok).toBe(
      false,
    );
  });

  it('parses stage_action, the most important call it can make', () => {
    const result = parseToolCall(
      call(
        'stage_action',
        '{"description": "Message to Rahul: Leaving now", "howToCommit": "tap Send", "nodeId": 12}',
      ),
    );

    expect(result.ok).toBe(true);
    if (result.ok && result.action.kind === 'stage_action') {
      expect(result.action.args.description).toContain('Rahul');
      expect(result.action.args.nodeId).toBe(12);
    }
  });

  it('accepts stage_action without a node id', () => {
    const result = parseToolCall(
      call(
        'stage_action',
        '{"description": "Book the cab", "howToCommit": "tap Confirm"}',
      ),
    );

    expect(result.ok).toBe(true);
  });

  it('parses remember, which is what makes multi-app tasks work', () => {
    const result = parseToolCall(
      call('remember', '{"key": "flightStatus", "value": "AI 806 on time"}'),
    );

    expect(
      result.ok && result.action.kind === 'remember' && result.action.args.key,
    ).toBe('flightStatus');
  });

  it('rejects a swipe missing a coordinate', () => {
    expect(
      parseToolCall(call('swipe', '{"x1": 0, "y1": 0, "x2": 100}')).ok,
    ).toBe(false);
  });

  it('rejects text longer than the schema allows', () => {
    const long = 'a'.repeat(3000);

    expect(
      parseToolCall(call('type_text', `{"nodeId":1,"text":"${long}"}`)).ok,
    ).toBe(false);
  });
});
