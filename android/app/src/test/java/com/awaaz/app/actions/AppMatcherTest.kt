package com.awaaz.app.actions

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * App matching is where a spoken instruction first meets the device.
 *
 * Getting it wrong is worse than failing: launching the wrong app sends the agent off to
 * operate something the user never asked for, so a weak match must come back empty with
 * suggestions rather than guess.
 */
class AppMatcherTest {

  private val installed =
      listOf(
          InstalledApp("Google Chrome", "com.android.chrome"),
          InstalledApp("WhatsApp", "com.whatsapp"),
          InstalledApp("YouTube", "com.google.android.youtube"),
          InstalledApp("Settings", "com.android.settings"),
          InstalledApp("Calculator", "com.google.android.calculator"),
          InstalledApp("ChatGPT", "com.openai.chatgpt"),
          InstalledApp("Uber", "com.ubercab"),
          InstalledApp("Gmail", "com.google.android.gm"),
          InstalledApp("Phone by Google", "com.google.android.dialer"),
      )

  private fun match(query: String) = AppMatcher.match(query, installed)?.packageName

  @Test
  fun `matches an exact label regardless of case`() {
    assertEquals("com.whatsapp", match("WhatsApp"))
    assertEquals("com.whatsapp", match("whatsapp"))
    assertEquals("com.whatsapp", match("WHATSAPP"))
  }

  @Test
  fun `matches a single word of a longer label`() {
    assertEquals("com.android.chrome", match("chrome"))
    assertEquals("com.google.android.dialer", match("phone"))
  }

  @Test
  fun `matches when the query is longer than the label`() {
    assertEquals("com.android.chrome", match("google chrome"))
  }

  @Test
  fun `ignores punctuation and spacing the way speech produces it`() {
    assertEquals("com.openai.chatgpt", match("chat gpt"))
    assertEquals("com.openai.chatgpt", match("Chat-GPT"))
    assertEquals("com.whatsapp", match("whats app"))
  }

  @Test
  fun `accepts a package name directly`() {
    assertEquals("com.ubercab", match("com.ubercab"))
  }

  @Test
  fun `falls back to the package tail when the label differs`() {
    assertEquals("com.google.android.gm", match("gmail"))
  }

  @Test
  fun `resolves common aliases`() {
    assertEquals("com.android.chrome", match("browser"))
    assertEquals("com.google.android.calculator", match("calc"))
  }

  @Test
  fun `returns nothing for an app that is not installed`() {
    assertNull(match("Ola"))
    assertNull(match("Swiggy"))
  }

  @Test
  fun `returns nothing rather than guessing from a single letter`() {
    assertNull(match("x"))
    assertNull(match(""))
  }

  @Test
  fun `offers the closest labels when nothing matches`() {
    val suggestions = AppMatcher.suggestions("chrom", installed)

    assertTrue(suggestions.isNotEmpty())
    assertEquals("Google Chrome", suggestions.first().label)
  }

  @Test
  fun `prefers the shorter label when two apps tie`() {
    val withBeta = installed + InstalledApp("Chrome Beta", "com.chrome.beta")

    assertEquals("com.android.chrome", AppMatcher.match("chrome", withBeta)?.packageName)
  }

  @Test
  fun `a variant channel never wins a bare app name`() {
    val withVariants =
        installed +
            listOf(
                InstalledApp("Chrome Beta", "com.chrome.beta"),
                InstalledApp("Chrome Canary", "com.chrome.canary"),
            )

    assertEquals("com.android.chrome", AppMatcher.match("chrome", withVariants)?.packageName)
  }

  @Test
  fun `but asking for the variant explicitly still finds it`() {
    val withVariants = installed + InstalledApp("Chrome Beta", "com.chrome.beta")

    assertEquals("com.chrome.beta", AppMatcher.match("chrome beta", withVariants)?.packageName)
  }

  @Test
  fun `handles an empty device without crashing`() {
    assertNull(AppMatcher.match("chrome", emptyList()))
    assertTrue(AppMatcher.suggestions("chrome", emptyList()).isEmpty())
  }
}
