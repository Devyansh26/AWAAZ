package com.awaaz.app.service

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.awaaz.app.bridge.AwaazEventBus
import com.awaaz.app.call.CallController
import com.awaaz.app.overlay.OverlayController
import com.awaaz.app.util.AwaazLog
import com.awaaz.app.voice.TtsController

/**
 * Starts a run from a trigger, whether or not any JavaScript is running.
 *
 * After a reboot or a process kill the accessibility service comes back without a JS
 * runtime, so an event alone would be dropped. In that case the services are started
 * natively and React Native boots a runtime to host the task.
 */
object RunLauncher {

  /** Stops the run. Speech and the call's microphone are handled here, not via JS: at once. */
  fun stop(context: Context, source: String) {
    TtsController.get(context).stop()
    CallController.restore(context)
    AwaazEventBus.emit(AwaazEventBus.EVENT_STOP_REQUESTED, mapOf("source" to source))
  }

  fun trigger(context: Context, source: String) {
    val at = System.currentTimeMillis().toDouble()
    if (AwaazEventBus.isJsAlive()) {
      AwaazEventBus.emit(AwaazEventBus.EVENT_TRIGGER, mapOf("source" to source, "at" to at))
      return
    }
    AwaazLog.i("No JS runtime; starting the run natively ($source)")
    val app = context.applicationContext
    Handler(Looper.getMainLooper()).post {
      // Overlay first: it is what permits the service start on Android 12+.
      OverlayController.get(app).show()
      AwaazForegroundService.start(app, "Awaaz is listening")
      AwaazAgentHeadlessService.start(app, mapOf("kind" to "run", "source" to source, "triggeredAt" to at))
    }
  }
}
