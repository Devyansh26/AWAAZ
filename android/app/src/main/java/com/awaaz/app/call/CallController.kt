package com.awaaz.app.call

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityNodeInfo
import com.awaaz.app.actions.ActionResult
import com.awaaz.app.actions.ActionResult.ErrorType
import com.awaaz.app.service.AwaazAccessibilityService
import com.awaaz.app.util.AwaazLog
import kotlinx.coroutines.delay

/**
 * Everything Awaaz does to a call in progress.
 *
 * The rule that matters most: the user is never left muted. The state to restore is written
 * to disk before muting, so a crash is repaired on the next start, and a watchdog restores it
 * if nothing else does.
 */
object CallController {

  private const val PREFS = "awaaz_call"
  private const val KEY_RESTORE = "restoreMuted"
  private const val WATCHDOG_MS = 30_000L

  private val handler = Handler(Looper.getMainLooper())

  private fun audio(context: Context): AudioManager =
      context.getSystemService(AudioManager::class.java)

  private fun prefs(context: Context) =
      context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** True during a phone or internet call. The audio mode needs no permission to read. */
  fun isInCall(context: Context): Boolean =
      audio(context).mode.let {
        it == AudioManager.MODE_IN_CALL || it == AudioManager.MODE_IN_COMMUNICATION
      }

  /**
   * Mutes the call so the other person does not hear the command.
   *
   * @return false when the phone did not mute, in which case nothing may be captured
   */
  @Synchronized
  fun muteForCommand(context: Context): Boolean {
    val app = context.applicationContext
    val manager = audio(app)
    if (!prefs(app).contains(KEY_RESTORE)) {
      // commit, not apply: this must be on disk before the microphone changes.
      prefs(app).edit().putBoolean(KEY_RESTORE, manager.isMicrophoneMute).commit()
    }
    handler.removeCallbacksAndMessages(null)
    handler.postDelayed({ restore(app) }, WATCHDOG_MS)
    runCatching { manager.isMicrophoneMute = true }
        .onFailure { AwaazLog.w("Could not mute the call", it) }
    val muted = manager.isMicrophoneMute
    if (!muted) restore(app)
    return muted
  }

  /** Puts the microphone back as it was. Safe to call at any time, any number of times. */
  @Synchronized
  fun restore(context: Context): Boolean {
    val app = context.applicationContext
    if (!prefs(app).contains(KEY_RESTORE)) return true
    val wanted = prefs(app).getBoolean(KEY_RESTORE, false)
    val manager = audio(app)
    repeat(3) {
      runCatching { manager.isMicrophoneMute = wanted }
      if (manager.isMicrophoneMute == wanted) {
        handler.removeCallbacksAndMessages(null)
        prefs(app).edit().remove(KEY_RESTORE).commit()
        return true
      }
    }
    AwaazLog.w("The microphone did not return to its earlier state; will retry")
    handler.postDelayed({ restore(app) }, 1_000L)
    return false
  }

  suspend fun perform(context: Context, action: String): ActionResult =
      when (action) {
        "end" -> end(context)
        "speaker_on" -> speaker(context, true)
        "speaker_off" -> speaker(context, false)
        "mute" -> mute(context, true)
        "unmute" -> mute(context, false)
        "volume_up" -> volume(context, AudioManager.ADJUST_RAISE)
        "volume_down" -> volume(context, AudioManager.ADJUST_LOWER)
        else -> ActionResult.fail(ErrorType.INTERNAL, "Unknown call action: $action")
      }

