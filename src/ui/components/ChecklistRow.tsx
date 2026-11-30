import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, typography } from '../theme';
import { Button } from './Button';

export type RowState = 'done' | 'pending' | 'optional' | 'blocked';

interface ChecklistRowProps {
  readonly title: string;
  readonly description: string;
  readonly state: RowState;
  /** Shown only while the row is not `done`. */
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

const STATE_MARK: Record<RowState, string> = {
  done: '✓',
  pending: '•',
  optional: '○',
  blocked: '!',
};

const STATE_COLOR: Record<RowState, string> = {
  done: colors.success,
  pending: colors.warning,
  optional: colors.textFaint,
  blocked: colors.danger,
};

/**
 * One requirement in onboarding, with its live state and a deep link to the system
 * screen that satisfies it.
 */
export function ChecklistRow({
  title,
  description,
  state,
  actionLabel,
  onAction,
}: ChecklistRowProps): React.JSX.Element {
  return (
    <View style={styles.row}>
      <View style={[styles.mark, { borderColor: STATE_COLOR[state] }]}>
        <Text style={[styles.markText, { color: STATE_COLOR[state] }]}>
          {STATE_MARK[state]}
        </Text>
      </View>
      <View style={styles.body}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.description}>{description}</Text>
        {state !== 'done' && actionLabel && onAction ? (
          <Button
            label={actionLabel}
            onPress={onAction}
            variant="secondary"
            style={styles.action}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  mark: {
    width: 24,
    height: 24,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  markText: {
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 16,
  },
  body: {
    flex: 1,
    gap: spacing.xs,
  },
  title: {
    ...typography.subtitle,
    color: colors.text,
  },
  description: {
    ...typography.small,
    color: colors.textMuted,
    lineHeight: 17,
  },
  action: {
    alignSelf: 'flex-start',
    marginTop: spacing.xs,
    paddingVertical: spacing.sm,
  },
});
