import React, { useState } from 'react';
import { Clipboard, StyleSheet, Text, View } from 'react-native';
import { formatRunAsText, type RunRecord } from '../../data/runHistory';
import type { RunOutcome } from '../../agent/types';
import { colors, radius, spacing, typography } from '../theme';
import { Button } from './Button';

const OUTCOME_COLOR: Record<RunOutcome, string> = {
  finished: colors.success,
  failed: colors.danger,
  needsUser: colors.warning,
  cancelled: colors.textMuted,
};

const OUTCOME_LABEL: Record<RunOutcome, string> = {
  finished: 'Done',
  failed: 'Failed',
  needsUser: 'Needs you',
  cancelled: 'Stopped',
};

const SOURCE_LABEL: Record<string, string> = {
  volume: 'volume press',
  tile: 'quick tile',
  overlay: 'overlay',
  text: 'typed',
  app: 'in app',
};

interface RunCardProps {
  readonly run: RunRecord;
  /** Start expanded. The latest run on Home does; older ones in Logs do not. */
  readonly initiallyExpanded?: boolean;
}

/**
 * One run, collapsed to its outcome and expandable to the full trace.
 *
 * The expanded view is deliberately complete — plan, facts and every action with its
 * result — because when an agent does something surprising, the only useful question is
 * "what did it actually see and do", and that has to be answerable after the fact.
 */
export function RunCard({
  run,
  initiallyExpanded = false,
}: RunCardProps): React.JSX.Element {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [copied, setCopied] = useState(false);

  const tint = OUTCOME_COLOR[run.outcome];
  const duration = Math.max(
    1,
    Math.round((run.endedAt - run.startedAt) / 1000),
  );

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={[styles.badge, { borderColor: tint }]}>
          <Text style={[styles.badgeText, { color: tint }]}>
            {OUTCOME_LABEL[run.outcome]}
          </Text>
        </View>
        <Text style={styles.meta}>
          {new Date(run.startedAt).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })}
          {' · '}
          {SOURCE_LABEL[run.source] ?? run.source}
          {' · '}
          {run.steps} steps · {duration}s
        </Text>
      </View>

      <Text style={styles.task}>“{run.task || '(no command)'}”</Text>
      <Text style={[styles.message, { color: tint }]}>{run.message}</Text>

      {run.plan.length > 0 ? (
        <View style={styles.plan}>
          {run.plan.map(entry => (
            <Text key={entry.subGoal.id} style={styles.planRow}>
              {planMark(entry.state)} {entry.subGoal.goal}
              {entry.subGoal.sensitive ? '  ·  sensitive' : ''}
            </Text>
          ))}
        </View>
      ) : null}

      {expanded ? (
        <>
          {Object.keys(run.facts).length > 0 ? (
            <View style={styles.block}>
              <Text style={styles.blockTitle}>What it learned</Text>
              {Object.entries(run.facts).map(([key, value]) => (
                <Text key={key} style={styles.fact}>
                  {key}: {value}
                </Text>
              ))}
            </View>
          ) : null}

          {run.voice?.length ? (
            <View style={styles.block}>
              <Text style={styles.blockTitle}>What it heard</Text>
              {run.voice.map((entry, index) => (
                <Text key={index} style={styles.fact}>
                  {entry.heard ? `“${entry.heard}”` : '(nothing)'} →{' '}
                  {entry.meaning}
                </Text>
              ))}
            </View>
          ) : null}

          {run.timings ? (
            <View style={styles.block}>
              <Text style={styles.blockTitle}>Where the time went</Text>
              {Object.entries(run.timings).map(([stage, value]) => (
                <Text key={stage} style={styles.fact}>
                  {stage}: {value}
                  {stage === 'modelCalls' ? '' : ' ms'}
                </Text>
              ))}
            </View>
          ) : null}

          <View style={styles.block}>
            <Text style={styles.blockTitle}>Steps ({run.history.length})</Text>
            {run.history.length === 0 ? (
              <Text style={styles.step}>No actions were taken.</Text>
            ) : (
              run.history.map(entry => (
                <Text
                  key={`${entry.step}-${entry.at}`}
                  style={[
                    styles.step,
                    entry.success ? null : styles.stepFailed,
                  ]}
                >
                  {entry.step}. {entry.action} → {entry.result}
                </Text>
              ))
            )}
          </View>
        </>
      ) : null}

      <View style={styles.actions}>
        <Button
          label={expanded ? 'Hide details' : 'Show details'}
          variant="ghost"
          onPress={() => setExpanded(current => !current)}
          style={styles.actionButton}
        />
        {expanded ? (
          <Button
            label={copied ? 'Copied' : 'Copy as text'}
            variant="ghost"
            onPress={() => {
              Clipboard.setString(formatRunAsText(run));
              setCopied(true);
            }}
            style={styles.actionButton}
          />
        ) : null}
      </View>
    </View>
  );
}

function planMark(state: string): string {
  switch (state) {
    case 'done':
      return '✓';
    case 'active':
      return '▸';
    case 'failed':
      return '✕';
    case 'skipped':
      return '–';
    default:
      return '○';
  }
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  header: { gap: spacing.xs },
  badge: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: 2,
  },
  badgeText: { ...typography.small, fontWeight: '700' },
  meta: { ...typography.small, color: colors.textFaint },
  task: { ...typography.body, color: colors.text },
  message: { ...typography.small },
  plan: { gap: 2, paddingTop: spacing.xs },
  planRow: { ...typography.small, color: colors.textMuted },
  block: { gap: 2, paddingTop: spacing.sm },
  blockTitle: {
    ...typography.small,
    color: colors.textFaint,
    fontWeight: '700',
  },
  fact: { ...typography.small, color: colors.textMuted },
  step: { ...typography.mono, color: colors.textMuted },
  stepFailed: { color: colors.warning },
  actions: { flexDirection: 'row', gap: spacing.sm },
  actionButton: { paddingHorizontal: 0, paddingVertical: spacing.xs },
});
