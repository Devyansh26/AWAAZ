import { AwaazNative } from '../native/AwaazNative';
import type { AgentTaskPayload } from '../native/types';
import { logger } from '../util/logger';
import { runBackgroundSpike } from './backgroundSpike';
import { isPipelineActive, runPipeline } from './runPipeline';

/**
 * Entry point of the Headless JS task `AwaazAgentTask`, registered in `index.js` and
 * started by `AwaazAgentHeadlessService`.
 *
 * Everything the agent does while other apps own the screen runs inside this promise:
 * React Native keeps the task — and therefore the JS runtime — alive until it settles.
 * Returning early would hand the process back to Android mid-run, so the promise resolves
 * only when the work is genuinely finished, failed, or stopped.
 */
export async function awaazAgentTask(payload: AgentTaskPayload): Promise<void> {
  try {
    switch (payload?.kind) {
      case 'spike': {
        // The task's own stop handling lives in the pipeline; the spike predates it and
        // listens for itself.
        const stop = new AbortController();
        await runBackgroundSpike(
          AwaazNative,
          { durationMs: payload.durationMs, intervalMs: payload.intervalMs },
          stop.signal,
        );
        await AwaazNative.stopPipelineService().catch(() => undefined);
        break;
      }
      case 'run':
        if (isPipelineActive()) {
          logger.info('A run is already in progress; trigger ignored');
          break;
        }
        await runPipeline({
          source: payload.source ?? 'volume',
          ...(payload.triggeredAt ? { triggeredAt: payload.triggeredAt } : {}),
          ...(payload.task ? { task: payload.task } : {}),
        });
        break;
      default:
        logger.warn(`Unknown agent task payload: ${JSON.stringify(payload)}`);
        await AwaazNative.stopPipelineService().catch(() => undefined);
    }
  } catch (error) {
    // A throw here would be swallowed by React Native and leave the service running.
    logger.error('Agent task failed', error);
    await AwaazNative.overlayHide().catch(() => undefined);
    await AwaazNative.stopPipelineService().catch(() => undefined);
  }
}
