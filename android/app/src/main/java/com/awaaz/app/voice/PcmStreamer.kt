package com.awaaz.app.voice

import android.content.Context
import android.util.Base64
import com.awaaz.app.bridge.AwaazEventBus
import kotlin.concurrent.thread

/** Streams microphone audio to JavaScript, for engines that speak their own protocol. */
class PcmStreamer(private val context: Context) {

  private var capture: AudioCapture? = null
  private var current = 0

  @Synchronized
  fun start(session: Int, inCall: Boolean) {
    stop()
    current = session
    thread(name = "awaaz-pcm") {
      val opened = AudioCapture.open(context, inCall)
      if (opened == null) {
        AwaazEventBus.emit(
            AwaazEventBus.EVENT_AUDIO_ERROR,
            mapOf("session" to session, "code" to if (inCall) "CALL_SILENT" else "AUDIO"))
        return@thread
      }
      val wanted = synchronized(this) { (current == session).also { if (it) capture = opened } }
      if (!wanted) opened.stop()
      opened.pump { bytes, length ->
        if (current == session) {
          AwaazEventBus.emit(
              AwaazEventBus.EVENT_AUDIO_CHUNK,
              mapOf(
                  "session" to session,
                  "data" to Base64.encodeToString(bytes, 0, length, Base64.NO_WRAP)))
        }
      }
    }
  }

  @Synchronized
  fun stop(session: Int? = null) {
    if (session != null && session != current) return
    current = 0
    capture?.stop()
    capture = null
  }
}
