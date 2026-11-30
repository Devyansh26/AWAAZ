import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useStatusStore } from '../data/statusStore';
import { onAccessibilityConnection } from '../native/events';

/**
 * Keeps [useStatusStore] in step with reality.
 *
 * Mount this once, at the root. Permissions are granted outside the app, so the only
 * reliable moment to re-read them is when Awaaz returns to the foreground; the
 * accessibility service additionally reports its own binding, which can change while the
 * user is looking at the screen.
 */
export function useStatusSync(): void {
  const refresh = useStatusStore(state => state.refresh);
  const setAccessibilityConnected = useStatusStore(
    state => state.setAccessibilityConnected,
  );

  useEffect(() => {
    void refresh();

    const appState = AppState.addEventListener('change', next => {
      if (next === 'active') {
        void refresh();
      }
    });
    const unsubscribe = onAccessibilityConnection(({ connected }) => {
      setAccessibilityConnected(connected);
      // A full refresh catches anything else the user changed in the same visit.
      void refresh();
    });

    return () => {
      appState.remove();
      unsubscribe();
    };
  }, [refresh, setAccessibilityConnected]);
}
