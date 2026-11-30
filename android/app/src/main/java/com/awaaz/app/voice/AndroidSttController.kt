package com.awaaz.app.voice

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.awaaz.app.bridge.AwaazEventBus
import com.awaaz.app.util.AwaazLog
import kotlin.concurrent.thread

/**
 * Android's speech recogniser, wrapped for Awaaz.
 *
 * Every event carries the session that caused it. Without that, the late error of a session
 * that was just cancelled would end the one that replaced it.
 *
 * During a call the recogniser's own process is silenced, so Awaaz records the audio itself
 * and hands it over through a pipe (Android 13 and later).
 *
 * Must be driven from the main thread.
 */
class AndroidSttController(private val context: Context) {

  private companion object {
    /** Mirrors `LISTEN_LOCALES` in `src/agent/language.ts`. */
    val LANGUAGES =
        listOf(
            "hi-IN", "en-IN", "pa-IN", "bn-IN", "ta-IN", "te-IN", "mr-IN", "gu-IN", "kn-IN",
            "ml-IN", "ur-IN")
  }

  private val main = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var session = 0
  private var capture: AudioCapture? = null

  fun start(
      locale: String,
      preferOffline: Boolean,
      newSession: Int,
      inCall: Boolean,
      detectLanguage: Boolean,
  ) {
    cancel()
    session = newSession
    if (!SpeechRecognizer.isRecognitionAvailable(context)) {
      emitError(newSession, "NO_RECOGNIZER", "No speech recogniser is available.")
      return
    }
    val intent = intent(locale, preferOffline)
    if (detectLanguage && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      // Optional for recognisers, which may ignore it. Switching language mid-sentence is
      // not asked for: without that language's model installed it fails the session.
      intent.putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION, true)
      intent.putStringArrayListExtra(
          RecognizerIntent.EXTRA_LANGUAGE_DETECTION_ALLOWED_LANGUAGES, ArrayList(LANGUAGES))
    }
    if (!inCall) {
      listen(intent, newSession)
      return
    }
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      emitError(newSession, "CALL_UNSUPPORTED", "Needs Android 13 during a call.")
      return
    }
    // Finding a source that is not silenced takes a moment; not on the main thread.
    thread(name = "awaaz-call-stt") {
      val opened = AudioCapture.open(context, inCall = true)
      if (opened == null) {
        emitError(newSession, "CALL_SILENT", "The call has the microphone.")
        return@thread
      }
      val pipe = ParcelFileDescriptor.createPipe()
      main.post {
        if (session != newSession) {
          opened.stop()
          pipe.forEach { runCatching { it.close() } }
          return@post
        }
        capture = opened
        intent.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0])
        intent.putExtra(
            RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
        intent.putExtra(
            RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, AudioCapture.SAMPLE_RATE)
        intent.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
        listen(intent, newSession)
        // The recogniser has its own copy of the read end by now.
        main.postDelayed({ runCatching { pipe[0].close() } }, 2_000L)
      }
      ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use { out ->
        opened.pump { bytes, length -> out.write(bytes, 0, length) }
      }
    }
  }

  private fun intent(locale: String, preferOffline: Boolean) =
      Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(
            RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, locale)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
        if (preferOffline) putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
      }

  private fun listen(intent: Intent, forSession: Int) {
    val instance =
        recognizer ?: SpeechRecognizer.createSpeechRecognizer(context).also { recognizer = it }
    instance.setRecognitionListener(Listener(forSession))
    runCatching { instance.startListening(intent) }
        .onFailure {
          AwaazLog.w("Could not start speech recognition", it)
          emitError(forSession, "START_FAILED", "Could not start listening.")
        }
  }

  /** Abandons the session without producing a result. */
  fun cancel(only: Int? = null) {
    if (only != null && only != session) return
    session = 0
    capture?.stop()
    capture = null
    runCatching { recognizer?.cancel() }
  }

  /** What the recogniser says it can hear: (offline, online). Null when it will not say. */
  fun languages(onResult: (List<String>?, List<String>?) -> Unit) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
        !SpeechRecognizer.isRecognitionAvailable(context)) {
      onResult(null, null)
      return
    }
    // Its own instance: asking the one in use would disturb a session.
    val probe = SpeechRecognizer.createSpeechRecognizer(context)
    var answered = false
    fun answer(offline: List<String>?, online: List<String>?) {
      if (answered) return
      answered = true
      probe.destroy()
      onResult(offline, online)
    }
    main.postDelayed({ answer(null, null) }, 5_000L)
    runCatching {
          probe.checkRecognitionSupport(
              intent("hi-IN", false),
              context.mainExecutor,
              object : RecognitionSupportCallback {
                override fun onSupportResult(support: RecognitionSupport) =
                    answer(support.installedOnDeviceLanguages, support.onlineLanguages)

                override fun onError(error: Int) = answer(null, null)
              })
        }
        .onFailure { answer(null, null) }
  }

  fun destroy() {
    cancel()
    runCatching { recognizer?.destroy() }
    recognizer = null
  }

  private inner class Listener(private val mine: Int) : RecognitionListener {
    private val live: Boolean
      get() = session == mine

    override fun onReadyForSpeech(params: Bundle?) {
      if (live) AwaazEventBus.emit(AwaazEventBus.EVENT_STT_READY, mapOf("session" to mine))
    }

    override fun onBeginningOfSpeech() = Unit

    override fun onRmsChanged(rmsdB: Float) = Unit

    override fun onBufferReceived(buffer: ByteArray?) = Unit

    override fun onEndOfSpeech() {
      if (live) AwaazEventBus.emit(AwaazEventBus.EVENT_STT_END, mapOf("session" to mine))
    }

    override fun onError(error: Int) {
      if (!live) return
      endCapture()
      val (code, message) = describeError(error)
      emitError(mine, code, message)
    }

    override fun onResults(results: Bundle?) {
      if (!live) return
      endCapture()
      val text = first(results)
      if (text.isBlank()) {
        emitError(mine, "NO_SPEECH", "I did not catch that.")
        return
      }
      // Length only: what the user says is theirs.
      AwaazLog.i("STT final: ${text.length} characters")
      AwaazEventBus.emit(
          AwaazEventBus.EVENT_STT_FINAL,
          mapOf(
              "session" to mine,
              "text" to text,
              "confidence" to
                  (results
                      ?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)
                      ?.firstOrNull()
                      ?.toDouble() ?: -1.0)))
    }

    override fun onPartialResults(partialResults: Bundle?) {
      val text = first(partialResults)
      if (live && text.isNotBlank()) {
        AwaazEventBus.emit(
            AwaazEventBus.EVENT_STT_PARTIAL, mapOf("session" to mine, "text" to text))
      }
    }

    override fun onEvent(eventType: Int, params: Bundle?) = Unit

    override fun onLanguageDetection(results: Bundle) {
      if (!live || Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return
      val sure =
          results.getInt(SpeechRecognizer.LANGUAGE_DETECTION_CONFIDENCE_LEVEL) >=
              SpeechRecognizer.LANGUAGE_DETECTION_CONFIDENCE_LEVEL_CONFIDENT
      val locale = results.getString(SpeechRecognizer.DETECTED_LANGUAGE)
      if (sure && locale != null) {
        AwaazEventBus.emit(
            AwaazEventBus.EVENT_STT_LANGUAGE, mapOf("session" to mine, "locale" to locale))
      }
    }

    private fun endCapture() {
      capture?.stop()
      capture = null
    }
  }

  private fun first(results: Bundle?): String =
      results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

  /** Turns a recogniser error code into something a person could act on. */
  private fun describeError(error: Int): Pair<String, String> =
      when (error) {
        SpeechRecognizer.ERROR_AUDIO -> "AUDIO" to "There was a problem with the microphone."
        SpeechRecognizer.ERROR_CLIENT -> "CLIENT" to "Listening was interrupted."
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
            "PERMISSION" to "Awaaz needs microphone permission to listen."
        SpeechRecognizer.ERROR_NETWORK,
        SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
            "NETWORK" to "Speech recognition needs a connection right now."
        SpeechRecognizer.ERROR_NO_MATCH -> "NO_SPEECH" to "I did not catch that."
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "BUSY" to "The recogniser is busy."
        SpeechRecognizer.ERROR_SERVER -> "SERVER" to "The speech service had a problem."
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "NO_SPEECH" to "I did not hear anything."
        // ERROR_LANGUAGE_NOT_SUPPORTED and ERROR_LANGUAGE_UNAVAILABLE, named from API 31.
        12,
        13 -> "LANGUAGE" to "This phone cannot listen in that language."
        else -> "UNKNOWN" to "Listening failed."
      }

  private fun emitError(forSession: Int, code: String, message: String) {
    AwaazLog.w("STT error $code")
    AwaazEventBus.emit(
        AwaazEventBus.EVENT_STT_ERROR,
        mapOf("session" to forSession, "code" to code, "message" to message),
    )
  }
}
