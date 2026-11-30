import { useFocusEffect } from '@react-navigation/native';
import React, { useCallback } from 'react';
import {
  AccessibilityInfo,
  Linking,
  PermissionsAndroid,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { deviceLanguage } from '../../agent/language';
import { voiceFor } from '../../agent/messages';
import { useStatusStore } from '../../data/statusStore';
import { AwaazNative } from '../../native/AwaazNative';
import type { SettingsKind } from '../../native/types';
import { logger } from '../../util/logger';
import { nextStep, spokenStep } from '../onboardingSteps';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { ChecklistRow, type RowState } from '../components/ChecklistRow';
import { colors, spacing, typography } from '../theme';

/**
 * The one-time setup Awaaz needs before it can operate the phone.
 *
 * Each row shows live state and deep-links to the exact system screen that grants it, so
 * the user never has to hunt through Settings. Nothing here is hidden behind a "later" —
 * the agent genuinely cannot work without the first three.
 */
export function OnboardingScreen(): React.JSX.Element {
  const status = useStatusStore(state => state.status);
  const error = useStatusStore(state => state.error);
  const refresh = useStatusStore(state => state.refresh);

  const openSettings = useCallback(async (kind: SettingsKind) => {
    try {
      await AwaazNative.openSettings(kind);
    } catch (settingsError) {
      logger.warn(`Could not open settings for ${kind}`, settingsError);
    }
  }, []);

  const requestRuntimePermission = useCallback(
    async (
      permission:
        | 'android.permission.RECORD_AUDIO'
        | 'android.permission.POST_NOTIFICATIONS',
    ) => {
      try {
        const result = await PermissionsAndroid.request(permission);
        if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
          // Only the app's own settings page can undo a permanent denial.
          await AwaazNative.openSettings('appInfo');
        }
      } catch (permissionError) {
        logger.warn(
          `Permission request failed for ${permission}`,
          permissionError,
        );
      } finally {
        await refresh();
      }
    },
    [refresh],
  );

  const step = nextStep(status);
  const language = deviceLanguage();
  const instruction = spokenStep(step, language);

  const speakStep = useCallback(() => {
    void AccessibilityInfo.isScreenReaderEnabled().then(screenReader => {
      // Two voices at once are unintelligible, so TalkBack speaks when it is on.
      if (screenReader) {
        AccessibilityInfo.announceForAccessibility(instruction);
      } else {
        AwaazNative.speak(instruction, voiceFor(instruction, language)).catch(
          () => undefined,
        );
      }
    });
  }, [instruction, language]);

  // Speaks on arrival and again whenever a grant moves the walkthrough on.
  useFocusEffect(
    useCallback(() => {
      const timer = setTimeout(speakStep, 800);
      return () => {
        clearTimeout(timer);
        AwaazNative.stopSpeaking().catch(() => undefined);
      };
    }, [speakStep]),
  );

  const doStep = (): void => {
    switch (step) {
      case 'microphone':
        void requestRuntimePermission('android.permission.RECORD_AUDIO');
        break;
      case 'notifications':
        void requestRuntimePermission('android.permission.POST_NOTIFICATIONS');
        break;
      case 'done':
        break;
      default:
        void openSettings(step);
    }
  };

  const rowState = (
    granted: boolean | undefined,
    optional = false,
  ): RowState => {
    if (granted) {
      return 'done';
    }
    return optional ? 'optional' : 'pending';
  };

  const accessibilityState: RowState = status?.accessibilityConnected
    ? 'done'
    : status?.accessibilityEnabledInSettings
    ? 'blocked'
    : 'pending';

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
          An advanced, voice-first AI companion that operates your smartphone
          apps and executes complex multi-step workflows through natural,
          hands-free conversation.
        </Text>
      </View>

      <Card>
        <Text style={styles.instruction}>{instruction}</Text>
        {step !== 'done' ? (
          <Button label={STEP_BUTTON[step]} onPress={doStep} />
        ) : null}
        <Button
          label="Repeat / फिर से सुनिए"
          variant="secondary"
          onPress={speakStep}
        />
      </Card>

      {error ? (
        <Card style={styles.errorCard}>
          <Text style={styles.errorText}>{error}</Text>
        </Card>
      ) : null}

      <Card
        title="Set up Awaaz"
        subtitle="Awaaz needs these once. You can revoke any of them at any time."
      >
        <ChecklistRow
          title="Accessibility service"
          description={
            accessibilityState === 'blocked'
              ? 'Enabled in Settings but not connected yet. Toggle it off and on again — on Android 13+ sideloaded apps you may first need ⋮ → Allow restricted settings on Awaaz’s app info page.'
              : 'Lets Awaaz read what is on screen and tap, type and scroll for you. This is how it carries out your spoken tasks.'
          }
          state={accessibilityState}
          actionLabel="Open Accessibility settings"
          onAction={() => {
            void openSettings('accessibility');
          }}
        />
        <ChecklistRow
          title="Microphone"
          description="So you can speak your command instead of typing it."
          state={rowState(status?.microphone)}
          actionLabel="Grant microphone"
          onAction={() => {
            void requestRuntimePermission('android.permission.RECORD_AUDIO');
          }}
        />
        <ChecklistRow
          title="Display over other apps"
          description="Shows the plan, live status and the Stop button on top of whatever app Awaaz is working in."
          state={rowState(status?.overlay)}
          actionLabel="Allow overlay"
          onAction={() => {
            void openSettings('overlay');
          }}
        />
        <ChecklistRow
          title="Notifications"
          description={
            (status?.sdkInt ?? 0) >= 33
              ? 'Required on Android 13+ for the ongoing run notification that carries the Stop action.'
              : 'For the ongoing run notification that carries the Stop action.'
          }
          state={rowState(status?.notifications)}
          actionLabel="Enable notifications"
          onAction={() => {
            void requestRuntimePermission(
              'android.permission.POST_NOTIFICATIONS',
            );
          }}
        />
        <ChecklistRow
          title="Ignore battery optimisation"
          description="Optional, but recommended: stops aggressive power managers from freezing a long task halfway through."
          state={rowState(status?.batteryExempt, true)}
          actionLabel="Open battery settings"
          onAction={() => {
            void openSettings('battery');
          }}
        />
      </Card>

      <Card
        title="Restricted settings on Android 13+"
        subtitle={
          'If the accessibility toggle is greyed out after installing Awaaz from a file or over adb, open its app info page, tap the ⋮ menu and choose "Allow restricted settings", then return to Accessibility.'
        }
      >
        <Text
          accessibilityRole="link"
          style={styles.link}
          onPress={() => {
            void openSettings('appInfo');
          }}
        >
          Open Awaaz app info
        </Text>
      </Card>

      {status ? (
        <Text style={styles.deviceNote}>
          {status.manufacturer} · Android API {status.sdkInt}
          {status.manufacturer
            .toLowerCase()
            .match(/xiaomi|redmi|poco|oppo|vivo|realme/)
            ? ' · this OEM also needs Autostart enabled for Awaaz'
            : ''}
        </Text>
      ) : null}

      <Text
        accessibilityRole="link"
        style={styles.link}
        onPress={() => {
          void Linking.openSettings();
        }}
      >
        Open system settings
      </Text>
    </ScrollView>
  );
}

const STEP_BUTTON = {
  accessibility: 'Open accessibility settings',
  microphone: 'Allow microphone',
  overlay: 'Allow display over other apps',
  notifications: 'Allow notifications',
  battery: 'Allow battery use',
} as const;

const styles = StyleSheet.create({
  instruction: {
    ...typography.title,
    color: colors.text,
  },
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    padding: spacing.lg,
    gap: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  header: {
    gap: spacing.sm,
    paddingTop: spacing.sm,
  },
  wordmark: {
    ...typography.display,
    color: colors.text,
  },
  tagline: {
    ...typography.body,
    color: colors.textMuted,
  },
  errorCard: {
    borderColor: colors.danger,
  },
  errorText: {
    ...typography.body,
    color: colors.danger,
  },
  deviceNote: {
    ...typography.small,
    color: colors.textFaint,
    textAlign: 'center',
  },
  link: {
    ...typography.subtitle,
    color: colors.accentText,
    minHeight: 48,
    textAlignVertical: 'center',
    textAlign: 'center',
    paddingVertical: spacing.sm,
  },
});
