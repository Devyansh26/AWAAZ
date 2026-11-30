import { useEffect } from 'react';
import { startTriggerListener } from '../agent/triggerListener';

/**
 * Listens for the volume double-press, the Quick Settings tile and the overlay button.
 *
 * Mounted once at the root. It runs in the UI's JS runtime, which is the one alive
 * whenever Awaaz's process is — so a trigger from inside another app still lands here and
 * hands the actual run to the Headless JS task.
 */
export function useTriggerListener(): void {
  useEffect(() => startTriggerListener(), []);
}
