import React from 'react';
import { StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { colors, radius, spacing, typography } from '../theme';

interface CardProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly children?: React.ReactNode;
  readonly style?: ViewStyle;
}

/** Grouping container used by every screen; optionally titled. */
export function Card({
  title,
  subtitle,
  children,
  style,
}: CardProps): React.JSX.Element {
  return (
    <View style={[styles.card, style]}>
      {title ? (
        <Text accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
      ) : null}
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.md,
  },
  title: {
    ...typography.subtitle,
    color: colors.text,
  },
  subtitle: {
    ...typography.small,
    color: colors.textMuted,
  },
});
