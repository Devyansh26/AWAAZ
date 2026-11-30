package com.awaaz.app.actions

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import com.awaaz.app.actions.ActionResult.ErrorType
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Device state that no app screen exposes to accessibility.
 *
 * Only reversible things belong here: it runs without staging. `verified` in the result
 * means Android reported the new state, not merely that the call returned.
 */
object SystemControls {

  suspend fun perform(context: Context, control: String): ActionResult =
      when (control) {
        "torch_on" -> torch(context, true)
        "torch_off" -> torch(context, false)
        "volume_up" -> volume(context, AudioManager.ADJUST_RAISE)
        "volume_down" -> volume(context, AudioManager.ADJUST_LOWER)
        "quick_settings" ->
            ActionExecutor.globalAction(
                AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS, "Opened Quick Settings")
        "notifications" ->
            ActionExecutor.globalAction(
                AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS, "Opened notifications")
        "wifi_settings" -> wifiSettings(context)
        else -> ActionResult.fail(ErrorType.INTERNAL, "Unknown control: $control")
      }

  private suspend fun torch(context: Context, on: Boolean): ActionResult {
    val manager = context.getSystemService(CameraManager::class.java)
    val camera =
        manager?.cameraIdList?.firstOrNull {
          manager.getCameraCharacteristics(it)
              .get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
        }
    if (manager == null || camera == null) {
      return ActionResult.fail(ErrorType.NOT_ACTIONABLE, "This phone has no torch.")
    }
    manager.setTorchMode(camera, on)
    val verified = withTimeoutOrNull(2_000L) { awaitTorch(manager, camera, on) } == true
    return if (verified) {
      ActionResult.ok("The torch is ${if (on) "on" else "off"}.", mapOf("verified" to true))
    } else {
      ActionResult.fail(ErrorType.TIMEOUT, "The torch did not change.")
    }
  }

  /** Suspends until [camera]'s torch reports the wanted state. */
  private suspend fun awaitTorch(manager: CameraManager, camera: String, on: Boolean): Boolean =
      suspendCancellableCoroutine { continuation ->
        val callback =
            object : CameraManager.TorchCallback() {
              override fun onTorchModeChanged(cameraId: String, enabled: Boolean) {
                if (cameraId == camera && enabled == on && continuation.isActive) {
                  manager.unregisterTorchCallback(this)
                  continuation.resume(true)
                }
              }
            }
        continuation.invokeOnCancellation { manager.unregisterTorchCallback(callback) }
        manager.registerTorchCallback(callback, Handler(Looper.getMainLooper()))
      }

  private fun volume(context: Context, direction: Int): ActionResult {
    val audio =
        context.getSystemService(AudioManager::class.java)
            ?: return ActionResult.fail(ErrorType.INTERNAL, "No audio service.")
    val stream = AudioManager.STREAM_MUSIC
    val before = audio.getStreamVolume(stream)
    audio.adjustStreamVolume(stream, direction, AudioManager.FLAG_SHOW_UI)
    val after = audio.getStreamVolume(stream)
    val max = audio.getStreamMaxVolume(stream)
    val raising = direction == AudioManager.ADJUST_RAISE
    return when {
      (raising && after > before) || (!raising && after < before) ->
          ActionResult.ok("Volume is now $after of $max.", mapOf("verified" to true))
      (raising && after >= max) || (!raising && after <= 0) ->
          ActionResult.ok(
              "Volume is already at its ${if (raising) "highest" else "lowest"}.",
              mapOf("verified" to true))
      else -> ActionResult.fail(ErrorType.INTERNAL, "The volume did not change.")
    }
  }

  private suspend fun wifiSettings(context: Context): ActionResult {
    context.startActivity(
        Intent(Settings.ACTION_WIFI_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    ActionExecutor.waitForUiChange(1_200L)
    return ActionResult.ok("Opened Wi-Fi settings.")
  }
}
