import React, { useCallback, useEffect, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { AzureLlmClient } from '../../agent/AzureLlmClient';
import { applyTriggerSettings } from '../../agent/triggerListener';
import {
  AZURE_API_KEY_SECRET,
  SUPPORTED_STT_LOCALES,
  type RunMode,
  type SttEngineKind,
} from '../../data/AgentConfig';
import { useSettingsStore } from '../../data/settingsStore';
import { AwaazNative, nativeErrorMessage } from '../../native/AwaazNative';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { colors, radius, spacing, typography } from '../theme';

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
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testOk, setTestOk] = useState(false);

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
    setTestResult(null);
  }, [apiKeyDraft]);

  const clearKey = useCallback(async () => {
    await AwaazNative.deleteSecret(AZURE_API_KEY_SECRET);
    setHasKey(false);
    setTestResult(null);
  }, []);

  /**
   * Checks reachability, auth and tool calling in one round trip — a deployment that
   * answers chat but refuses tools looks healthy right up until the first real run.
   */
  const testConnection = useCallback(async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const key = await AwaazNative.getSecret(AZURE_API_KEY_SECRET);
      const client = new AzureLlmClient(settings, key);
      const result = await client.testConnection();
      setTestOk(true);
      setTestResult(result.detail);
    } catch (error) {
      setTestOk(false);
      setTestResult(nativeErrorMessage(error));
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
        {testResult ? (
          <Text style={testOk ? styles.ok : styles.error}>{testResult}</Text>
        ) : null}
      </Card>

      <Card title="Voice">
        <Choice
          label="Speech recognition"
          value={settings.sttEngine}
          options={[
            { value: 'android', label: 'On device (free)' },
            { value: 'cloud', label: 'Azure (better Hinglish)' },
          ]}
          onChange={sttEngine =>
            update({ sttEngine: sttEngine as SttEngineKind })
          }
        />
        <Choice
          label="Language"
          value={settings.sttLocale}
          options={SUPPORTED_STT_LOCALES.map(locale => ({
            value: locale.code,
            label: locale.label,
          }))}
          onChange={sttLocale => update({ sttLocale })}
        />
        <Toggle
          label="Speak replies"
          value={settings.ttsEnabled}
          onChange={ttsEnabled => update({ ttsEnabled })}
        />
        <Toggle
          label="Prefer Bluetooth mic"
          value={settings.preferBluetoothMic}
          onChange={preferBluetoothMic => update({ preferBluetoothMic })}
        />
      </Card>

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
      <Text style={styles.label}>{label}</Text>
      <TextInput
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
      <Text style={styles.label}>{label}</Text>
      <TextInput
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
      <Text style={styles.label}>{label}</Text>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ true: colors.accent, false: colors.border }}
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
            <Text
              key={option.value}
              accessibilityRole="button"
              onPress={() => onChange(option.value)}
              style={[styles.chip, selected ? styles.chipSelected : null]}
            >
              {option.label}
            </Text>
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
    ...typography.body,
    color: colors.text,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  numberInput: { minWidth: 90, textAlign: 'center' },
  multiline: { minHeight: 140, textAlignVertical: 'top' },
  note: { ...typography.small, color: colors.textFaint, lineHeight: 17 },
  ok: { ...typography.small, color: colors.success, lineHeight: 17 },
  error: { ...typography.small, color: colors.danger, lineHeight: 17 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    ...typography.small,
    color: colors.textMuted,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    overflow: 'hidden',
  },
  chipSelected: {
    color: colors.text,
    borderColor: colors.accent,
    backgroundColor: colors.accentSoft,
  },
});
