package com.awaaz.app.util

import android.util.Log

/**
 * Logging for the native layer with secret redaction.
 *
 * Awaaz holds an LLM API key on the device; nothing that passes through here may leak it.
 * Anything that looks like a bearer token, an `api-key` header value or a long opaque
 * key-ish string is replaced before it reaches logcat.
 */
object AwaazLog {

  const val TAG: String = "Awaaz"

  private val SECRET_PATTERNS =
      listOf(
          Regex("""(?i)(bearer\s+)[A-Za-z0-9._\-]{8,}"""),
          Regex("""(?i)(api[-_]?key["'\s:=]+)[A-Za-z0-9._\-]{8,}"""),
          Regex("""(?i)(authorization["'\s:=]+)[A-Za-z0-9._\-]{8,}"""),
          // Bare Azure/OpenAI-shaped keys: long runs of key alphabet with no spaces.
          Regex("""\b[A-Za-z0-9]{32,}\b"""),
      )

  /** Replaces anything secret-shaped in [message] with `***`. */
  fun redact(message: String): String {
    var out = message
    for (pattern in SECRET_PATTERNS) {
      out =
          pattern.replace(out) { match ->
            val prefix = if (match.groupValues.size > 1) match.groupValues[1] else ""
            "$prefix***"
          }
    }
    return out
  }

  fun d(message: String) = Log.d(TAG, redact(message))

  fun i(message: String) = Log.i(TAG, redact(message))

  fun w(message: String, throwable: Throwable? = null) =
      if (throwable == null) Log.w(TAG, redact(message)) else Log.w(TAG, redact(message), throwable)

  fun e(message: String, throwable: Throwable? = null) =
      if (throwable == null) Log.e(TAG, redact(message)) else Log.e(TAG, redact(message), throwable)
}
