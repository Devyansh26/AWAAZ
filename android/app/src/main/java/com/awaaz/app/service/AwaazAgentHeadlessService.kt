package com.awaaz.app.service

import android.content.Context
import android.content.Intent
import android.os.Bundle
import com.awaaz.app.util.AwaazLog
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Hosts the JavaScript agent loop outside the UI.
 *
 * Awaaz's brain (`AgentLoop`) is TypeScript, but a run happens while *other* apps own the
 * screen, so it cannot live in a React component. This service runs it as a Headless JS
 * task — `AwaazAgentTask`, registered in `index.js` — with no timeout, so the loop lives
 * until it finishes, fails, or the user stops it.
 *
 * It is started only while [AwaazForegroundService] is already up: an app with a running
 * foreground service may start further services, and that service's notification is the
 * single user-visible indicator for the whole run. Doing it the other way round would hit
 * Android 8+ background-start restrictions.
 *
 * When the RN activity is alive the task runs in the same JS runtime as the UI (so the
 * screens and the loop share state); otherwise React Native spins up a headless runtime.
 */
class AwaazAgentHeadlessService : HeadlessJsTaskService() {

  companion object {
    /** Must match `AppRegistry.registerHeadlessTask` in `index.js`. */
    const val TASK_NAME = "AwaazAgentTask"

    private const val EXTRA_PAYLOAD = "payload"

    /**
     * Starts the agent task with [payload] handed to JS as the task's argument.
     *
     * @return false when Android refused the start — the caller should fall back to
     *   running the loop in the foreground app and tell the user.
     */
    fun start(context: Context, payload: Map<String, Any?>): Boolean {
      val intent =
          Intent(context, AwaazAgentHeadlessService::class.java).apply {
            // A plain Bundle: the native map needs a runtime that may not be up yet.
            putExtra(
                EXTRA_PAYLOAD,
                Bundle().apply {
                  payload.forEach { (key, value) ->
                    when (value) {
                      is String -> putString(key, value)
                      is Number -> putDouble(key, value.toDouble())
                      is Boolean -> putBoolean(key, value)
                    }
                  }
                })
          }
      return try {
        context.startService(intent)
        true
      } catch (t: Throwable) {
        AwaazLog.e("Could not start agent headless task", t)
        false
      }
    }

    /** Stops the service; the JS task is told to abort through the event bus first. */
    fun stop(context: Context) {
      try {
        context.stopService(Intent(context, AwaazAgentHeadlessService::class.java))
      } catch (t: Throwable) {
        AwaazLog.d("Agent task stop ignored: ${t.message}")
      }
    }
  }

  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val bundle = intent?.getBundleExtra(EXTRA_PAYLOAD)
    val data = if (bundle != null) Arguments.fromBundle(bundle) else Arguments.createMap()
    AwaazLog.i("Starting headless task $TASK_NAME")
    return HeadlessJsTaskConfig(
        taskKey = TASK_NAME,
        data = data,
        // No timeout: an agent run legitimately lasts minutes.
        timeout = 0,
        // Also run when the RN activity happens to be in the foreground, so a run started
        // from the Home screen behaves exactly like one started from another app.
        isAllowedInForeground = true,
    )
  }
}
