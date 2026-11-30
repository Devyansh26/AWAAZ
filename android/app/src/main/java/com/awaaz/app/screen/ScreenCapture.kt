package com.awaaz.app.screen

import android.accessibilityservice.AccessibilityService
import android.graphics.Bitmap
import android.os.Build
import android.util.Base64
import android.view.Display
import com.awaaz.app.service.AwaazAccessibilityService
import com.awaaz.app.util.AwaazLog
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

/** The vision fallback's picture of the screen. Held in memory only, never written out. */
object ScreenCapture {

  private const val MAX_WIDTH = 768
  private const val QUALITY = 70

  private val executor = Executors.newSingleThreadExecutor()

  /** Base64 JPEG, or null below API 30, on secure windows, or when Android refuses. */
  suspend fun capture(): String? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
    val service = AwaazAccessibilityService.instance.value ?: return null
    return withTimeoutOrNull(4_000L) {
      suspendCancellableCoroutine { continuation ->
        service.takeScreenshot(
            Display.DEFAULT_DISPLAY,
            executor,
            object : AccessibilityService.TakeScreenshotCallback {
              override fun onSuccess(result: AccessibilityService.ScreenshotResult) {
                val encoded =
                    runCatching { encode(result) }
                        .onFailure { AwaazLog.w("Could not encode the screenshot", it) }
                        .getOrNull()
                if (continuation.isActive) continuation.resume(encoded)
              }

              override fun onFailure(errorCode: Int) {
                AwaazLog.w("Screenshot refused ($errorCode)")
                if (continuation.isActive) continuation.resume(null)
              }
            })
      }
    }
  }

  @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
  private fun encode(result: AccessibilityService.ScreenshotResult): String? {
    val buffer = result.hardwareBuffer
    val software =
        try {
          Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)
              ?.copy(Bitmap.Config.ARGB_8888, false) ?: return null
        } finally {
          buffer.close()
        }
    val scaled =
        if (software.width <= MAX_WIDTH) software
        else
            Bitmap.createScaledBitmap(
                software, MAX_WIDTH, software.height * MAX_WIDTH / software.width, true)
    val out = ByteArrayOutputStream()
    scaled.compress(Bitmap.CompressFormat.JPEG, QUALITY, out)
    return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
  }
}
