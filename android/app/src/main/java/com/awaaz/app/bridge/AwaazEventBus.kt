package com.awaaz.app.bridge

import com.awaaz.app.util.AwaazLog
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import java.lang.ref.WeakReference

/**
 * One-way native → JS event channel.
 *
 * Services, the overlay and the voice controllers all need to notify the JS agent, but
 * none of them holds a React context. They emit here instead; [AwaazNativeModule] keeps
 * the current context registered for as long as the JS runtime is alive.
 *
 * Events are delivered on `RCTDeviceEventEmitter` and consumed by `src/native/events.ts`.
 * When JS is gone the event is dropped and logged — the native side never blocks on JS.
 */
object AwaazEventBus {

  /** Emitted when the accessibility service binds or unbinds. */
  const val EVENT_ACCESSIBILITY_CONNECTION = "awaaz:accessibilityConnection"

  /** Emitted when the user triggers Awaaz (volume double-press, tile, overlay button). */
  const val EVENT_TRIGGER = "awaaz:trigger"

  /** Emitted when the user asks for an immediate stop. */
  const val EVENT_STOP_REQUESTED = "awaaz:stopRequested"

  /** Emitted when the user answers the overlay's confirmation card. */
  const val EVENT_CONFIRMATION_RESULT = "awaaz:confirmationResult"

  /** The recogniser is listening. */
  const val EVENT_STT_READY = "awaaz:sttReady"

  /** Microphone audio, base64 PCM, for engines that stream it themselves. */
  const val EVENT_AUDIO_CHUNK = "awaaz:audioChunk"

  /** The microphone stream could not be opened. */
  const val EVENT_AUDIO_ERROR = "awaaz:audioError"

  /** A sentence became audible; carries how long after it was asked for. */
  const val EVENT_TTS_START = "awaaz:ttsStart"

  /** A button on the in-call card. */
  const val EVENT_CALL_BUTTON = "awaaz:callButton"

  /** The user stopped speaking; a final result should follow. */
  const val EVENT_STT_END = "awaaz:sttEnd"

  /** Live transcript while the user is still speaking. */
  const val EVENT_STT_PARTIAL = "awaaz:sttPartial"

  /** The recogniser is confident which language it is hearing. */
  const val EVENT_STT_LANGUAGE = "awaaz:sttLanguage"

  /** The finished transcript. */
  const val EVENT_STT_FINAL = "awaaz:sttFinal"

  /** Recognition failed; carries a code and a human-readable message. */
  const val EVENT_STT_ERROR = "awaaz:sttError"

  private var contextRef: WeakReference<ReactApplicationContext>? = null

  /** Registers the live React context; called by the native module on construction. */
  fun attach(context: ReactApplicationContext) {
    contextRef = WeakReference(context)
  }

  /** Clears the context when the JS runtime goes away. */
  fun detach() {
    contextRef = null
  }

  /** True while a JS runtime is reachable. */
  fun isJsAlive(): Boolean = contextRef?.get()?.hasActiveReactInstance() == true

  /** Sends [event] to JS with [payload]; a no-op (logged) when JS is not running. */
  fun emit(event: String, payload: Map<String, Any?> = emptyMap()) {
    val context = contextRef?.get()
    if (context == null || !context.hasActiveReactInstance()) {
      AwaazLog.d("Dropping $event: no live JS runtime")
      return
    }
    try {
      context.emitDeviceEvent(event, Arguments.makeNativeMap(payload))
    } catch (t: Throwable) {
      AwaazLog.w("Failed to emit $event", t)
    }
  }
}
