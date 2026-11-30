import React, { useCallback, useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  AzureLlmClient,
  type ConnectionReport,
} from '../../agent/AzureLlmClient';
import { messagesFor } from '../../agent/messages';
import { applyTriggerSettings } from '../../agent/triggerListener';
import {
  AZURE_API_KEY_SECRET,
  requiresApiKey,
  VEXYL_API_KEY_SECRET,
  type RunMode,
  type SttEngineKind,
} from '../../data/AgentConfig';
import { useSettingsStore } from '../../data/settingsStore';
import { vexylProtocol } from '../../stt/vexyl/protocol';
import type { VoiceLanguages } from '../../native/types';
import { AwaazNative } from '../../native/AwaazNative';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { colors, radius, spacing, touchTarget, typography } from '../theme';

/**
 * Everything the user can change.
 *
 * The API key is the one field that never touches this store: it goes straight into the
 * Android Keystore through `setSecret`, and comes back only as "saved" or "not set" — the
 * screen never displays it again, because a key visible on screen is a key over someone's
 * shoulder.
 */
export function SettingsScreen(): React.JSX.Element {
  const settings = useSettingsStore(state => state.settings);
  const update = useSettingsStore(state => state.update);

  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [report, setReport] = useState<ConnectionReport | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    void AwaazNative.hasSecret(AZURE_API_KEY_SECRET).then(setHasKey);
  }, []);

  const saveKey = useCallback(async () => {
    const key = apiKeyDraft.trim();
    if (!key) {
      return;
    }
    await AwaazNative.setSecret(AZURE_API_KEY_SECRET, key);
    setApiKeyDraft('');
    setHasKey(true);
    setReport(null);
    setProblem(null);
    AccessibilityInfo.announceForAccessibility('Key saved');
  }, [apiKeyDraft]);

  const clearKey = useCallback(async () => {
    await AwaazNative.deleteSecret(AZURE_API_KEY_SECRET);
    setHasKey(false);
    setReport(null);
  }, []);

  /**
   * Reports reachability, tool calling and vision separately — a deployment that answers
   * chat but refuses tools looks healthy right up until the first real run.
   */
  const testConnection = useCallback(async () => {
    setTesting(true);
    setReport(null);
    setProblem(null);
    try {
      const key = await AwaazNative.getSecret(AZURE_API_KEY_SECRET);
      const client = new AzureLlmClient(settings, key);
      if (!key && requiresApiKey(settings)) {
        setProblem(messagesFor('hinglish').noKey);
        return;
      }
      const result = await client.testConnection();
      setReport(result);
      AccessibilityInfo.announceForAccessibility(
        reportLines(result)
          .map(line => line.text)
          .join('. '),
      );
    } catch {
      setProblem(messagesFor('hinglish').errors.other);
    } finally {
      setTesting(false);
    }
  }, [settings]);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Card
        title="Model"
        subtitle="Azure OpenAI, through its OpenAI-compatible v1 API."
      >
        <Field
          label="Endpoint"
          value={settings.azureBaseUrl}
          onChange={azureBaseUrl => update({ azureBaseUrl })}
          placeholder="https://<resource>.services.ai.azure.com/openai/v1"
        />
        <Field
          label="Deployment name"
          value={settings.deploymentName}
          onChange={deploymentName => update({ deploymentName })}
          placeholder="gpt-6-luna"
        />
        <Field
          label="Proxy URL (optional)"
          value={settings.proxyBaseUrl}
          onChange={proxyBaseUrl => update({ proxyBaseUrl })}
          placeholder="Leave empty to call Azure directly"
        />
        <Text style={styles.note}>
          A proxy holds the key on a server instead of on this phone. When set,
          no key is sent from the device.
        </Text>
      </Card>

      <Card
        title="API key"
        subtitle={
          hasKey
            ? 'A key is saved in this phone’s Keystore. It is never shown again or written to logs.'
            : 'Paste the key from your Azure resource. It goes straight into the Android Keystore.'
        }
      >
        <TextInput
          accessibilityLabel="Azure API key"
          value={apiKeyDraft}
          onChangeText={setApiKeyDraft}
          placeholder={
            hasKey ? 'Enter a new key to replace it' : 'Azure API key'
          }
          placeholderTextColor={colors.textFaint}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.input}
        />
        <View style={styles.row}>
          <Button
            label={hasKey ? 'Replace key' : 'Save key'}
            disabled={apiKeyDraft.trim().length === 0}
            onPress={() => {
              void saveKey();
            }}
            style={styles.flex}
          />
          {hasKey ? (
            <Button
              label="Remove"
              variant="secondary"
              onPress={() => {
                void clearKey();
              }}
              style={styles.flex}
            />
          ) : null}
        </View>
        <Button
          label="Test connection"
          variant="secondary"
          busy={testing}
          onPress={() => {
            void testConnection();
          }}
        />
        {report
          ? reportLines(report).map(line => (
              <Text key={line.text} style={line.ok ? styles.ok : styles.error}>
                {line.text}
              </Text>
            ))
          : null}
        {problem ? (
          <Text accessibilityLiveRegion="assertive" style={styles.error}>
            {problem}
          </Text>
        ) : null}
      </Card>

      <Card title="Voice">
        <Choice
          label="Speech recognition"
          value={settings.sttEngine}
          options={[
            { value: 'android', label: 'Android' },
            { value: 'vexyl', label: 'Vexyl (streaming)' },
          ]}
          onChange={sttEngine =>
            update({ sttEngine: sttEngine as SttEngineKind })
          }
        />
        {settings.sttEngine === 'vexyl' ? (
          <>
            <Field
              label="Vexyl server"
              value={settings.vexylUrl}
              onChange={vexylUrl => update({ vexylUrl })}
              placeholder="ws://127.0.0.1:8091"
            />
            {vexylProtocol.url(settings.vexylUrl) === null ? (
              <Text accessibilityLiveRegion="polite" style={styles.warn}>
                Use wss:// for a server on the internet. ws:// is only for this
                phone or your own network.
              </Text>
            ) : null}
            <SecretField label="Vexyl API key" secret={VEXYL_API_KEY_SECRET} />
            <Text style={styles.note}>
              Your voice is sent to this server while Awaaz listens. The key is
              only needed if the server asks for one. If it cannot be reached,
              Android is used.
            </Text>
          </>
        ) : null}
        <Text style={styles.note}>
          Speak in any language. Awaaz works out which, every time, and answers
          in it.
        </Text>
        <Toggle
          label="Speak replies"
          value={settings.ttsEnabled}
          onChange={ttsEnabled => update({ ttsEnabled })}
        />
        <Toggle
          label="Listen for “ruko” while working"
          value={settings.voiceStop}
          onChange={voiceStop => update({ voiceStop })}
        />
        <Text style={styles.note}>
          Keeps the microphone open during a voice run so you can stop it by
          speaking. It may briefly lower music or video.
        </Text>
      </Card>

      <VoiceLanguagesCard />

      <Card title="Trigger">
        <Toggle
          label="Double Volume-Down to start"
          value={settings.volumeTriggerEnabled}
          onChange={volumeTriggerEnabled => {
            update({ volumeTriggerEnabled });
            void applyTriggerSettings();
          }}
        />
        <NumberField
          label="Double-press window (ms)"
          value={settings.doublePressWindowMs}
          onChange={doublePressWindowMs => {
            update({ doublePressWindowMs });
            void applyTriggerSettings();
          }}
        />
        <Text style={styles.note}>
          A single press always changes the volume as usual. Triple-press stops
          a run.
        </Text>
      </Card>

      <Card title="Agent">
        <Choice
          label="Mode"
          value={settings.runMode}
          options={[
            { value: 'normal', label: 'Normal' },
            { value: 'dryRun', label: 'Dry run' },
            { value: 'confirmEveryStep', label: 'Confirm each step' },
          ]}
          onChange={runMode => update({ runMode: runMode as RunMode })}
        />
        <NumberField
          label="Max steps per sub-goal"
          value={settings.maxStepsPerGoal}
          onChange={maxStepsPerGoal => update({ maxStepsPerGoal })}
        />
        <NumberField
          label="Max steps per task"
          value={settings.maxStepsTotal}
          onChange={maxStepsTotal => update({ maxStepsTotal })}
        />
        <NumberField
          label="Nodes per screen"
          value={settings.maxNodesPerSnapshot}
          onChange={maxNodesPerSnapshot => update({ maxNodesPerSnapshot })}
        />
        <Toggle
          label="Screenshot fallback (vision)"
          value={settings.visionFallback}
          onChange={visionFallback => update({ visionFallback })}
        />
        <Text style={styles.note}>
          Dry run plans and narrates without touching any app. The screenshot
          fallback helps with games and canvas-rendered apps, and costs extra
          tokens.
        </Text>
      </Card>

      <Card
        title="Blocked apps"
        subtitle="Awaaz refuses to operate these, whatever a plan says. One package per line."
      >
        <TextInput
          accessibilityLabel="Blocked apps, one package per line"
          value={settings.blockedPackages.join('\n')}
          onChangeText={text =>
            update({
              blockedPackages: text
                .split('\n')
                .map(line => line.trim())
                .filter(Boolean),
            })
          }
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          style={[styles.input, styles.multiline]}
        />
      </Card>
    </ScrollView>
  );
}

