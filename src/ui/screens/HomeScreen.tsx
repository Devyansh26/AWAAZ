import type { NavigationProp } from '@react-navigation/native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import React, { useCallback, useEffect, useState } from 'react';
import {
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { startRun } from '../../agent/triggerListener';
import { deviceLanguage } from '../../agent/language';
import { messagesFor } from '../../agent/messages';
import { AZURE_API_KEY_SECRET, requiresApiKey } from '../../data/AgentConfig';
import { readRuns, type RunRecord } from '../../data/runHistory';
import { isReadyToRun, useStatusStore } from '../../data/statusStore';
import { useSettingsStore } from '../../data/settingsStore';
import { AwaazNative } from '../../native/AwaazNative';
import { logger } from '../../util/logger';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { RunCard } from '../components/RunCard';
import { colors, glow, radius, spacing, typography } from '../theme';
import type { RootStackParamList } from '../navigation';

/** How often Home re-reads the run log while a run is in flight. */
const RUN_POLL_MS = 1500;

/**
 * Awaaz's home: start a task, and see everything it has done.
 *
 * The log is the point of this screen. A run happens inside other apps while the user is
 * looking at them, so the only chance to understand what the agent actually did is
 * afterwards — which is why every run is recorded with its plan, its facts and every
 * action, and why the newest one is expanded by default.
 */
export function HomeScreen(): React.JSX.Element {
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const status = useStatusStore(state => state.status);
  const settings = useSettingsStore(state => state.settings);
  const ready = isReadyToRun(status);

  const [command, setCommand] = useState('');
  const [runs, setRuns] = useState<RunRecord[]>(() => readRuns());
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Whether a model is reachable at all — an Awaaz server, or a key for Azure. */
  const [hasModel, setHasModel] = useState(true);

  const running = status?.pipelineRunning ?? false;

  const refreshStatus = useStatusStore(state => state.refresh);
  const m = messagesFor(deviceLanguage());

  // On every return, not once: this is usually fixed on another screen.
  useFocusEffect(
    useCallback(() => {
      if (!requiresApiKey(settings)) {
        setHasModel(true);
        return;
      }
      AwaazNative.hasSecret(AZURE_API_KEY_SECRET)
        .then(setHasModel)
        .catch(() => undefined);
    }, [settings]),
  );

  // The run writes its record from the Headless JS task, which may be a different JS
  // runtime, so the screen polls rather than subscribing.
  useEffect(() => {
    const refresh = (): void => {
      setRuns(readRuns());
      // Whether a run is in progress is native state; without this Stop never appears.
      void refreshStatus();
    };
    const timer = setInterval(refresh, RUN_POLL_MS);
    const appState = AppState.addEventListener('change', next => {
      if (next === 'active') {
        refresh();
      }
    });
    return () => {
      clearInterval(timer);
      appState.remove();
    };
  }, [refreshStatus]);

  const start = useCallback(
    async (task?: string) => {
      setStarting(true);
      setError(null);
      try {
        await startRun(task ? 'text' : 'app', task);
        setCommand('');
      } catch (startError) {
        logger.warn('Could not start a run', startError);
        setError(m.errors.other);
      } finally {
        setStarting(false);
      }
    },
    [m],
  );

  const stop = useCallback(async () => {
    await AwaazNative.stopAgentTask().catch(stopError =>
      logger.warn('Could not stop the run', stopError),
    );
  }, []);

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.wordmark}>
          Awaaz
        </Text>
        <Text style={styles.tagline}>
          Double-press Volume Down from anywhere, then just say what you want.
        </Text>
      </View>

      {!ready ? (
        <Card style={styles.warnCard}>
          <Text style={styles.warn}>
            Setup is incomplete — Awaaz cannot operate your phone yet.
          </Text>
          <Button
            label="Finish setup"
            onPress={() => navigation.navigate('Onboarding')}
          />
        </Card>
      ) : null}

      {!hasModel ? (
        <Card style={styles.warnCard}>
          <Text style={styles.warn}>{m.noKey}</Text>
          <Button
            label="Open Settings"
            onPress={() => navigation.navigate('Settings')}
          />
        </Card>
      ) : null}

      <Card>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={running ? 'Stop Awaaz' : 'Talk to Awaaz'}
          disabled={starting}
          onPress={() => {
            void (running ? stop() : start());
          }}
          style={({ pressed }) => [
            styles.talk,
            running ? styles.talkRunning : null,
            pressed ? styles.talkPressed : null,
          ]}
        >
          <Text importantForAccessibility="no" style={styles.talkIcon}>
            {running ? '■' : '●'}
          </Text>
          <Text
            style={[styles.talkLabel, running ? styles.talkLabelRunning : null]}
          >
            {running ? 'Stop' : starting ? 'Starting…' : 'Talk'}
          </Text>
        </Pressable>
        <Text style={styles.hint}>
          {running
            ? 'A run is in progress. The overlay shows the plan; Stop is always available.'
            : 'Speak in any language.'}
        </Text>
      </Card>

      <Card
        title="Or type it"
        subtitle="Same agent, no microphone — the quickest way to test a new task."
      >
        <TextInput
          accessibilityLabel="Type what you want Awaaz to do"
          value={command}
          onChangeText={setCommand}
          placeholder="e.g. Chrome mein Delhi ka weather search karo"
          placeholderTextColor={colors.textFaint}
          multiline
          style={styles.input}
        />
        <Button
          label="Run this"
          disabled={command.trim().length === 0 || running}
          busy={starting}
          onPress={() => {
            void start(command.trim());
          }}
        />
        {error ? (
          <Text accessibilityLiveRegion="assertive" style={styles.error}>
            {error}
          </Text>
        ) : null}
      </Card>

      <Card
        title={runs.length > 0 ? 'Recent runs' : 'No runs yet'}
        subtitle={
          runs.length > 0
            ? 'Everything Awaaz has tried, with the plan it made and every action it took.'
            : 'Once you ask Awaaz to do something, the full trace shows up here.'
        }
      >
        {runs.slice(0, 5).map((run, index) => (
          <RunCard key={run.id} run={run} initiallyExpanded={index === 0} />
        ))}
        {runs.length > 5 ? (
          <Button
            label={`See all ${runs.length} runs`}
            variant="secondary"
            onPress={() => navigation.navigate('Logs')}
          />
        ) : null}
      </Card>

      <View style={styles.footerRow}>
        <Button
          label="Settings"
          variant="secondary"
          onPress={() => navigation.navigate('Settings')}
          style={styles.flex}
        />
        <Button
          label="Setup"
          variant="secondary"
          onPress={() => navigation.navigate('Onboarding')}
          style={styles.flex}
        />
        {__DEV__ ? (
          <Button
            label="Debug"
            variant="secondary"
            onPress={() => navigation.navigate('Debug')}
            style={styles.flex}
          />
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxl },
  header: { gap: spacing.xs, paddingTop: spacing.sm },
  wordmark: { ...typography.display, color: colors.text },
  tagline: { ...typography.body, color: colors.textMuted },
  warnCard: { borderColor: colors.warning },
  warn: { ...typography.body, color: colors.warning },
  talk: {
    alignSelf: 'center',
    minWidth: 220,
    minHeight: 220,
    padding: spacing.lg,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    ...glow,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
  },
  talkRunning: { backgroundColor: colors.dangerSurface },
  talkPressed: { opacity: 0.8 },
  talkIcon: { fontSize: 56 },
  talkLabel: { ...typography.title, color: colors.onAccent },
  talkLabelRunning: { color: colors.onDanger },
  hint: {
    ...typography.small,
    color: colors.textMuted,
    textAlign: 'center',
  },
  input: {
    ...typography.body,
    color: colors.text,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    minHeight: 72,
    textAlignVertical: 'top',
  },
  error: { ...typography.small, color: colors.danger },
  footerRow: { gap: spacing.sm },
  flex: { flex: 1 },
});
