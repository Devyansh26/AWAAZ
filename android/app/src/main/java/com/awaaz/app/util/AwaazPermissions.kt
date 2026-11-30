package com.awaaz.app.util

import android.Manifest
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat

/**
 * Everything Awaaz needs to know about its own permission state, plus deep links into the
 * system screens where the user grants them.
 *
 * Onboarding reads [snapshot] to drive its checklist and calls [intentFor] for each row's
 * "Open settings" button.
 */
object AwaazPermissions {

  /** Keys accepted by [intentFor]; mirrored by `SettingsKind` in `src/native/AwaazNative.ts`. */
  const val KIND_ACCESSIBILITY = "accessibility"
  const val KIND_OVERLAY = "overlay"
  const val KIND_NOTIFICATIONS = "notifications"
  const val KIND_BATTERY = "battery"
  const val KIND_APP_INFO = "appInfo"

  /** Current permission state, as a plain map ready to cross the bridge. */
  fun snapshot(context: Context, accessibilityConnected: Boolean): Map<String, Any> =
      mapOf(
          "accessibilityConnected" to accessibilityConnected,
          "accessibilityEnabledInSettings" to isAccessibilityEnabledInSettings(context),
          "microphone" to hasMicrophonePermission(context),
          "notifications" to hasNotificationPermission(context),
          "overlay" to hasOverlayPermission(context),
          "batteryExempt" to isIgnoringBatteryOptimizations(context),
          "deviceLocked" to
              (context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true),
          "sdkInt" to Build.VERSION.SDK_INT,
          "manufacturer" to Build.MANUFACTURER,
      )

  fun hasMicrophonePermission(context: Context): Boolean =
      context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
          PackageManager.PERMISSION_GRANTED

  fun hasNotificationPermission(context: Context): Boolean =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
      } else {
        NotificationManagerCompat.from(context).areNotificationsEnabled()
      }

  fun hasOverlayPermission(context: Context): Boolean = Settings.canDrawOverlays(context)

  fun isIgnoringBatteryOptimizations(context: Context): Boolean =
      context
          .getSystemService(PowerManager::class.java)
          ?.isIgnoringBatteryOptimizations(context.packageName) == true

  /**
   * Whether Awaaz's accessibility service is ticked on in system settings.
   *
   * This can be true while the service is not yet bound (right after enabling, or after the
   * system kills it), which is why onboarding reports the live connection separately.
   */
  fun isAccessibilityEnabledInSettings(context: Context): Boolean {
    val enabled =
        Settings.Secure.getString(
            context.contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
        ) ?: return false
    val target = "${context.packageName}/"
    return enabled.split(':').any { it.startsWith(target) }
  }

  /** Intent for the system screen that grants [kind], or null when [kind] is unknown. */
  fun intentFor(context: Context, kind: String): Intent? {
    val appUri = Uri.fromParts("package", context.packageName, null)
    return when (kind) {
      KIND_ACCESSIBILITY -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
      KIND_OVERLAY -> Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, appUri)
      KIND_NOTIFICATIONS ->
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
              .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      // Asking for the exemption directly is allowed because Awaaz is a user-triggered
      // foreground agent; the user can still decline and run with OEM dozing.
      KIND_BATTERY -> Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, appUri)
      KIND_APP_INFO -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, appUri)
      else -> null
    }?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
  }
}
