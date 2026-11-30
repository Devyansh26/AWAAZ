import { loadSettings } from '../data/settingsStore';
import { AwaazNative } from '../native/AwaazNative';
import { onTrigger } from '../native/events';
import { isPipelineActive } from './runPipeline';
import type { RunSource } from '../native/types';
import { logger } from '../util/logger';

/**
 * Turns a trigger into a run.
 *
 * The double Volume-Down press, the Quick Settings tile and the overlay button all arrive
 * here as the same event. The response is always the same: hand the work to the Headless
 * JS task, which is the only place a run can survive the user switching apps.
 *
 * Registered once from `index.js`, so it outlives the activity. When no JS runtime is alive
 * at all, `RunLauncher` on the native side starts the run instead.
 */
export function startTriggerListener(): () => void {
  let starting = false;

  const unsubscribe = onTrigger(async event => {
    // A second trigger while one is still starting would run two agents at once.
    if (starting || isPipelineActive()) {
      logger.debug('Trigger ignored: a run is already starting');
      return;
    }
    starting = true;
    try {
      logger.info(`Trigger from ${event.source}`);
      await startRun(event.source as RunSource, undefined, event.at);
    } catch (error) {
      logger.error('Could not start a run from the trigger', error);
    } finally {
      starting = false;
    }
  });

  // Push the stored trigger preferences into the service, which may have bound before
  // the UI ever ran.
  void applyTriggerSettings();

  return unsubscribe;
}

/**
 * Starts a run.
 *
 * The overlay goes up before the services start: an app with a visible overlay window may
 * start a foreground service from the background, which is the only legal path when the
 * trigger came from inside another app on Android 12+.
 */
export async function startRun(
  source: RunSource,
  task?: string,
  triggeredAt: number = Date.now(),
): Promise<void> {
  await AwaazNative.overlayShow().catch(error =>
    logger.warn('Overlay unavailable', error),
  );
  await AwaazNative.startPipelineService(
    task ? 'Awaaz is working' : 'Awaaz is listening',
  ).catch(error =>
    logger.warn('Could not start the foreground service', error),
  );
  await AwaazNative.startAgentTask({
    kind: 'run',
    source,
    triggeredAt,
    ...(task ? { task } : {}),
  });
}

/** Applies the user's trigger preferences to the accessibility service. */
export async function applyTriggerSettings(): Promise<void> {
  const settings = loadSettings();
  await AwaazNative.configureTrigger(
    settings.volumeTriggerEnabled,
    settings.doublePressWindowMs,
  ).catch(error => logger.debug('Trigger not configured yet', error));
}
