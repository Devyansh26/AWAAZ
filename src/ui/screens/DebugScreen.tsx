import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Clipboard,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { AwaazNative, nativeErrorMessage } from '../../native/AwaazNative';
import type { ScreenSnapshot, UiNode } from '../../native/types';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { colors, radius, spacing, touchTarget, typography } from '../theme';

/**
 * The window into what Awaaz actually sees.
 *
 * When the agent misbehaves, the first question is always "what was on screen?" — this
 * screen answers it directly, with the same JSON that goes into the LLM prompt. Debug
 * builds only: it is a direct view of other apps' contents and has no business shipping.
 *
 * The manual action runner joins it in Milestone 3.
 */
export function DebugScreen(): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<ScreenSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rawJson, setRawJson] = useState(false);
  const [delaySeconds, setDelaySeconds] = useState('3');
  const [captureAt, setCaptureAt] = useState<number | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);

  const capture = useCallback(async () => {
    setBusy(true);
    try {
      const result = await AwaazNative.getSnapshot();
      setSnapshot(result);
      setError(null);
    } catch (captureError) {
      setSnapshot(null);
      setError(nativeErrorMessage(captureError));
    } finally {
      setBusy(false);
      setCountdown(null);
    }
  }, []);

  /**
   * Reading Awaaz's own screen is rarely interesting. This counts down so you can switch
   * to the app you actually want to inspect before the snapshot is taken.
   */
  const captureAfterDelay = useCallback(() => {
    const seconds = Math.max(1, Math.min(30, Number(delaySeconds) || 3));
    setCaptureAt(Date.now() + seconds * 1000);
  }, [delaySeconds]);

  useEffect(() => {
    if (captureAt === null) {
      return;
    }
    const tick = (): void => {
      const remaining = Math.ceil((captureAt - Date.now()) / 1000);
      if (remaining <= 0) {
        setCaptureAt(null);
        void capture();
      } else {
        setCountdown(remaining);
      }
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [captureAt, capture]);

  const json = useMemo(
    () => (snapshot ? JSON.stringify(snapshot, null, 2) : ''),
    [snapshot],
  );

  const copy = useCallback(() => {
    if (json) {
      Clipboard.setString(json);
    }
  }, [json]);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Card
        title="Snapshot"
        subtitle="Exactly what the agent sees: the compacted accessibility tree that goes into every prompt."
      >
        <View style={styles.row}>
          <Button
            label="Read now"
            busy={busy}
            onPress={() => {
              void capture();
            }}
            style={styles.flex}
          />
          <Button
            label={countdown === null ? `In ${delaySeconds}s` : `${countdown}…`}
            variant="secondary"
            disabled={countdown !== null}
            onPress={captureAfterDelay}
            style={styles.flex}
          />
        </View>
        <View style={styles.row}>
          <Text style={styles.label}>Delay (seconds)</Text>
          <TextInput
            accessibilityLabel="Delay in seconds"
            value={delaySeconds}
            onChangeText={setDelaySeconds}
            keyboardType="number-pad"
            style={styles.input}
            placeholderTextColor={colors.textFaint}
          />
        </View>
        <Text style={styles.note}>
          Use the delay, then switch to the app you want to inspect — reading
          Awaaz's own screen tells you very little.
        </Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </Card>

      {snapshot ? (
        <>
          <Card title="Summary">
            <Field label="Snapshot id" value={String(snapshot.snapshotId)} />
            <Field label="Package" value={snapshot.packageName || '—'} />
            <Field label="Screen" value={snapshot.activityHint || '—'} />
            <Field
              label="Nodes"
              value={`${snapshot.nodes.length} listed · ${snapshot.relevantNodeCount} relevant · ${snapshot.totalNodeCount} walked`}
            />
            <Field
              label="Flags"
              value={
                [
                  snapshot.truncated ? 'truncated' : null,
                  snapshot.scrollableHint ? 'more below' : null,
                  snapshot.limited ? 'limited' : null,
                ]
                  .filter(Boolean)
                  .join(', ') || 'none'
              }
            />
            {snapshot.limited ? (
              <Text style={styles.warn}>
                This window exposes almost nothing readable — a secure screen, a
                game, or a canvas-rendered app. The agent would need the
                screenshot fallback here.
              </Text>
            ) : null}
            <View style={styles.row}>
              <Text importantForAccessibility="no" style={styles.label}>
                Raw JSON
              </Text>
              <Switch
                accessibilityLabel="Raw JSON"
                style={styles.toggle}
                value={rawJson}
                onValueChange={setRawJson}
                trackColor={{ true: colors.accent, false: colors.outline }}
                thumbColor={colors.text}
              />
            </View>
            <Button label="Copy JSON" variant="secondary" onPress={copy} />
          </Card>

          <Card title={rawJson ? 'JSON' : `Nodes (${snapshot.nodes.length})`}>
            {rawJson ? (
              <ScrollView horizontal style={styles.jsonScroll}>
                <Text selectable style={styles.json}>
                  {json}
                </Text>
              </ScrollView>
            ) : (
              snapshot.nodes.map(node => <NodeRow key={node.id} node={node} />)
            )}
            {snapshot.nodes.length === 0 ? (
              <Text style={styles.note}>No nodes in this window.</Text>
            ) : null}
          </Card>
        </>
      ) : null}
    </ScrollView>
  );
}

