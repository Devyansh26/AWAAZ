import { create } from 'zustand';
import { AwaazNative, nativeErrorMessage } from '../native/AwaazNative';
import type { NativeStatus } from '../native/types';
import { logger } from '../util/logger';

interface StatusStore {
  readonly status: NativeStatus | null;
  readonly loading: boolean;
  readonly error: string | null;
  /** Re-reads permission and service state from Android. */
  readonly refresh: () => Promise<void>;
  /** Applies a connection event without a full round trip. */
  readonly setAccessibilityConnected: (connected: boolean) => void;
}

/**
 * Live permission and service state, shared by Onboarding, Home and (later) the agent.
 *
 * Android has no single "did anything change" signal for these, so the store is refreshed
 * whenever the app comes back to the foreground (the user has just been in Settings) and
 * whenever the accessibility service binds or unbinds.
 */
export const useStatusStore = create<StatusStore>(set => ({
  status: null,
  loading: false,
  error: null,

  refresh: async () => {
    set({ loading: true });
    try {
      const status = await AwaazNative.getStatus();
      set({ status, error: null, loading: false });
    } catch (error) {
      logger.warn('Could not read native status', error);
      set({ error: nativeErrorMessage(error), loading: false });
    }
  },

  setAccessibilityConnected: connected =>
    set(state =>
      state.status
        ? { status: { ...state.status, accessibilityConnected: connected } }
        : state,
    ),
}));

/** True when Awaaz has everything it needs to run a task. */
export function isReadyToRun(status: NativeStatus | null): boolean {
  return Boolean(
    status?.accessibilityConnected && status.microphone && status.overlay,
  );
}
