package com.awaaz.app.service

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import com.awaaz.app.bridge.AwaazEventBus
import com.awaaz.app.call.CallController
import com.awaaz.app.input.DoublePressDetector
import com.awaaz.app.overlay.OverlayController
import com.awaaz.app.screen.Bounds
import com.awaaz.app.screen.UiTreeReader
import com.awaaz.app.util.AwaazLog
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Awaaz's eyes and hands.
 *
 * This is the only component that can read the UI tree of other apps and dispatch taps,
 * typing and gestures into them. Everything else — the native module, the overlay, the
 * action executor — reaches it through [instance], which is null whenever the system has
 * not bound the service (not yet enabled, just revoked, or killed under memory pressure).
 * JS is told about every transition so the UI can never claim Awaaz is ready when it is not.
 *
 * It also watches the volume key for the double-press trigger.
 */
class AwaazAccessibilityService : AccessibilityService() {

  companion object {
    private val _instance = MutableStateFlow<AwaazAccessibilityService?>(null)

    /** The live service, or null when Android has not bound it. */
    val instance: StateFlow<AwaazAccessibilityService?> = _instance.asStateFlow()

    /** Convenience check for callers that only need readiness. */
    val isConnected: Boolean
      get() = _instance.value != null

    private val _uiChanges = MutableSharedFlow<Long>(replay = 1, extraBufferCapacity = 64)

    /**
     * Timestamps of window content/state changes across all apps.
     *
     * `waitForUiChange` (Milestone 3) waits on this instead of sleeping blindly, so the
     * agent advances as soon as the screen settles.
     */
    val uiChanges: SharedFlow<Long> = _uiChanges.asSharedFlow()

    /** Wall-clock time of the most recent window change, or 0 if none seen yet. */
    @Volatile var lastUiChangeAtMs: Long = 0L
      private set

    private fun recordUiChange() {
      lastUiChangeAtMs = System.currentTimeMillis()
      _uiChanges.tryEmit(lastUiChangeAtMs)
    }
  }

  /** Volume-press timing. Replaced wholesale when the user changes the window. */
  private var detector = DoublePressDetector()

  /** Whether the volume trigger is active, mirroring the user's setting. */
  @Volatile private var triggerEnabled = true

  override fun onServiceConnected() {
    super.onServiceConnected()
    _instance.value = this
    detector.reset()
    // Repairs a mute left behind by a crash.
    CallController.restore(this)
    AwaazLog.i("AccessibilityService connected")
    AwaazEventBus.emit(
        AwaazEventBus.EVENT_ACCESSIBILITY_CONNECTION,
        mapOf("connected" to true),
    )
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    val type = event?.eventType ?: return
    // Awaaz's own overlay updates constantly and says nothing about the app underneath.
    if (event.packageName == packageName) return
    if (type == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED ||
        type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
        type == AccessibilityEvent.TYPE_WINDOWS_CHANGED ||
        type == AccessibilityEvent.TYPE_VIEW_SCROLLED) {
      recordUiChange()
    }
  }

  override fun onInterrupt() {
    // Nothing to interrupt: Awaaz produces no spoken accessibility feedback of its own.
  }

  /**
   * The volume trigger.
   *
   * Awaaz sees every key event because the service asks for `flagRequestFilterKeyEvents`,
   * which makes this the one place in the app that can break something the user relies on
   * constantly. The rule is therefore absolute: **consume the event only when a gesture
   * actually fires.** A single Volume-Down press is always passed through, so the volume
   * still changes; the first press of a double press does move the volume one notch, which
   * is a far better trade than silently swallowing volume presses.
   *
   * Double press starts listening; triple press stops everything.
   */
  override fun onKeyEvent(event: KeyEvent?): Boolean {
    if (event == null || !triggerEnabled) return false
    if (event.keyCode != KeyEvent.KEYCODE_VOLUME_DOWN) return false
    // A press is consumed whole or not at all. Swallowing only the release would leave the
    // system believing the key is still held, and the volume would run down by itself.
    if (event.action == KeyEvent.ACTION_UP) {
      return consumingPress.also { consumingPress = false }
    }
    if (event.repeatCount > 0) return consumingPress
    consumingPress = onVolumePress()
    return consumingPress
  }

  /** The release belonging to a consumed press must be consumed too. */
  private var consumingPress = false

  private fun onVolumePress(): Boolean {

    return when (detector.onPress()) {
      DoublePressDetector.Gesture.DOUBLE -> {
        AwaazLog.i("Volume double-press: trigger")
        RunLauncher.trigger(this, "volume")
        true
      }
      DoublePressDetector.Gesture.TRIPLE -> {
        AwaazLog.i("Volume triple-press: stop")
        RunLauncher.stop(this, "keys")
        true
      }
      DoublePressDetector.Gesture.NONE -> false
    }
  }

  /**
   * Re-reads the trigger settings.
   *
   * Called from the bridge when the user changes them, because the detector's window is
   * fixed at construction and a stale one would ignore the new preference.
   */
  fun configureTrigger(enabled: Boolean, windowMs: Long) {
    triggerEnabled = enabled
    detector =
        DoublePressDetector(
            windowMs.coerceIn(
                DoublePressDetector.MIN_WINDOW_MS,
                DoublePressDetector.MAX_WINDOW_MS,
            ))
    AwaazLog.i("Volume trigger ${if (enabled) "on" else "off"} (${windowMs}ms)")
  }

  /**
   * Bounds of the display, used to tell what the user can actually see from what has been
   * scrolled off the edge.
   */
  fun screenBounds(): Bounds {
    val metrics = resources.displayMetrics
    return Bounds(0, 0, metrics.widthPixels, metrics.heightPixels)
  }

  /**
   * Root of the app the user is in.
   *
   * Touching Awaaz's overlay, or exploring it with TalkBack, makes the overlay the active
   * window. The app underneath is still the one being operated.
   */
  fun appRoot(): AccessibilityNodeInfo? {
    val active = rootInActiveWindow
    if (active != null && active.packageName != packageName) return active
    val app =
        runCatching {
              windows
                  .filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
                  .maxByOrNull { it.layer }
                  ?.root
            }
            .getOrNull()
    return app ?: active
  }

  /**
   * Title of the focused window, which is the closest thing to a screen name an
   * accessibility service can see — the real activity name is not exposed.
   */
  fun activeWindowTitle(): String? =
      runCatching { windows.firstOrNull { it.isActive }?.title?.toString() }.getOrNull()

  override fun onUnbind(intent: Intent?): Boolean {
    markDisconnected("unbound")
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    markDisconnected("destroyed")
    super.onDestroy()
  }

  private fun markDisconnected(reason: String) {
    if (_instance.value === this) {
      _instance.value = null
      OverlayController.get(this).onServiceGone()
    }
    // Node handles belong to a service that no longer exists; holding them would let a
    // later action resolve against a dead window.
    UiTreeReader.releaseHandles()
    AwaazLog.i("AccessibilityService $reason")
    AwaazEventBus.emit(
        AwaazEventBus.EVENT_ACCESSIBILITY_CONNECTION,
        mapOf("connected" to false, "reason" to reason),
    )
  }
}
