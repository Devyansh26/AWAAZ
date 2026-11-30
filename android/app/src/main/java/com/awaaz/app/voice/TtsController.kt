package com.awaaz.app.voice

import android.content.Context
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.awaaz.app.util.AwaazLog
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Speaks Awaaz's replies.
 *
 * Voice-first means the answer should arrive without the user looking at the screen —
 * which is the whole point when they are driving, cooking or walking. The engine takes a
 * moment to initialise, so requests made before it is ready are queued rather than lost.
 *
 * Language follows the user: a Hindi question gets a Hindi answer. When the device has no
 * voice for the requested locale, it falls back rather than staying silent.
 */
class TtsController(context: Context) {

  private val ready = AtomicBoolean(false)

  /** Spoken before the engine finished starting up. */
  private var pending: Pair<String, String>? = null

  private val tts: TextToSpeech =
      TextToSpeech(context.applicationContext) { status ->
        if (status == TextToSpeech.SUCCESS) {
          ready.set(true)
          AwaazLog.i("TTS ready")
          pending?.let { (text, locale) ->
            pending = null
            speak(text, locale)
          }
        } else {
          AwaazLog.w("TTS failed to initialise (status $status)")
        }
      }

  init {
    tts.setOnUtteranceProgressListener(
        object : UtteranceProgressListener() {
          override fun onStart(utteranceId: String?) = Unit

          override fun onDone(utteranceId: String?) = Unit

          @Deprecated("Required by the base class", ReplaceWith(""))
          override fun onError(utteranceId: String?) {
            AwaazLog.w("TTS failed for utterance $utteranceId")
          }
        })
  }

  /**
   * Speaks [text] in [locale], interrupting anything already being said.
   *
   * Flushing rather than queueing is deliberate: the newest thing Awaaz has to say is
   * always the relevant one, and a backlog of stale narration is worse than silence.
   */
  fun speak(text: String, locale: String) {
    if (text.isBlank()) return
    if (!ready.get()) {
      pending = text to locale
      return
    }
    applyLocale(locale)
    val result =
        tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "awaaz-${System.currentTimeMillis()}")
    if (result == TextToSpeech.ERROR) {
      AwaazLog.w("TTS refused to speak")
    }
  }

  /** Stops mid-sentence. Used when the user presses Stop. */
  fun stop() {
    runCatching { tts.stop() }
  }

  /** Releases the engine. */
  fun shutdown() {
    runCatching {
      tts.stop()
      tts.shutdown()
    }
    ready.set(false)
  }

  /**
   * Picks the closest available voice.
   *
   * Indian-language voices are not installed everywhere; falling back to the device
   * default keeps Awaaz audible instead of silently doing nothing.
   */
  private fun applyLocale(locale: String) {
    val requested = Locale.forLanguageTag(locale)
    val availability = runCatching { tts.isLanguageAvailable(requested) }.getOrDefault(
        TextToSpeech.LANG_NOT_SUPPORTED)
    when (availability) {
      TextToSpeech.LANG_AVAILABLE,
      TextToSpeech.LANG_COUNTRY_AVAILABLE,
      TextToSpeech.LANG_COUNTRY_VAR_AVAILABLE -> tts.language = requested
      else -> {
        // Try the bare language (hi) before giving up on (hi-IN).
        val bare = Locale.forLanguageTag(requested.language)
        val bareAvailable =
            runCatching { tts.isLanguageAvailable(bare) }.getOrDefault(
                TextToSpeech.LANG_NOT_SUPPORTED)
        if (bareAvailable >= TextToSpeech.LANG_AVAILABLE) {
          tts.language = bare
        } else {
          AwaazLog.d("No TTS voice for $locale; using the device default")
        }
      }
    }
  }
}
