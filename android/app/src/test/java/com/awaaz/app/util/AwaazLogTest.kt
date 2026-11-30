package com.awaaz.app.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * [AwaazLog] redaction is a security control, not a convenience: the native layer logs
 * bridge activity while an agent run is being debugged, and Awaaz holds an LLM API key.
 *
 * Mirrors `__tests__/logger.test.ts`, which covers the JS half of the same rule.
 */
class AwaazLogTest {

  @Test
  fun `redacts bearer tokens but keeps the surrounding text`() {
    val line = "POST /chat/completions Authorization: Bearer sk-abc123def456ghi789"

    val out = AwaazLog.redact(line)

    assertFalse(out.contains("sk-abc123def456ghi789"))
    assertTrue(out.contains("/chat/completions"))
  }

  @Test
  fun `redacts api-key header values in either quoting style`() {
    val secret = "9f8e7d6c5b4a39281706"

    assertFalse(AwaazLog.redact("""{"api-key": "$secret"}""").contains(secret))
    assertFalse(AwaazLog.redact("api_key='$secret'").contains(secret))
  }

  @Test
  fun `redacts bare key-shaped strings`() {
    val key = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6"

    assertFalse(AwaazLog.redact("using $key for Azure").contains(key))
  }

  @Test
  fun `leaves ordinary bridge logs readable`() {
    val line = "getSnapshot: com.android.chrome 42 relevant / 180 total nodes"

    assertEquals(line, AwaazLog.redact(line))
  }

  @Test
  fun `leaves short identifiers alone`() {
    val line = "snapshotId=1042 package=com.whatsapp action=click node=12"

    assertEquals(line, AwaazLog.redact(line))
  }
}
