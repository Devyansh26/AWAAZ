import type { z } from 'zod';
import { SYSTEM_CONTROLS } from '../native/types';
import type { LlmToolDefinition, LlmToolCall } from './LlmClient';
import type { AgentAction, AgentActionKind } from './types';
import {
  askUserArgs,
  clickArgs,
  failArgs,
  finishArgs,
  goalDoneArgs,
  openAppArgs,
  rememberArgs,
  requestScreenshotArgs,
  scrollArgs,
  stageActionArgs,
  swipeArgs,
  systemControlArgs,
  typeTextArgs,
  waitArgs,
} from './types';

/**
 * The agent's entire vocabulary.
 *
 * The model can only ever emit one of these calls with schema-valid arguments — it cannot
 * invent a capability. That is the structural half of Awaaz's prompt-injection defence:
 * however persuasive the text on screen, the worst it can do is choose badly among these.
 *
 * Descriptions are written for the model, not for us; they are the only instructions it
 * gets about when each tool is appropriate.
 */

const NO_ARGS = {
  type: 'object',
  properties: {},
  additionalProperties: false,
} as const;

/** OpenAI function definitions, sent with every request. */
export const TOOL_DEFINITIONS: readonly LlmToolDefinition[] = [
  {
    name: 'open_app',
    description:
      'Launch an app by its name, e.g. "WhatsApp", "Chrome", "Settings". Always prefer ' +
      'this over hunting for an icon on the home screen.',
    parameters: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'App name or package name.' },
      },
      required: ['app'],
      additionalProperties: false,
    },
  },
  {
    name: 'click',
    description: 'Tap a node from the current screen snapshot.',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'integer', description: 'The node id to tap.' },
      },
      required: ['nodeId'],
      additionalProperties: false,
    },
  },
  {
    name: 'long_click',
    description: 'Long-press a node, for context menus and selection.',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'integer' },
      },
      required: ['nodeId'],
      additionalProperties: false,
    },
  },
  {
    name: 'type_text',
    description:
      'Type into an editable node. Set submit=true to press the keyboard Search/Go/Send ' +
      'key afterwards. Never use this on a node marked password.',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'integer' },
        text: { type: 'string' },
        submit: {
          type: 'boolean',
          description: 'Press the IME action key after typing.',
        },
      },
      required: ['nodeId', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'scroll',
    description:
      'Scroll the main scrollable area. Use forward to see content further down.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['forward', 'backward'] },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'swipe',
    description:
      'Drag between two screen coordinates. Use only when no node will do — for ' +
      'carousels, sliders and canvas-rendered apps.',
    parameters: {
      type: 'object',
      properties: {
        x1: { type: 'number' },
        y1: { type: 'number' },
        x2: { type: 'number' },
        y2: { type: 'number' },
        durationMs: { type: 'integer' },
      },
      required: ['x1', 'y1', 'x2', 'y2'],
      additionalProperties: false,
    },
  },
  {
    name: 'back',
    description: 'Press the system Back button.',
    parameters: NO_ARGS,
  },
  {
    name: 'home',
    description: 'Go to the home screen.',
    parameters: NO_ARGS,
  },
  {
    name: 'wait',
    description:
      'Wait for the screen to settle, e.g. while something loads. Prefer a short wait ' +
      'over repeating an action that seemed to do nothing.',
    parameters: {
      type: 'object',
      properties: { ms: { type: 'integer' } },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'system_control',
    description:
      'Switch the torch, step the volume, or open Quick Settings, notifications or the ' +
      'Wi-Fi screen. Use this instead of hunting for them.',
    parameters: {
      type: 'object',
      properties: {
        control: { type: 'string', enum: [...SYSTEM_CONTROLS] },
      },
      required: ['control'],
      additionalProperties: false,
    },
  },
  {
    name: 'request_screenshot',
    description:
      'Ask for a picture of the screen. Use only when the snapshot is marked limited ' +
      'or clearly does not describe what the user is looking at.',
    parameters: {
      type: 'object',
      properties: { reason: { type: 'string' } },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'remember',
    description:
      'Store a fact for later steps — a fare, a flight status, a name, an ETA. Facts ' +
      'travel across apps; this is how a later sub-goal uses what an earlier one found.',
    parameters: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'Short identifier, e.g. "flightStatus".',
        },
        value: { type: 'string' },
      },
      required: ['key', 'value'],
      additionalProperties: false,
    },
  },
  {
    name: 'ask_user',
    description:
      'Ask the user a question when you genuinely cannot proceed without an answer — a ' +
      'missing recipient, several contacts with that name. Their spoken answer comes ' +
      'back in FACTS. Do not use it for progress updates or to confirm an action.',
    parameters: {
      type: 'object',
      properties: { question: { type: 'string' } },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    name: 'stage_action',
    description:
      'Call this INSTEAD of performing an irreversible action (sending, booking, paying, ' +
      'posting, deleting). Fill in every field first and get the screen to the point ' +
      'where one more tap would commit it, then describe exactly what is about to happen. ' +
      'The user confirms everything at once at the end.',
    parameters: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          description:
            "What will happen, in the user's language, with the real values: " +
            'recipient, amount, destination, message text.',
        },
        howToCommit: {
          type: 'string',
          description: 'The exact final tap, e.g. "tap the Send button".',
        },
        nodeId: {
          type: 'integer',
          description: 'The node that commits it, if it is on screen now.',
        },
      },
      required: ['description', 'howToCommit'],
      additionalProperties: false,
    },
  },
  {
    name: 'goal_done',
    description:
      'The current sub-goal is complete. Say briefly what was achieved.',
    parameters: {
      type: 'object',
      properties: { summary: { type: 'string' } },
      required: ['summary'],
      additionalProperties: false,
    },
  },
  {
    name: 'fail',
    description:
      'This sub-goal cannot be completed. Say why. The plan will be reconsidered.',
    parameters: {
      type: 'object',
      properties: { reason: { type: 'string' } },
      required: ['reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'finish',
    description:
      'The whole task is complete. Summarise the result in one or two short sentences ' +
      "in the user's language. Call this as soon as everything is done.",
    parameters: {
      type: 'object',
      properties: { summary: { type: 'string' } },
      required: ['summary'],
      additionalProperties: false,
    },
  },
];

/** Maps each tool name to the schema its arguments must satisfy. */
const ARG_SCHEMAS = {
  open_app: openAppArgs,
  click: clickArgs,
  long_click: clickArgs,
  type_text: typeTextArgs,
  scroll: scrollArgs,
  swipe: swipeArgs,
  wait: waitArgs,
  system_control: systemControlArgs,
  request_screenshot: requestScreenshotArgs,
  remember: rememberArgs,
  ask_user: askUserArgs,
  stage_action: stageActionArgs,
  goal_done: goalDoneArgs,
  fail: failArgs,
  finish: finishArgs,
} as const satisfies Partial<Record<AgentActionKind, z.ZodTypeAny>>;

/** Result of validating a model's tool call. */
export type ParsedAction =
  | { ok: true; action: AgentAction }
  | { ok: false; error: string };

/**
 * Validates one tool call into an [AgentAction].
 *
 * Returns a failure rather than throwing, because a malformed call is a normal event the
 * loop handles by telling the model what was wrong and asking again.
 */
export function parseToolCall(call: LlmToolCall): ParsedAction {
  const name = call.name as AgentActionKind;

  if (name === 'back' || name === 'home') {
    return { ok: true, action: { kind: name, args: {} } };
  }

  const schema = (ARG_SCHEMAS as Record<string, z.ZodTypeAny | undefined>)[
    name
  ];
  if (!schema) {
    return {
      ok: false,
      error: `Unknown tool "${call.name}". Use one of: ${TOOL_DEFINITIONS.map(
        t => t.name,
      ).join(', ')}.`,
    };
  }

  const json = parseArguments(call.rawArguments);
  if (!json.ok) {
    return { ok: false, error: json.error };
  }

  const parsed = schema.safeParse(json.value);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    return {
      ok: false,
      error: `Invalid arguments for ${call.name} — ${issues}.`,
    };
  }

  return { ok: true, action: { kind: name, args: parsed.data } as AgentAction };
}

