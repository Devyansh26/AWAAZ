import { logger } from '../util/logger';
import type { LlmClient, LlmToolDefinition } from './LlmClient';
import { LlmError } from './LlmClient';
import { parseArguments } from './ToolDefinitions';
import { buildPlannerMessages, buildReplanMessages } from './PromptBuilder';
import type { Scratchpad } from './Scratchpad';
import type { Plan, SubGoalProgress } from './types';
import { planSchema } from './types';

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
        language: {
          type: 'string',
          description:
            'The language the user spoke, e.g. "hi", "hinglish", "en".',
        },
        summary: {
          type: 'string',
          description:
            "One line restating the whole task in the user's language.",
        },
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
      required: ['subGoals'],
      additionalProperties: false,
    },
  };

  /** Builds the initial plan for [task]. */
  async plan(task: string, signal?: AbortSignal): Promise<Plan> {
    return this.request(buildPlannerMessages(task), signal);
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
      signal,
    );
  }

  private async request(
    messages: ReturnType<typeof buildPlannerMessages>,
    signal?: AbortSignal,
  ): Promise<Plan> {
    const response = await this.llm.complete({
      messages,
      tools: [Planner.PLAN_TOOL],
      ...(signal ? { signal } : {}),
    });

    const parsed = parseArguments(response.toolCall.rawArguments);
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
    logger.info(
      `Plan: ${normalised.subGoals
        .map(
          goal =>
            `[${goal.id}] ${goal.goal}${goal.sensitive ? ' (sensitive)' : ''}`,
        )
        .join(' | ')}`,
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

  const subGoals = plan.subGoals.map((goal, index) => ({
    ...goal,
    id: index + 1,
    dependsOn: (goal.dependsOn ?? [])
      .map(dependency => idMap.get(dependency))
      .filter((id): id is number => id !== undefined && id < index + 1),
  }));

  return { ...plan, subGoals };
}
