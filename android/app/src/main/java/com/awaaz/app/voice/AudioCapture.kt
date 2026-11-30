package com.awaaz.app.voice

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import com.awaaz.app.util.AwaazLog

/**
 * Awaaz's own microphone stream: 16 kHz, mono, 16-bit.
 *
 * Needed during calls because Android lets an accessibility service record then, but silences
 * everyone else, including the process that hosts the system recogniser.
 */
class AudioCapture
private constructor(
    private val record: AudioRecord,
    /** Which source worked, for the diagnostics. */
    val source: String,
    /** Audio consumed while checking that the source is not silenced. */
    private val probed: ByteArray,
) {

  companion object {
    const val SAMPLE_RATE = 16_000
    private const val CHUNK_MS = 100
    const val CHUNK_BYTES = SAMPLE_RATE * 2 * CHUNK_MS / 1000
    private const val PROBE_CHUNKS = 4

    private val SOURCES =
        listOf(
            "VOICE_RECOGNITION" to MediaRecorder.AudioSource.VOICE_RECOGNITION,
            "UNPROCESSED" to MediaRecorder.AudioSource.UNPROCESSED,
            "MIC" to MediaRecorder.AudioSource.MIC,
        )

    /**
     * Opens the first source that delivers sound, or null.
     *
     * A silenced client still reads successfully and receives exact zeros, which a real
     * microphone never produces, so in a call each source is listened to before it is trusted.
     */
    @SuppressLint("MissingPermission")
    fun open(context: Context, inCall: Boolean): AudioCapture? {
      val size =
          maxOf(
              AudioRecord.getMinBufferSize(
                  SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT),
              CHUNK_BYTES * 4)
      for ((name, source) in SOURCES) {
        val record =
            runCatching {
                  AudioRecord(
                      source,
                      SAMPLE_RATE,
                      AudioFormat.CHANNEL_IN_MONO,
                      AudioFormat.ENCODING_PCM_16BIT,
                      size)
                }
                .getOrNull() ?: continue
        try {
          if (record.state == AudioRecord.STATE_INITIALIZED) {
            record.startRecording()
            if (record.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
              if (!inCall) return AudioCapture(record, name, ByteArray(0))
              val probe = probe(record)
              if (probe != null && !silenced(context, record)) {
                AwaazLog.i("In-call capture works with $name")
                return AudioCapture(record, name, probe)
              }
              AwaazLog.i("In-call capture is silent with $name")
            }
          }
        } catch (t: Throwable) {
          AwaazLog.w("Could not record from $name", t)
        }
        runCatching { record.release() }
      }
      return null
    }

    private fun probe(record: AudioRecord): ByteArray? {
      val buffer = ByteArray(CHUNK_BYTES * PROBE_CHUNKS)
      var filled = 0
      while (filled < buffer.size) {
        val read = record.read(buffer, filled, buffer.size - filled)
        if (read <= 0) return null
        filled += read
      }
      return buffer.takeIf { !isSilence(it, it.size) }
    }

    /** Exact zeros throughout: not a quiet room, but a stream that is not being delivered. */
    fun isSilence(buffer: ByteArray, length: Int): Boolean =
        (0 until length).all { buffer[it] == 0.toByte() }

    private fun silenced(context: Context, record: AudioRecord): Boolean {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
      return context
          .getSystemService(AudioManager::class.java)
          .activeRecordingConfigurations
          .any { it.clientAudioSessionId == record.audioSessionId && it.isClientSilenced }
    }
  }

  @Volatile private var running = true

  /** Reads until [stop], handing over chunks. Blocks; call from its own thread. */
  fun pump(onChunk: (ByteArray, Int) -> Unit) {
    try {
      if (probed.isNotEmpty()) onChunk(probed, probed.size)
      val buffer = ByteArray(CHUNK_BYTES)
      while (running) {
        val read = record.read(buffer, 0, buffer.size)
        if (read <= 0) break
        if (running) onChunk(buffer, read)
      }
    } catch (t: Throwable) {
      AwaazLog.d("Capture ended: ${t.message}")
    } finally {
      runCatching { record.stop() }
      runCatching { record.release() }
    }
  }

  fun stop() {
    running = false
    // Unblocks a read in progress; the pump thread releases it.
    runCatching { record.stop() }
  }
}
