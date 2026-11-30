import React from 'react';
import {
  ActivityIndicator,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useStatusStore } from './data/statusStore';
import { RootNavigator } from './ui/navigation';
import { colors, spacing, typography } from './ui/theme';
import { useStatusSync } from './ui/useStatusSync';
import { useTriggerListener } from './ui/useTriggerListener';

/**
 * Awaaz's React root.
 *
 * Its only real job is to resolve the first permission read before mounting the navigator,
 * so a configured user is not shown the setup checklist for a frame. The agent itself does
 * not live here: it runs in the Headless JS task (see `src/agent/agentTask.ts`) so it keeps
 * working while other apps own the screen.
 */
export default function App(): React.JSX.Element {
  useStatusSync();
  useTriggerListener();
  const status = useStatusStore(state => state.status);
  const error = useStatusStore(state => state.error);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" />
      {status ? (
        <RootNavigator
          initialRoute={status.accessibilityConnected ? 'Home' : 'Onboarding'}
        />
      ) : (
        <Splash error={error} />
      )}
    </SafeAreaProvider>
  );
}

function Splash({
  error,
}: {
  readonly error: string | null;
}): React.JSX.Element {
  return (
    <View style={styles.splash}>
      <Text style={styles.wordmark}>Awaaz</Text>
      {error ? (
        <Text style={styles.error}>{error}</Text>
      ) : (
        <ActivityIndicator color={colors.accent} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  splash: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.lg,
    padding: spacing.xl,
  },
  wordmark: {
    ...typography.display,
    color: colors.text,
  },
  error: {
    ...typography.body,
    color: colors.danger,
    textAlign: 'center',
  },
});
