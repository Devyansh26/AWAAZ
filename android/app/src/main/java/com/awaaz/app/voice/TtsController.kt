package com.awaaz.app.voice

import android.content.Context
import android.media.AudioAttributes
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.awaaz.app.bridge.AwaazEventBus
import com.awaaz.app.call.CallController
import com.awaaz.app.util.AwaazLog
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Speaks Awaaz's replies, in order, with one switch that silences everything.
 *
 * Created when the process starts rather than on first use: engine start-up takes up to a
 * second, and the first sentence is the one the user is waiting for.
 */
class TtsController private constructor(private val context: Context) {

  companion object {
    @Volatile private var shared: TtsController? = null

    fun get(context: Context): TtsController =
        shared
            ?: synchronized(this) {
              shared ?: TtsController(context.applicationContext).also { shared = it }
            }
  }

  private class Utterance(val text: String, val locale: String, val done: () -> Unit) {
    val requestedAt = SystemClock.elapsedRealtime()
  }

  private val ready = AtomicBoolean(false)
  private val lock = Any()
  private var counter = 0

  /** Asked for before the engine was up. */
  private val waiting = ArrayDeque<Utterance>()

  /** Handed to the engine and not finished. */
  private val speaking = HashMap<String, Utterance>()

  private val tts: TextToSpeech =
      TextToSpeech(context) { status ->
        val queued = synchronized(lock) { waiting.toList().also { waiting.clear() } }
        if (status == TextToSpeech.SUCCESS) {
          ready.set(true)
          AwaazLog.i("TTS ready")
          queued.forEach(::send)
        } else {
          AwaazLog.w("TTS failed to initialise (status $status)")
          queued.forEach { it.done() }
        }
      }

  init {
    tts.setOnUtteranceProgressListener(
        object : UtteranceProgressListener() {
          override fun onStart(utteranceId: String?) {
            val started = synchronized(lock) { speaking[utteranceId] } ?: return
            AwaazEventBus.emit(
                AwaazEventBus.EVENT_TTS_START,
                mapOf("ms" to (SystemClock.elapsedRealtime() - started.requestedAt).toInt()))
          }

          override fun onDone(utteranceId: String?) = finished(utteranceId)

          override fun onStop(utteranceId: String?, interrupted: Boolean) = finished(utteranceId)

          @Deprecated("Required by the base class", ReplaceWith(""))
          override fun onError(utteranceId: String?) {
            AwaazLog.w("TTS failed for utterance $utteranceId")
            finished(utteranceId)
          }
        })
  }

  /** Queues [text]. [onDone] runs exactly once: when it ends, is stopped, or fails. */
  fun speak(text: String, locale: String, onDone: () -> Unit = {}) {
    if (text.isBlank()) return onDone()
    val utterance = Utterance(text, locale, onDone)
    val queued =
        synchronized(lock) { (!ready.get()).also { if (it) waiting.addLast(utterance) } }
    if (!queued) send(utterance)
  }

  private fun send(utterance: Utterance) {
    val id = synchronized(lock) { "awaaz-${counter++}".also { speaking[it] = utterance } }
    chooseVoice(utterance.locale)
    // In a call, follow the call's own route: the earpiece, or the speaker if it is on.
    val usage =
        if (CallController.isInCall(context)) AudioAttributes.USAGE_VOICE_COMMUNICATION
        else AudioAttributes.USAGE_MEDIA
    tts.setAudioAttributes(
        AudioAttributes.Builder()
            .setUsage(usage)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build())
    if (tts.speak(utterance.text, TextToSpeech.QUEUE_ADD, null, id) == TextToSpeech.ERROR) {
      AwaazLog.w("TTS refused to speak")
      finished(id)
    }
  }

  private fun finished(id: String?) {
    synchronized(lock) { speaking.remove(id) }?.done?.invoke()
  }

  /** Silences the sentence in progress and everything behind it, at once. */
  fun stop() {
    val dropped =
        synchronized(lock) {
          (waiting + speaking.values).also {
            waiting.clear()
            speaking.clear()
          }
        }
    runCatching { tts.stop() }
    dropped.forEach { it.done() }
  }

  /** Whether a voice for [locale] is installed. Waits briefly for the engine to start. */
  suspend fun supports(locale: String): Boolean {
    withTimeoutOrNull(3_000L) { while (!ready.get()) delay(50L) }
    // Unknown is treated as supported: silence is worse than an imperfect voice.
    if (!ready.get()) return true
    val language = Locale.forLanguageTag(Locale.forLanguageTag(locale).language)
    return runCatching { tts.isLanguageAvailable(language) >= TextToSpeech.LANG_AVAILABLE }
        .getOrDefault(true)
  }

  /** Languages with a voice that works without a connection, or null if not ready. */
  fun spokenLanguages(): List<String>? =
      if (!ready.get()) null
      else
          runCatching {
                tts.voices
                    .filter {
                      !it.isNetworkConnectionRequired &&
                          TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features
                    }
                    .map { it.locale.toLanguageTag() }
                    .distinct()
                    .sorted()
              }
              .getOrNull()

  private var chosenFor: String? = null

  /** Picks the quickest installed voice; a network voice adds a round trip per sentence. */
  private fun chooseVoice(locale: String) {
    if (chosenFor == locale) return
    val wanted = Locale.forLanguageTag(locale)
    val local =
        runCatching { tts.voices }
            .getOrNull()
            .orEmpty()
            .filter {
              it.locale.language == wanted.language &&
                  !it.isNetworkConnectionRequired &&
                  TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features
            }
            .sortedWith(compareBy({ it.locale.country != wanted.country }, { it.latency }))
            .firstOrNull()
    if (local != null) {
      tts.voice = local
    } else if (tts.setLanguage(wanted) < TextToSpeech.LANG_AVAILABLE) {
      tts.setLanguage(Locale.forLanguageTag(wanted.language))
    }
    chosenFor = locale
  }
}
