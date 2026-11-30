import { logger } from '../util/logger';
import { englishAppName, isLatin, transliterate } from './language';
import type { LlmClient, LlmMessage, LlmToolDefinition } from './LlmClient';
import { LlmError } from './LlmClient';
import { parseArguments } from './ToolDefinitions';
import { SCENARIO_KINDS } from './messages';
import { buildPlannerMessages, buildReplanMessages } from './PromptBuilder';
import type { Scratchpad } from './Scratchpad';
import type { Plan, SubGoal, SubGoalProgress } from './types';
import { planSchema } from './types';

/** Accepted on the plan and on each sub-goal. */
const TASK_FIELDS = {
  searchQueryEnglish: {
    type: 'string',
    description: 'What to type into a search box. English, Latin letters only.',
  },
  contactName: {
    type: 'string',
    description: 'The person, exactly as the user said the name.',
  },
  messageBody: {
    type: 'string',
    description:
      'Words dictated to a person, copied exactly: same language, same script.',
  },
} as const;

/**
 * Turns a sentence into an ordered plan, and revises it when a step fails.
 *
 * One LLM call, up front. The point is not that the plan is correct — it rarely survives
 * contact with a real app — but that the run has a visible shape the user can follow on
 * the overlay, and that sensitive steps are identified *before* anything is touched.
 */
export class Planner {
  constructor(private readonly llm: LlmClient) {}

  /** Function definition for the planner's single tool. */
  private static readonly PLAN_TOOL: LlmToolDefinition = {
    name: 'submit_plan',
    description: 'Submit the ordered plan for the request.',
    parameters: {
      type: 'object',
      properties: {
        detectedLanguage: {
          type: 'string',
          description:
            'Code of the language spoken: hi, hinglish, en, pa, pa-latn, ta, te, bn, mr, gu...',
        },
        replyLanguage: {
          type: 'string',
          description: 'Code of the language to answer in.',
        },
        intentEnglish: {
          type: 'string',
          description: 'What the user wants, in one English sentence.',
        },
        ...TASK_FIELDS,
        appNameEnglish: { type: 'string', description: 'e.g. "YouTube".' },
        subGoals: {
          type: 'array',
          minItems: 1,
          maxItems: 8,
          items: {
            type: 'object',
            properties: {
              id: { type: 'integer', description: 'Sequential from 1.' },
              goal: { type: 'string' },
              targetApp: { type: 'string' },
              dependsOn: { type: 'array', items: { type: 'integer' } },
              kind: { type: 'string', enum: [...SCENARIO_KINDS] },
              expect: {
                type: 'array',
                items: { type: 'string' },
                maxItems: 6,
                description:
                  'Alternative texts, any one of which being visible on screen proves success. As the phone would show them.',
              },
              ...TASK_FIELDS,
              contactNameLatin: {
                type: 'string',
                description: 'contactName in Latin letters.',
              },
              messageTranslated: {
                type: 'boolean',
                description:
                  'True only if the user asked for the message to be translated.',
              },
              wantOn: {
                type: 'boolean',
                description: 'For kind toggle: the wanted state.',
              },
              sensitive: {
                type: 'boolean',
                description:
                  'True if completing this sends, books, pays, posts, orders, deletes, installs or grants something.',
              },
            },
            required: ['id', 'goal'],
            additionalProperties: false,
          },
        },
      },
      required: [
        'detectedLanguage',
        'replyLanguage',
        'intentEnglish',
        'subGoals',
      ],
      additionalProperties: false,
    },
  };

  /** Builds the initial plan for [task]. */
  async plan(task: string, signal?: AbortSignal, hint?: string): Promise<Plan> {
    return this.request(buildPlannerMessages(task, hint), task, signal);
  }

  /**
   * Revises the plan after [failureReason].
   *
   * Completed sub-goals are described to the model so it does not plan them again.
   */
  async replan(
    task: string,
    progress: readonly SubGoalProgress[],
    failureReason: string,
    scratchpad: Scratchpad,
    signal?: AbortSignal,
  ): Promise<Plan> {
    return this.request(
      buildReplanMessages(task, progress, failureReason, scratchpad),
      task,
      signal,
    );
  }

  /**
   * Asks for a plan, and once more if it is unusable or in the wrong language.
   *
   * The second time, what is still in the wrong script is transliterated: worse than a
   * translation, but it can be searched for, and it never types Devanagari into a search box.
   */
  private async request(
    messages: readonly LlmMessage[],
    task: string,
    signal?: AbortSignal,
  ): Promise<Plan> {
    const ask = async (extra: readonly LlmMessage[]): Promise<Plan> => {
      const response = await this.llm.complete({
        messages: [...messages, ...extra],
        tools: [Planner.PLAN_TOOL],
        ...(signal ? { signal } : {}),
      });
      return this.parse(response.toolCall.rawArguments);
    };
    let problems: string[] = [];
    try {
      const plan = await ask([]);
      problems = languageProblems(plan, task);
      if (problems.length === 0) {
        return plan;
      }
    } catch (error) {
      if (!(error instanceof LlmError) || error.kind !== 'malformedResponse') {
        throw error;
      }
    }
    logger.info(
      `Plan needs another try (${problems.length} language problems)`,
    );
    const second = await ask(
      problems.length > 0
        ? [
            {
              role: 'user',
              content: `Your plan had these problems: ${problems.join(
                ' ',
              )} Submit it again, corrected.`,
            },
          ]
        : [],
    );
    return repairLanguage(second);
  }