  private suspend fun end(context: Context): ActionResult {
    if (!isInCall(context)) return ok("There is no call.")
    val clicked = clickCallButton(END)
    if (clicked && waitUntil { !isInCall(context) }) return ok("The call ended.")
    val service = AwaazAccessibilityService.instance.value
    // The headset button hangs up an active call. Only while one is active: during ringing
    // the same button would answer.
    if (service != null &&
        isInCall(context) &&
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_KEYCODE_HEADSETHOOK) &&
        waitUntil { !isInCall(context) }) {
      return ok("The call ended.")
    }
    return ActionResult.fail(ErrorType.NOT_ACTIONABLE, "The call could not be ended.")
  }

  @Suppress("DEPRECATION")
  private suspend fun speaker(context: Context, on: Boolean): ActionResult {
    val manager = audio(context)
    if (manager.isSpeakerphoneOn == on) return ok("Speaker unchanged.")
    if (!clickCallButton(SPEAKER) || !waitUntil { manager.isSpeakerphoneOn == on }) {
      runCatching { manager.isSpeakerphoneOn = on }
    }
    return if (waitUntil { manager.isSpeakerphoneOn == on }) ok("Speaker changed.")
    else ActionResult.fail(ErrorType.NOT_ACTIONABLE, "The speaker did not change.")
  }

  private fun mute(context: Context, on: Boolean): ActionResult {
    // The user's own choice replaces whatever was going to be restored.
    restore(context)
    val manager = audio(context)
    runCatching { manager.isMicrophoneMute = on }
    return if (manager.isMicrophoneMute == on) ok("Mute changed.")
    else ActionResult.fail(ErrorType.NOT_ACTIONABLE, "Mute did not change.")
  }

  private fun volume(context: Context, direction: Int): ActionResult {
    val manager = audio(context)
    val stream = AudioManager.STREAM_VOICE_CALL
    val before = manager.getStreamVolume(stream)
    manager.adjustStreamVolume(stream, direction, AudioManager.FLAG_SHOW_UI)
    val after = manager.getStreamVolume(stream)
    val atLimit = after == manager.getStreamMaxVolume(stream) || after <= 1
    return if (after != before || atLimit) ok("Call volume changed.")
    else ActionResult.fail(ErrorType.NOT_ACTIONABLE, "Call volume did not change.")
  }

  private fun ok(message: String) = ActionResult.ok(message, mapOf("verified" to true))

  private suspend fun waitUntil(condition: () -> Boolean): Boolean {
    repeat(20) {
      if (condition()) return true
      delay(100L)
    }
    return condition()
  }

  private val END =
      Regex(
          "^(end( call)?|hang ?up|decline|कॉल समाप्त( करें)?|कॉल खत्म करें|समाप्त|ਕਾਲ (ਸਮਾਪਤ|ਖਤਮ)( ਕਰੋ)?)$",
          RegexOption.IGNORE_CASE)

  private val SPEAKER = Regex("^(speaker(phone)?|स्पीकर|ਸਪੀਕਰ)\\b.*", RegexOption.IGNORE_CASE)

  /** Phone apps, plus whatever is in front during an internet call. */
  private val CALL_PACKAGES = Regex("\\.(dialer|incallui)$|^com\\.android\\.phone$")

  private fun clickCallButton(label: Regex): Boolean {
    val service = AwaazAccessibilityService.instance.value ?: return false
    val roots =
        runCatching { service.windows.mapNotNull { it.root } }.getOrDefault(emptyList())
    val front = service.appRoot()?.packageName
    return roots
        .filter { it.packageName == front || CALL_PACKAGES.containsMatchIn(it.packageName ?: "") }
        .filter { it.packageName != service.packageName }
        .any { root ->
          find(root, label, 0)?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
        }
  }

  /** The nearest clickable node carrying, or around, a matching label. */
  private fun find(node: AccessibilityNodeInfo, label: Regex, depth: Int): AccessibilityNodeInfo? {
    if (depth > 40) return null
    val text = (node.contentDescription ?: node.text)?.toString()?.trim().orEmpty()
    if (node.isVisibleToUser && label.matches(text)) {
      var target: AccessibilityNodeInfo? = node
      repeat(4) {
        if (target?.isClickable == true) return target
        target = target?.parent
      }
    }
    for (index in 0 until node.childCount) {
      val child = runCatching { node.getChild(index) }.getOrNull() ?: continue
      find(child, label, depth + 1)?.let {
        return it
      }
    }
    return null
  }
}
