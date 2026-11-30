package com.awaaz.app.bridge

import android.accessibilityservice.AccessibilityService
import android.os.Handler
import android.os.Looper
import com.awaaz.app.actions.ActionExecutor
import com.awaaz.app.actions.ActionResult
import com.awaaz.app.actions.SystemControls
import com.awaaz.app.call.CallController
import com.awaaz.app.overlay.OverlayController
import com.awaaz.app.screen.ScreenCapture
import com.awaaz.app.screen.SnapshotBuilder
import com.awaaz.app.screen.UiTreeReader
import com.awaaz.app.security.SecureStore
import com.awaaz.app.service.AwaazAccessibilityService
import com.awaaz.app.service.AwaazAgentHeadlessService
import com.awaaz.app.service.AwaazForegroundService
import com.awaaz.app.service.RunLauncher
import com.awaaz.app.spec.NativeAwaazSpec
import com.awaaz.app.util.AwaazLog
import com.awaaz.app.util.AwaazPermissions
import com.awaaz.app.voice.AndroidSttController
import com.awaaz.app.voice.PcmStreamer
import com.awaaz.app.voice.TtsController
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.module.annotations.ReactModule
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * `AwaazNative` — the one and only bridge between the JS agent brain and Android.
 *
 * Every method is thin: it validates its arguments, delegates to the component that owns
 * the capability, and resolves a JSON-serialisable result. Errors are rejected with a
 * stable machine-readable code (see `NativeErrorCode` in `src/native/types.ts`) so the
 * agent can react to them instead of parsing messages.
 */
@ReactModule(name = AwaazNativeModule.NAME)
class AwaazNativeModule(reactContext: ReactApplicationContext) : NativeAwaazSpec(reactContext) {

  companion object {
    const val NAME = "AwaazNative"

    private const val ERR_NO_ACCESSIBILITY = "E_NO_ACCESSIBILITY"
    private const val ERR_UNKNOWN_SETTING = "E_UNKNOWN_SETTING"
    private const val ERR_SERVICE_START = "E_SERVICE_START"
    private const val ERR_SECURE_STORE = "E_SECURE_STORE"
    private const val ERR_NO_PERMISSION = "E_NO_PERMISSION"
    private const val ERR_INTERNAL = "E_INTERNAL"
  }

  /**
   * Where actions run.
   *
   * Actions wait on accessibility events and gesture callbacks, so they cannot occupy the
   * bridge thread. `Dispatchers.Default` keeps them off the main thread; the accessibility
   * APIs they call are safe from any thread.
   */
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

  private val mainHandler = Handler(Looper.getMainLooper())

  /** Native Views, so the panel keeps working while the RN activity is backgrounded. */
  private val overlay by lazy { OverlayController.get(reactContext.applicationContext) }

  private val stt by lazy { AndroidSttController(reactContext.applicationContext) }

  private val tts by lazy { TtsController.get(reactContext.applicationContext) }

  private val pcm by lazy { PcmStreamer(reactContext.applicationContext) }

  init {
    AwaazEventBus.attach(reactContext)
  }

  override fun getName(): String = NAME

  override fun invalidate() {
    AwaazEventBus.detach()
    scope.cancel()
    // The JS runtime is going away; nothing should be left listening, speaking or drawn
    // over other apps.
    onMain {
      stt.destroy()
      overlay.hide()
    }
    tts.stop()
    pcm.stop()
    CallController.restore(reactApplicationContext)
    super.invalidate()
  }

