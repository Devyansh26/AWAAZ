package com.awaaz.app.actions

/** An installed, launchable app. */
data class InstalledApp(val label: String, val packageName: String)

/**
 * Matches a spoken app name to an installed package.
 *
 * The agent names apps the way a person does — "WhatsApp", "whatsapp", "Chrome", "the
 * calculator", "Uber" — and the label on the device may differ in case, spacing or
 * decoration ("Google Chrome", "Phone by Google"). This scores every installed app against
 * what was asked for and takes the best, with a floor so a bad guess fails honestly
 * instead of launching something random.
 *
 * Pure and dependency-free so the matching rules can be unit tested.
 */
object AppMatcher {

  /** Below this score, a match is a coincidence rather than an answer. */
  private const val MIN_SCORE = 50

  /** How many near misses to offer back when nothing clears the bar. */
  private const val SUGGESTION_COUNT = 5

  /**
   * Common spoken names that do not resemble the installed label.
   *
   * Deliberately short: this is a fallback for the few cases where scoring genuinely
   * cannot help, not a catalogue of apps.
   */
  private val ALIASES: Map<String, List<String>> =
      mapOf(
          "chrome" to listOf("google chrome", "chrome browser"),
          "browser" to listOf("chrome", "firefox", "edge", "opera", "samsung internet"),
          "whatsapp" to listOf("whats app", "wa"),
          "messages" to listOf("sms", "texting", "message", "google messages"),
          "phone" to listOf("dialer", "call", "phone by google"),
          "settings" to listOf("setting", "system settings"),
          "calculator" to listOf("calc"),
          "youtube" to listOf("yt"),
          "maps" to listOf("google maps", "map", "navigation"),
          "gmail" to listOf("mail", "email"),
          "camera" to listOf("cam"),
          "photos" to listOf("gallery", "google photos"),
          "chatgpt" to listOf("chat gpt", "gpt", "openai"),
          "uber" to listOf("uber cabs"),
          "ola" to listOf("ola cabs"),
          "rapido" to listOf("rapido bike"),
      )

  /** The best match for [query], or null when nothing is close enough. */
  fun match(query: String, apps: List<InstalledApp>): InstalledApp? {
    val scored = scoreAll(query, apps)
    val best = scored.firstOrNull() ?: return null
    return if (best.second >= MIN_SCORE) best.first else null
  }

  /** Near misses to show the user when [match] found nothing, best first. */
  fun suggestions(query: String, apps: List<InstalledApp>): List<InstalledApp> =
      scoreAll(query, apps).take(SUGGESTION_COUNT).map { it.first }

  private fun scoreAll(query: String, apps: List<InstalledApp>): List<Pair<InstalledApp, Int>> {
    val needle = normalise(query)
    if (needle.isEmpty()) return emptyList()
    return apps
        .map { it to score(needle, it) }
        .filter { it.second > 0 }
        // Ties break towards the shorter label: "Chrome" should beat "Chrome Beta".
        .sortedWith(compareByDescending<Pair<InstalledApp, Int>> { it.second }
            .thenBy { it.first.label.length })
  }

  /**
   * Channel and edition qualifiers.
   *
   * "Chrome" never means "Chrome Beta". When the label carries one of these and the query
   * does not, the match is penalised hard so the mainline app wins — but asking for
   * "chrome beta" explicitly still works, because the penalty only applies when the query
   * is silent about it.
   */
  private val VARIANT_WORDS =
      setOf("beta", "dev", "canary", "alpha", "preview", "test", "debug", "lite", "go")

  private fun score(needle: String, app: InstalledApp): Int {
    val label = normalise(app.label)
    val packageName = app.packageName.lowercase()
    val words = label.split(' ').filter { it.isNotBlank() }

    val base = baseScore(needle, label, words, packageName)
    if (base <= 0) return 0

    val needleWords = needle.split(' ').toSet()
    val unaskedVariant = words.any { it in VARIANT_WORDS && it !in needleWords }
    return if (unaskedVariant) base - 40 else base
  }

  private fun baseScore(
      needle: String,
      label: String,
      words: List<String>,
      packageName: String,
  ): Int {
    // An exact package name is unambiguous — the agent sometimes has one from a snapshot.
    if (packageName == needle || normalise(packageName) == needle) return 200
    if (label == needle) return 150

    // A whole word of the label beats any partial match: "chrome" should find
    // "Google Chrome" ahead of anything that merely starts with those letters.
    if (words.any { it == needle }) return 120

    if (label.startsWith(needle)) return 110 - (label.length - needle.length).coerceAtMost(40)
    if (label.contains(needle)) return 90 - (label.length - needle.length).coerceAtMost(40)
    if (words.any { it.startsWith(needle) }) return 80

    // The query may be the longer form: "google chrome" asked, "Chrome" installed.
    val needleWords = needle.split(' ').filter { it.isNotBlank() }
    if (needleWords.size > 1 && needleWords.any { it == label }) return 100

    aliasScore(needle, label, words)?.let {
      return it
    }

    // Last resort: the package's own last segment, e.g. `com.whatsapp` -> `whatsapp`.
    val packageTail = packageName.substringAfterLast('.')
    if (packageTail == needle) return 100
    if (packageTail.contains(needle) && needle.length >= 4) return 60

    return 0
  }

  /** Scores the hand-written aliases, in either direction. */
  private fun aliasScore(needle: String, label: String, labelWords: List<String>): Int? {
    ALIASES[needle]?.let { alternatives ->
      if (alternatives.any { label == it || label.contains(it) }) return 105
    }
    for ((canonical, alternatives) in ALIASES) {
      if (needle in alternatives) {
        if (label == canonical || labelWords.contains(canonical)) return 105
        if (label.contains(canonical)) return 85
      }
    }
    return null
  }

  /** Lowercase, strip punctuation, collapse whitespace. */
  private fun normalise(value: String): String =
      value.lowercase().replace(Regex("[^a-z0-9 ]"), " ").replace(Regex("\\s+"), " ").trim()
}