function reportLines(
  report: ConnectionReport,
): { ok: boolean; text: string }[] {
  return (
    [
      ['Reachability', report.reachability],
      ['Tool calling', report.tools],
      ['Vision', report.vision],
    ] as const
  ).map(([name, result]) => ({
    ok: result.ok,
    text: `${name}: ${result.ok ? 'OK' : 'Failed'}. ${result.detail}`,
  }));
}

/** What this phone's speech services say they can do. Nothing here is a choice. */
function VoiceLanguagesCard(): React.JSX.Element {
  const [languages, setLanguages] = useState<VoiceLanguages | null>(null);
  const [busy, setBusy] = useState(false);
  const line = (found: readonly string[] | null): string =>
    found === null
      ? 'not reported'
      : found.filter(tag => /-IN$/.test(tag)).join(', ') || 'none for India';

  return (
    <Card title="Languages on this phone">
      <Button
        label="Check languages"
        variant="secondary"
        busy={busy}
        onPress={() => {
          setBusy(true);
          AwaazNative.voiceLanguages()
            .then(found => {
              setLanguages(found);
              AccessibilityInfo.announceForAccessibility('Checked');
            })
            .catch(() => undefined)
            .finally(() => setBusy(false));
        }}
      />
      {languages ? (
        <>
          <Text style={styles.note}>
            Heard offline: {line(languages.heardOffline)}
          </Text>
          <Text style={styles.note}>
            Heard online: {line(languages.heardOnline)}
          </Text>
          <Text style={styles.note}>Spoken: {line(languages.spoken)}</Text>
        </>
      ) : null}
    </Card>
  );
}