  /** Runs [block] on the main thread, where View and SpeechRecognizer work must happen. */
  private inline fun onMain(crossinline block: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      block()
    } else {
      mainHandler.post { block() }
    }
  }

  // --- Status and permissions ---------------------------------------------------

  override fun getStatus(promise: Promise) = guard(promise) {
    val status =
        AwaazPermissions.snapshot(
            reactApplicationContext,
            accessibilityConnected = AwaazAccessibilityService.isConnected,
        ) + mapOf("pipelineRunning" to AwaazForegroundService.isRunning)
    promise.resolve(Arguments.makeNativeMap(status))
  }

  override fun openSettings(kind: String, promise: Promise) = guard(promise) {
    val intent = AwaazPermissions.intentFor(reactApplicationContext, kind)
    if (intent == null) {
      promise.reject(ERR_UNKNOWN_SETTING, "Unknown settings target: $kind")
      return@guard
    }
    // Falls back to the app's own details page when an OEM has removed the screen.
    try {
      reactApplicationContext.startActivity(intent)
      promise.resolve(true)
    } catch (t: Throwable) {
      AwaazLog.w("Could not open settings for $kind", t)
      val fallback = AwaazPermissions.intentFor(reactApplicationContext, AwaazPermissions.KIND_APP_INFO)
      if (fallback != null) {
        reactApplicationContext.startActivity(fallback)
        promise.resolve(true)
      } else {
        promise.reject(ERR_UNKNOWN_SETTING, "No settings screen available for $kind", t)
      }
    }
  }

  // --- Screen -------------------------------------------------------------------

  override fun getSnapshot(options: ReadableMap?, promise: Promise) = guard(promise) {
    when (val outcome = UiTreeReader.capture(snapshotOptions(options))) {
      is UiTreeReader.Outcome.Success ->
          promise.resolve(Arguments.makeNativeMap(outcome.snapshot.toMap()))
      is UiTreeReader.Outcome.Failed ->
          when (outcome.reason) {
            UiTreeReader.Failure.NO_SERVICE ->
                promise.reject(
                    ERR_NO_ACCESSIBILITY,
                    "Awaaz's accessibility service is not connected. " +
                        "Enable it in Settings > Accessibility.")
          }
    }
  }

  /** Reads `SnapshotOptions` from JS, falling back to the builder's defaults. */
  private fun snapshotOptions(options: ReadableMap?): SnapshotBuilder.Options {
    if (options == null) return SnapshotBuilder.Options()
    val maxNodes =
        if (options.hasKey("maxNodes")) options.getInt("maxNodes")
        else SnapshotBuilder.DEFAULT_MAX_NODES
    val maxTextLength =
        if (options.hasKey("maxTextLength")) options.getInt("maxTextLength")
        else SnapshotBuilder.DEFAULT_MAX_TEXT_LENGTH
    return SnapshotBuilder.Options(
        maxNodes = maxNodes.coerceIn(1, 500),
        maxTextLength = maxTextLength.coerceIn(8, 500),
    )
  }

  // --- Actions ------------------------------------------------------------------
  //
  // Each runs on [scope] rather than the caller's thread: they wait on accessibility
  // events and gesture callbacks, and blocking the bridge thread would stall the whole
  // JS runtime.

  override fun openApp(nameOrPackage: String, promise: Promise) = action(promise) {
    ActionExecutor.openApp(reactApplicationContext, nameOrPackage)
  }

  override fun click(snapshotId: Double, nodeId: Double, promise: Promise) = action(promise) {
    ActionExecutor.click(snapshotId.toInt(), nodeId.toInt())
  }

  override fun longClick(snapshotId: Double, nodeId: Double, promise: Promise) = action(promise) {
    ActionExecutor.longClick(snapshotId.toInt(), nodeId.toInt())
  }

  override fun typeText(
      snapshotId: Double,
      nodeId: Double,
      text: String,
      submit: Boolean,
      promise: Promise,
  ) = action(promise) {
    ActionExecutor.typeText(
        reactApplicationContext, snapshotId.toInt(), nodeId.toInt(), text, submit)
  }

  override fun scroll(direction: String, promise: Promise) = action(promise) {
    val parsed =
        when (direction.lowercase()) {
          "backward", "back", "up" -> ActionExecutor.ScrollDirection.BACKWARD
          else -> ActionExecutor.ScrollDirection.FORWARD
        }
    ActionExecutor.scroll(parsed)
  }

  override fun swipe(
      x1: Double,
      y1: Double,
      x2: Double,
      y2: Double,
      durationMs: Double,
      promise: Promise,
  ) = action(promise) {
    ActionExecutor.swipe(
        x1.toFloat(),
        y1.toFloat(),
        x2.toFloat(),
        y2.toFloat(),
        durationMs.toLong().coerceIn(50L, 5_000L),
    )
  }

  override fun tapXY(x: Double, y: Double, promise: Promise) = action(promise) {
    ActionExecutor.tapXY(x.toFloat(), y.toFloat())
  }

  override fun back(promise: Promise) = action(promise) {
    ActionExecutor.globalAction(AccessibilityService.GLOBAL_ACTION_BACK, "Went back")
  }

  override fun home(promise: Promise) = action(promise) {
    ActionExecutor.globalAction(AccessibilityService.GLOBAL_ACTION_HOME, "Went to the home screen")
  }

  override fun recents(promise: Promise) = action(promise) {
    ActionExecutor.globalAction(AccessibilityService.GLOBAL_ACTION_RECENTS, "Opened recents")
  }

  override fun openNotifications(promise: Promise) = action(promise) {
    ActionExecutor.globalAction(
        AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS, "Opened notifications")
  }

  override fun systemControl(control: String, promise: Promise) = action(promise) {
    SystemControls.perform(reactApplicationContext, control)
  }

  override fun takeScreenshot(promise: Promise) {
    scope.launch {
      val image = runCatching { ScreenCapture.capture() }.getOrNull()
      promise.resolve(Arguments.makeNativeMap(mapOf("value" to image)))
    }
  }

  override fun wait(ms: Double, promise: Promise) = action(promise) {
    delay(ms.toLong().coerceIn(0L, 30_000L))
    ActionResult.ok("Waited ${ms.toLong()}ms.")
  }

  override fun awaitSettled(
      sinceMs: Double,
      changeMs: Double,
      quietMs: Double,
      maxMs: Double,
      promise: Promise,
  ) = action(promise) {
    ActionExecutor.awaitSettled(
        sinceMs.toLong(),
        changeMs.toLong().coerceIn(0L, 5_000L),
        quietMs.toLong().coerceIn(0L, 2_000L),
        maxMs.toLong().coerceIn(0L, 5_000L))
    ActionResult.ok("Settled.")
  }

  // --- Calls --------------------------------------------------------------------

  override fun isInCall(promise: Promise) = guard(promise) {
    promise.resolve(CallController.isInCall(reactApplicationContext))
  }

  override fun muteCallForCommand(promise: Promise) = guard(promise) {
    promise.resolve(CallController.muteForCommand(reactApplicationContext))
  }

  override fun restoreCallMic(promise: Promise) = guard(promise) {
    promise.resolve(CallController.restore(reactApplicationContext))
  }

  override fun callAction(name: String, promise: Promise) = action(promise) {
    CallController.perform(reactApplicationContext, name)
  }

  override fun overlayShowCallControls(
      title: String,
      end: String,
      mute: String,
      speaker: String,
      close: String,
      promise: Promise,
  ) = guard(promise) {
    onMain { overlay.showCallControls(title, end, mute, speaker, close) }
    promise.resolve(true)
  }

  override fun startAudioStream(session: Double, inCall: Boolean, promise: Promise) =
      guard(promise) {
        if (!AwaazPermissions.hasMicrophonePermission(reactApplicationContext)) {
          promise.reject(ERR_NO_PERMISSION, "Awaaz needs microphone permission to listen.")
          return@guard
        }
        pcm.start(session.toInt(), inCall)
        promise.resolve(true)
      }

  override fun stopAudioStream(session: Double, promise: Promise) = guard(promise) {
    pcm.stop(session.toInt())
    promise.resolve(true)
  }

  override fun waitForUiChange(timeoutMs: Double, promise: Promise) = action(promise) {
    val changed = ActionExecutor.waitForUiChange(timeoutMs.toLong().coerceIn(100L, 30_000L))
    if (changed) {
      ActionResult.ok("The screen changed.")
    } else {
      // Not an error: a screen that did not change is information the agent needs.
      ActionResult.ok("The screen did not change within ${timeoutMs.toLong()}ms.")
    }
  }

  // --- Overlay ------------------------------------------------------------------
  //
  // All View work must happen on the main thread, hence the posts. The overlay is shown
  // before the foreground service starts, which is what earns Awaaz the Android 12+
  // exemption for starting that service from the background.

  override fun overlayShow(promise: Promise) = guard(promise) {
    onMain { overlay.show() }
    promise.resolve(true)
  }

  override fun overlayUpdate(state: ReadableMap?, promise: Promise) = guard(promise) {
    fun text(key: String) = state?.takeIf { it.hasKey(key) }?.getString(key)
    val newState = text("state")
    val announcement = text("announcement")
    val stopLabel = text("stopLabel")
    onMain { overlay.update(newState, announcement, stopLabel) }
    promise.resolve(true)
  }

  override fun overlayShowConfirmation(
      title: String,
      body: String,
      confirmLabel: String,
      cancelLabel: String,
      promise: Promise,
  ) =
      guard(promise) {
        onMain { overlay.showConfirmation(title, body, confirmLabel, cancelLabel) }
        promise.resolve(true)
      }

  override fun overlayHideConfirmation(promise: Promise) = guard(promise) {
    onMain { overlay.hideCard() }
    promise.resolve(true)
  }

  override fun overlayHide(promise: Promise) = guard(promise) {
    onMain { overlay.hide() }
    promise.resolve(true)
  }

  // --- Voice --------------------------------------------------------------------

  override fun startListening(
      locale: String,
      preferOffline: Boolean,
      session: Double,
      inCall: Boolean,
      detectLanguage: Boolean,
      promise: Promise,
  ) =
      guard(promise) {
        if (!AwaazPermissions.hasMicrophonePermission(reactApplicationContext)) {
          promise.reject(
              ERR_NO_PERMISSION,
              "Awaaz needs microphone permission to listen. Grant it in Awaaz's setup.")
          return@guard
        }
        // SpeechRecognizer insists on the main thread, for both creation and control.
        onMain { stt.start(locale, preferOffline, session.toInt(), inCall, detectLanguage) }
        promise.resolve(true)
      }

  override fun voiceLanguages(promise: Promise) = guard(promise) {
    onMain {
      stt.languages { offline, online ->
        promise.resolve(
            Arguments.makeNativeMap(
                mapOf(
                    "heardOffline" to offline,
                    "heardOnline" to online,
                    "spoken" to tts.spokenLanguages())))
      }
    }
  }

  override fun stopListening(session: Double, promise: Promise) = guard(promise) {
    // Cancel rather than stop: a session still owed a result would make the next one BUSY.
    onMain { stt.cancel(session.toInt()) }
    promise.resolve(true)
  }

  override fun speak(text: String, locale: String, promise: Promise) = guard(promise) {
    // Resolves when the sentence ends, so callers know when they may listen.
    tts.speak(text, locale) { promise.resolve(true) }
  }

  override fun checkVoice(locale: String, promise: Promise) {
    scope.launch {
      promise.resolve(Arguments.makeNativeMap(mapOf("tts" to tts.supports(locale))))
    }
  }

  override fun stopSpeaking(promise: Promise) = guard(promise) {
    tts.stop()
    promise.resolve(true)
  }

  // --- Triggers -----------------------------------------------------------------

  override fun configureTrigger(enabled: Boolean, windowMs: Double, promise: Promise) =
      guard(promise) {
        val service = AwaazAccessibilityService.instance.value
        if (service == null) {
          // Not an error: the service applies the stored settings when it next binds.
          promise.resolve(false)
          return@guard
        }
        service.configureTrigger(enabled, windowMs.toLong())
        promise.resolve(true)
      }

  // --- Services -----------------------------------------------------------------

  override fun startPipelineService(reason: String, promise: Promise) = guard(promise) {
    val started = AwaazForegroundService.start(reactApplicationContext, reason)
    if (started) {
      promise.resolve(true)
    } else {
      promise.reject(
          ERR_SERVICE_START,
          "Android refused to start Awaaz's foreground service. Open Awaaz and try again.")
    }
  }

  override fun stopPipelineService(promise: Promise) = guard(promise) {
    AwaazForegroundService.stop(reactApplicationContext)
    promise.resolve(true)
  }

  override fun startAgentTask(payload: ReadableMap?, promise: Promise) = guard(promise) {
    val data = payload?.toHashMap() ?: hashMapOf()
    val started = AwaazAgentHeadlessService.start(reactApplicationContext, data)
    if (started) {
      promise.resolve(true)
    } else {
      promise.reject(ERR_SERVICE_START, "Could not start the Awaaz agent task.")
    }
  }

  override fun stopAgentTask(promise: Promise) = guard(promise) {
    // The run ends itself on this, and stops its own services once it has said so.
    RunLauncher.stop(reactApplicationContext, "api")
    promise.resolve(true)
  }

  // --- Secrets ------------------------------------------------------------------

  override fun setSecret(key: String, value: String, promise: Promise) = guard(promise) {
    if (SecureStore.put(reactApplicationContext, key, value)) {
      promise.resolve(true)
    } else {
      promise.reject(ERR_SECURE_STORE, "Could not store the value securely on this device.")
    }
  }

  override fun getSecret(key: String, promise: Promise) = guard(promise) {
    // Wrapped in an object because codegen promises cannot be nullable strings.
    promise.resolve(
        Arguments.makeNativeMap(mapOf("value" to SecureStore.get(reactApplicationContext, key))))
  }

  override fun deleteSecret(key: String, promise: Promise) = guard(promise) {
    promise.resolve(SecureStore.delete(reactApplicationContext, key))
  }

  override fun hasSecret(key: String, promise: Promise) = guard(promise) {
    promise.resolve(SecureStore.has(reactApplicationContext, key))
  }

  // --- NativeEventEmitter protocol ----------------------------------------------

  override fun addListener(eventName: String) {
    // Events are delivered on RCTDeviceEventEmitter; nothing to register natively.
  }

  override fun removeListeners(count: Double) {
    // Counterpart of addListener; see above.
  }

  /**
   * Runs a suspending action on [scope] and resolves its [ActionResult].
   *
   * Action failures resolve rather than reject: the agent has to be able to read "that
   * button was not clickable" and choose something else, which a rejection would turn into
   * an exception it cannot reason about.
   */
  private inline fun action(promise: Promise, crossinline block: suspend () -> ActionResult) {
    scope.launch {
      val result =
          try {
            block()
          } catch (t: Throwable) {
            AwaazLog.e("Action failed", t)
            ActionResult.fail(
                ActionResult.ErrorType.INTERNAL, t.message ?: t.javaClass.simpleName)
          }
      promise.resolve(Arguments.makeNativeMap(result.toMap()))
    }
  }

  /**
   * Runs [block], turning any unexpected throwable into a rejected promise.
   *
   * Nothing in the native layer may crash the app: a thrown exception here would take
   * down the process mid-run, while a rejection lets the agent report and recover.
   */
  private inline fun guard(promise: Promise, block: () -> Unit) {
    try {
      block()
    } catch (t: Throwable) {
      AwaazLog.e("Native call failed", t)
      promise.reject(ERR_INTERNAL, t.message ?: t.javaClass.simpleName, t)
    }
  }
}