function Field({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}): React.JSX.Element {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

/** One node, rendered the way it reads in the prompt rather than as raw JSON. */
function NodeRow({ node }: { readonly node: UiNode }): React.JSX.Element {
  const flags = [
    node.clickable ? 'click' : null,
    node.longClickable ? 'long' : null,
    node.editable ? 'edit' : null,
    node.scrollable ? 'scroll' : null,
    node.checkable ? (node.checked ? 'checked' : 'checkbox') : null,
    node.focused ? 'focused' : null,
    node.password ? 'password' : null,
  ].filter(Boolean);

  return (
    <View style={styles.node}>
      <View style={styles.nodeHeader}>
        <Text style={styles.nodeId}>#{node.id}</Text>
        <Text style={styles.nodeClass}>{node.className ?? '—'}</Text>
        {node.parentId !== undefined ? (
          <Text style={styles.nodeParent}>↑{node.parentId}</Text>
        ) : null}
      </View>
      {node.text ? <Text style={styles.nodeText}>{node.text}</Text> : null}
      {node.desc ? (
        <Text style={styles.nodeDesc}>desc: {node.desc}</Text>
      ) : null}
      {node.hint ? (
        <Text style={styles.nodeDesc}>hint: {node.hint}</Text>
      ) : null}
      {node.password ? (
        <Text style={styles.nodeRedacted}>
          content withheld (password field)
        </Text>
      ) : null}
      <Text style={styles.nodeMeta}>
        {node.viewId ? `#${node.viewId} · ` : ''}
        {flags.join(' · ') || 'read-only'} · [{node.bounds.join(', ')}]
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxl },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  flex: { flex: 1 },
  toggle: { minHeight: touchTarget, minWidth: touchTarget },
  label: { ...typography.small, color: colors.textFaint },
  value: {
    ...typography.small,
    color: colors.text,
    flexShrink: 1,
    textAlign: 'right',
  },
  input: {
    ...typography.body,
    minHeight: touchTarget,
    color: colors.text,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minWidth: 72,
    textAlign: 'center',
  },
  note: { ...typography.small, color: colors.textMuted },
  warn: { ...typography.small, color: colors.warning },
  error: { ...typography.small, color: colors.danger },
  jsonScroll: {
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.sm,
  },
  json: { ...typography.mono, color: colors.text, padding: spacing.md },
  node: {
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.sm,
    padding: spacing.md,
    marginBottom: spacing.sm,
    gap: 2,
  },
  nodeHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  nodeId: { ...typography.small, color: colors.secondary, fontWeight: '700' },
  nodeClass: { ...typography.small, color: colors.textMuted, flex: 1 },
  nodeParent: { ...typography.small, color: colors.textFaint },
  nodeText: { ...typography.body, color: colors.text },
  nodeDesc: { ...typography.small, color: colors.textMuted },
  nodeRedacted: {
    ...typography.small,
    color: colors.warning,
    fontStyle: 'italic',
  },
  nodeMeta: { ...typography.mono, color: colors.textFaint },
});
