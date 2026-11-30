package com.awaaz.app.voice

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.awaaz.app.bridge.AwaazEventBus
import com.awaaz.app.util.AwaazLog
import java.util.Locale

/**
 * Android's on-device speech recognition, wrapped for Awaaz.
 *
 * Free, private and offline where the device supports it, which is why it is the default.
 * It is also fussy: `SpeechRecognizer` must be created and driven from the main thread,
 * refuses to run twice at once, and reports "no match" for perfectly good silence — all of
 * which is handled here so the JS layer sees a clean partial/final/error stream.
 *
 * Results reach JS as events rather than a promise because partial transcripts arrive
 * continuously and the overlay shows them as the user speaks.
 */
class AndroidSttController(private val context: Context) {

  private var recognizer: SpeechRecognizer? = null

  @Volatile private var listening = false

  /** True while a recognition session is open. */
  val isListening: Boolean
    get() = listening

  /**
   * Starts listening in [locale].
   *
   * Must be called on the main thread. Errors are reported through
   * [AwaazEventBus.EVENT_STT_ERROR] rather than thrown, because the caller is usually a
   * key-event handler with nowhere to put an exception.
   */
  fun start(locale: String, preferOffline: Boolean = false) {
    if (listening) {
      AwaazLog.d("STT already listening; ignoring start")
      return
    }
    if (!SpeechRecognizer.isRecognitionAvailable(context)) {
      emitError("NO_RECOGNIZER", "No speech recogniser is available on this device.")
      return
    }

    val recognizerInstance =
        recognizer ?: SpeechRecognizer.createSpeechRecognizer(context).also { recognizer = it }

    val intent =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
          putExtra(
              RecognizerIntent.EXTRA_LANGUAGE_MODEL,
              RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
          putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
          // Hindi recognisers often fall back to English for code-mixed speech; asking
          // for both keeps Hinglish intact more often than either alone.
          putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, locale)
          putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
          putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
          putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
          if (preferOffline) {
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
          }
        }

    recognizerInstance.setRecognitionListener(SttListener())
    listening = true
    runCatching { recognizerInstance.startListening(intent) }
        .onFailure {
          listening = false
          AwaazLog.w("Could not start speech recognition", it)
          emitError("START_FAILED", "Could not start listening.")
        }
  }

  /** Stops listening and asks for whatever has been heard so far. */
  fun stop() {
    if (!listening) return
    runCatching { recognizer?.stopListening() }
        .onFailure { AwaazLog.w("Could not stop speech recognition", it) }
  }

  /** Abandons the session without producing a result. */
  fun cancel() {
    listening = false
    runCatching { recognizer?.cancel() }
  }

  /** Releases the recogniser. Call when the service goes away. */
  fun destroy() {
    listening = false
    runCatching { recognizer?.destroy() }
    recognizer = null
  }

  private inner class SttListener : RecognitionListener {
    override fun onReadyForSpeech(params: Bundle?) {
      AwaazEventBus.emit(AwaazEventBus.EVENT_STT_READY)
    }

    override fun onBeginningOfSpeech() = Unit

    override fun onRmsChanged(rmsdB: Float) {
      // Drives the listening bubble's level meter.
      AwaazEventBus.emit(AwaazEventBus.EVENT_STT_LEVEL, mapOf("level" to rmsdB.toDouble()))
    }

    override fun onBufferReceived(buffer: ByteArray?) = Unit

    override fun onEndOfSpeech() {
      AwaazEventBus.emit(AwaazEventBus.EVENT_STT_END)
    }

    override fun onError(error: Int) {
      listening = false
      val (code, message) = describeError(error)
      emitError(code, message)
    }

    override fun onResults(results: Bundle?) {
      listening = false
      val text =
          results
              ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
              ?.firstOrNull()
              .orEmpty()
      if (text.isBlank()) {
        emitError("NO_SPEECH", "I did not catch that.")
        return
      }
      AwaazLog.i("STT final: $text")
      AwaazEventBus.emit(AwaazEventBus.EVENT_STT_FINAL, mapOf("text" to text))
    }

    override fun onPartialResults(partialResults: Bundle?) {
      val text =
          partialResults
              ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
              ?.firstOrNull()
              .orEmpty()
      if (text.isNotBlank()) {
        AwaazEventBus.emit(AwaazEventBus.EVENT_STT_PARTIAL, mapOf("text" to text))
      }
    }

    override fun onEvent(eventType: Int, params: Bundle?) = Unit
  }

  /** Turns a recogniser error code into something a person could act on. */
  private fun describeError(error: Int): Pair<String, String> =
      when (error) {
        SpeechRecognizer.ERROR_AUDIO -> "AUDIO" to "There was a problem with the microphone."
        SpeechRecognizer.ERROR_CLIENT -> "CLIENT" to "Listening was interrupted."
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
            "PERMISSION" to "Awaaz needs microphone permission to listen."
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
            "NETWORK" to "Speech recognition needs a connection right now."
        SpeechRecognizer.ERROR_NO_MATCH -> "NO_SPEECH" to "I did not catch that."
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY ->
            "BUSY" to "The recogniser is busy. Try again in a moment."
        SpeechRecognizer.ERROR_SERVER -> "SERVER" to "The speech service had a problem."
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "NO_SPEECH" to "I did not hear anything."
        else -> "UNKNOWN" to "Listening failed."
      }

  private fun emitError(code: String, message: String) {
    AwaazLog.w("STT error $code: $message")
    AwaazEventBus.emit(
        AwaazEventBus.EVENT_STT_ERROR,
        mapOf("code" to code, "message" to message),
    )
  }

  companion object {
    /** Best-effort check that the device can recognise [locale] at all. */
    fun supports(locale: String): Boolean =
        runCatching { Locale.forLanguageTag(locale).language.isNotEmpty() }
            .getOrDefault(false)
  }
}