/**
 * Parses the arguments JSON, repairing the damage models commonly do.
 *
 * Worth attempting rather than failing straight away: a truncated or fence-wrapped
 * response is a formatting slip, and re-asking costs a whole round trip.
 */
export function parseArguments(
  raw: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const attempt = (text: string): unknown | undefined => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: {} };
  }

  const direct = attempt(trimmed);
  if (direct !== undefined) {
    return { ok: true, value: direct };
  }

  // Models sometimes wrap arguments in a markdown fence despite the format.
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced?.[1]) {
    const value = attempt(fenced[1].trim());
    if (value !== undefined) {
      return { ok: true, value };
    }
  }

  // Or emit a trailing comma, or stop mid-object when the token budget runs out.
  const repaired = attempt(repairJson(trimmed));
  if (repaired !== undefined) {
    return { ok: true, value: repaired };
  }

  return {
    ok: false,
    error:
      'The tool arguments were not valid JSON. Send them again as a JSON object.',
  };
}

/** Light repairs: strip trailing commas, close unbalanced braces and quotes. */
function repairJson(text: string): string {
  let out = text.replace(/,\s*([}\]])/g, '$1');

  const quotes = (out.match(/(?<!\\)"/g) ?? []).length;
  if (quotes % 2 === 1) {
    out += '"';
  }

  const opens = (out.match(/[{[]/g) ?? []).length;
  const closes = (out.match(/[}\]]/g) ?? []).length;
  for (let i = closes; i < opens; i++) {
    // Close in the right order by looking at what is still open.
    out += out.lastIndexOf('[') > out.lastIndexOf('{') ? ']' : '}';
  }
  return out;
}