/** A key that goes straight into the Keystore and is never shown again. */
function SecretField({
  label,
  secret,
}: {
  readonly label: string;
  readonly secret: string;
}): React.JSX.Element {
  const [draft, setDraft] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    AwaazNative.hasSecret(secret)
      .then(setSaved)
      .catch(() => undefined);
  }, [secret]);

  const save = async (): Promise<void> => {
    await AwaazNative.setSecret(secret, draft.trim());
    setDraft('');
    setSaved(true);
    AccessibilityInfo.announceForAccessibility('Key saved');
  };

  return (
    <View style={styles.field}>
      <TextInput
        accessibilityLabel={label}
        value={draft}
        onChangeText={setDraft}
        placeholder={saved ? 'A key is saved. Enter a new one' : label}
        placeholderTextColor={colors.textFaint}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
      />
      <Button
        label={saved ? `Replace ${label}` : `Save ${label}`}
        variant="secondary"
        disabled={draft.trim().length === 0}
        onPress={() => {
          save().catch(() =>
            AccessibilityInfo.announceForAccessibility('Key not saved'),
          );
        }}
      />
      {saved ? (
        <Button
          label={`Remove ${label}`}
          variant="secondary"
          onPress={() => {
            AwaazNative.deleteSecret(secret)
              .then(() => setSaved(false))
              .catch(() => undefined);
          }}
        />
      ) : null}
    </View>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
}): React.JSX.Element {
  return (
    <View style={styles.field}>
      <Text importantForAccessibility="no" style={styles.label}>
        {label}
      </Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.textFaint}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
      />
    </View>
  );
}

function NumberField({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly onChange: (value: number) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState(String(value));
  return (
    <View style={styles.row}>
      <Text importantForAccessibility="no" style={styles.label}>
        {label}
      </Text>
      <TextInput
        accessibilityLabel={label}
        value={draft}
        onChangeText={setDraft}
        onBlur={() => {
          const parsed = Number(draft);
          if (Number.isFinite(parsed) && parsed > 0) {
            onChange(Math.round(parsed));
          } else {
            setDraft(String(value));
          }
        }}
        keyboardType="number-pad"
        style={[styles.input, styles.numberInput]}
      />
    </View>
  );
}

function Toggle({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
}): React.JSX.Element {
  return (
    <View style={styles.row}>
      <Text importantForAccessibility="no" style={styles.label}>
        {label}
      </Text>
      <Switch
        accessibilityLabel={label}
        style={styles.switch}
        value={value}
        onValueChange={onChange}
        trackColor={{ true: colors.accent, false: colors.outline }}
        thumbColor={colors.text}
      />
    </View>
  );
}

function Choice({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly { value: string; label: string }[];
  readonly onChange: (value: string) => void;
}): React.JSX.Element {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.chips}>
        {options.map(option => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityLabel={`${label}: ${option.label}`}
              accessibilityState={{ checked: selected }}
              onPress={() => onChange(option.value)}
              style={[styles.chip, selected ? styles.chipSelected : null]}
            >
              <Text style={selected ? styles.chipTextOn : styles.chipText}>
                {selected ? '✓ ' : ''}
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxl },
  field: { gap: spacing.xs },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  flex: { flex: 1 },
  label: { ...typography.small, color: colors.textMuted, flexShrink: 1 },
  input: {
    minHeight: touchTarget,
    borderWidth: 1,
    borderColor: colors.outline,
    ...typography.body,
    color: colors.text,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  numberInput: { minWidth: 90, textAlign: 'center' },
  multiline: { minHeight: 140, textAlignVertical: 'top' },
  note: { ...typography.small, color: colors.textFaint },
  switch: { minHeight: 48, minWidth: 56 },
  chipText: { ...typography.small, color: colors.textMuted },
  chipTextOn: { ...typography.small, color: colors.text },
  warn: { ...typography.small, color: colors.warning },
  ok: { ...typography.small, color: colors.success },
  error: { ...typography.small, color: colors.danger },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    minHeight: touchTarget,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.outline,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    overflow: 'hidden',
  },
  chipSelected: {
    borderColor: colors.accentText,
    backgroundColor: colors.accentSoft,
  },
});
