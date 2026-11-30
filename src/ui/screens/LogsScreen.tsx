import React, { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { clearRuns, readRuns, type RunRecord } from '../../data/runHistory';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { RunCard } from '../components/RunCard';
import { colors, spacing, typography } from '../theme';

/**
 * Every run Awaaz has made on this device, newest first.
 *
 * Home shows the last few; this is the full record, kept on the device and never sent
 * anywhere. Forty runs are retained — enough to review a demo without growing unbounded.
 */
export function LogsScreen(): React.JSX.Element {
  const [runs, setRuns] = useState<RunRecord[]>(() => readRuns());
  const [confirmingClear, setConfirmingClear] = useState(false);

  const clear = useCallback(() => {
    clearRuns();
    setRuns([]);
    setConfirmingClear(false);
  }, []);

  if (runs.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>
          No runs recorded yet. Ask Awaaz to do something and the full trace
          will appear here.
        </Text>
      </View>
    );
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Card
        title={`${runs.length} run${runs.length === 1 ? '' : 's'}`}
        subtitle="Stored on this device only. Nothing here is uploaded."
      >
        {confirmingClear ? (
          <View style={styles.row}>
            <Button
              label="Delete all"
              variant="danger"
              onPress={clear}
              style={styles.flex}
            />
            <Button
              label="Keep"
              variant="secondary"
              onPress={() => setConfirmingClear(false)}
              style={styles.flex}
            />
          </View>
        ) : (
          <Button
            label="Clear history"
            variant="secondary"
            onPress={() => setConfirmingClear(true)}
          />
        )}
      </Card>

      {runs.map(run => (
        <RunCard key={run.id} run={run} />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  empty: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  emptyText: {
    ...typography.body,
    color: colors.textMuted,
    textAlign: 'center',
    lineHeight: 20,
  },
  row: { flexDirection: 'row', gap: spacing.sm },
  flex: { flex: 1 },
});
