/**
 * Name of the Headless JS task that hosts the agent loop.
 *
 * Must stay in sync with `AwaazAgentHeadlessService.TASK_NAME` in Kotlin — the service
 * passes this string to React Native, which looks it up in the registry.
 */
export const AwaazAgentTaskName = 'AwaazAgentTask';