  private parse(raw: string): Plan {
    const parsed = parseArguments(raw);
    if (!parsed.ok) {
      throw new LlmError(
        'malformedResponse',
        `The planner returned unusable JSON.`,
      );
    }

    const plan = planSchema.safeParse(parsed.value);
    if (!plan.success) {
      const issues = plan.error.issues
        .map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ');
      throw new LlmError(
        'malformedResponse',
        `The plan was not usable — ${issues}.`,
      );
    }

    const normalised = normalisePlan(plan.data);
    // Kinds only: goals and messages are the user's business.
    logger.info(
      `Plan: ${normalised.subGoals
        .map(goal => `${goal.kind}${goal.sensitive ? ' (sensitive)' : ''}`)
        .join(', ')}`,
    );
    return normalised;
  }
}

/**
 * Cleans up a plan the model got slightly wrong.
 *
 * Models renumber inconsistently and occasionally reference a dependency that does not
 * exist. Rather than reject an otherwise good plan, ids are renumbered from 1 in order and
 * dependencies are remapped, with dangling ones dropped.
 */
export function normalisePlan(plan: Plan): Plan {
  const idMap = new Map<number, number>();
  plan.subGoals.forEach((goal, index) => idMap.set(goal.id, index + 1));

  const subGoals = withTaskFields(plan).map((goal, index) => ({
    ...goal,
    targetApp: englishAppName(goal.targetApp),
    id: index + 1,
    // Not left to the model: these always end in something irreversible.
    sensitive:
      goal.sensitive ||
      goal.kind === 'message' ||
      goal.kind === 'call' ||
      goal.kind === 'ride',
    dependsOn: (goal.dependsOn ?? [])
      .map(dependency => idMap.get(dependency))
      .filter((id): id is number => id !== undefined && id < index + 1),
  }));

  return { ...plan, subGoals };
}

/** Gives fields stated once for the whole task to the sub-goals they belong to. */
function withTaskFields(plan: Plan): SubGoal[] {
  const person = (goal: SubGoal): boolean =>
    goal.kind === 'message' || goal.kind === 'call';
  const only = plan.subGoals.length === 1;
  return plan.subGoals.map(goal => {
    const query =
      goal.searchQueryEnglish ??
      (goal.kind === 'play_media' ||
      goal.kind === 'web_answer' ||
      goal.kind === 'ride' ||
      (only && !person(goal))
        ? plan.searchQueryEnglish
        : undefined);
    const contact =
      goal.contactName ?? (person(goal) ? plan.contactName : undefined);
    const body =
      goal.messageBody ??
      (goal.kind === 'message' ? plan.messageBody : undefined);
    const latin =
      goal.contactNameLatin ?? (contact ? transliterate(contact) : undefined);
    return {
      ...goal,
      targetApp: goal.targetApp || (only ? plan.appNameEnglish ?? '' : ''),
      ...(query ? { searchQueryEnglish: query } : {}),
      ...(contact ? { contactName: contact } : {}),
      ...(latin ? { contactNameLatin: latin } : {}),
      ...(body ? { messageBody: body } : {}),
    };
  });
}

const wordsOf = (text: string): string[] =>
  text
    .normalize('NFC')
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** What is in the wrong language, in terms the model can act on. */
function languageProblems(plan: Plan, task: string): string[] {
  const problems: string[] = [];
  if (!isLatin(plan.intentEnglish)) {
    problems.push('intentEnglish is not English.');
  }
  const said = new Set(wordsOf(task));
  for (const goal of plan.subGoals) {
    if (!isLatin(goal.goal)) {
      problems.push(`The goal of sub-goal ${goal.id} is not English.`);
    }
    if (goal.searchQueryEnglish && !isLatin(goal.searchQueryEnglish)) {
      problems.push(
        `searchQueryEnglish of sub-goal ${goal.id} is not English in Latin letters.`,
      );
    }
    // A message is someone's own words. Changing them is not the planner's to do.
    if (
      goal.messageBody &&
      !goal.messageTranslated &&
      wordsOf(goal.messageBody).some(word => !said.has(word))
    ) {
      problems.push(
        `messageBody of sub-goal ${goal.id} changes the user's words. Copy them exactly, or leave it out if the message has to be composed.`,
      );
    }
  }
  return problems;
}

function repairLanguage(plan: Plan): Plan {
  const latin = (text: string): string =>
    isLatin(text) ? text : transliterate(text);
  return {
    ...plan,
    intentEnglish: latin(plan.intentEnglish),
    subGoals: plan.subGoals.map(goal => {
      const { searchQueryEnglish, ...rest } = goal;
      const query = searchQueryEnglish ? latin(searchQueryEnglish) : undefined;
      return {
        ...rest,
        goal: latin(goal.goal),
        // Urdu cannot be transliterated here; better no query than an untypeable one.
        ...(query && isLatin(query) ? { searchQueryEnglish: query } : {}),
      };
    }),
  };
}
