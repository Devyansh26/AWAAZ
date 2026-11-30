package com.awaaz.app.screen

/**
 * Turns a raw accessibility tree into the compact node list the agent reasons over.
 *
 * Three jobs, in order:
 *  1. **Filter** — keep only nodes the agent could act on or read something from, and
 *     drop the structural wrappers in between, reparenting their children upward.
 *  2. **Budget** — a real screen can expose thousands of nodes and every one costs tokens,
 *     so when the list exceeds the cap the least useful nodes are dropped by priority
 *     (interactive and on-screen beats decorative and off-screen) while document order is
 *     preserved for what survives.
 *  3. **Redact** — password fields keep their shape but lose their content, here rather
 *     than only in the TypeScript policy, so no bug upstream can leak a password.
 *
 * Pure and Android-free: it walks [NodeSource], which the tests implement directly.
 */
object SnapshotBuilder {

  /** Default node budget. Enough for a dense screen, small enough to stay cheap. */
  const val DEFAULT_MAX_NODES = 150

  /** Labels longer than this are truncated; UI text past it is almost never meaningful. */
  const val DEFAULT_MAX_TEXT_LENGTH = 80

  /** Below this many relevant nodes a window counts as unreadable. */
  private const val LIMITED_NODE_THRESHOLD = 3

  /** Guard against pathological trees (deeply nested WebViews) blowing the stack. */
  private const val MAX_DEPTH = 60

  /** Hints that an editable field holds a secret even when the platform did not say so. */
  private val PASSWORD_HINTS = listOf("password", "passwd", "passcode", "pin", "otp")

  /** Tuning knobs, all overridable per call from `getSnapshot(options)`. */
  data class Options(
      val maxNodes: Int = DEFAULT_MAX_NODES,
      val maxTextLength: Int = DEFAULT_MAX_TEXT_LENGTH,
  )

  /**
   * Result of a walk: the serialised nodes, plus the live handles behind them in the same
   * order, so the caller can keep an `id -> handle` map for action dispatch.
   */
  data class Result(
      val nodes: List<UiNode>,
      val handles: List<NodeSource>,
      /** Nodes that were considered but dropped — the caller recycles these. */
      val discarded: List<NodeSource>,
      /** Every node visited, including structural wrappers. */
      val totalNodeCount: Int,
      /** Nodes that passed the relevance filter, before the budget was applied. */
      val relevantNodeCount: Int,
      /** True when the budget forced nodes out of the list. */
      val truncated: Boolean,
      /** True when content exists beyond the visible area and scrolling may reveal more. */
      val scrollableHint: Boolean,
      /** True when the window exposed essentially nothing readable. */
      val limited: Boolean,
  )

  /** One relevant node found during the walk, before the budget is applied. */
  private class Candidate(
      val source: NodeSource,
      val parent: Candidate?,
      val priority: Int,
      val onScreen: Boolean,
  ) {
      var kept: Boolean = true
      var id: Int = 0
  }

  /**
   * Walks [root] and produces the snapshot payload.
   *
   * @param screen bounds of the display, used to prioritise what the user can actually see
   */
  fun build(root: NodeSource, screen: Bounds, options: Options = Options()): Result {
    val candidates = ArrayList<Candidate>()
    val discarded = ArrayList<NodeSource>()
    var visited = 0
    var sawScrollable = false
    var sawOffScreen = false

    fun walk(node: NodeSource, parent: Candidate?, depth: Int) {
      visited++
      val relevant = isRelevant(node)
      var nextParent = parent
      if (relevant) {
        val onScreen = node.bounds.intersects(screen)
        val candidate = Candidate(node, parent, priorityOf(node, onScreen), onScreen)
        candidates.add(candidate)
        nextParent = candidate
        if (node.isScrollable) sawScrollable = true
        if (!node.bounds.within(screen)) sawOffScreen = true
      } else {
        // A structural wrapper: not worth a line of its own, and its children are
        // reparented to the nearest ancestor that was.
        discarded.add(node)
      }
      if (depth >= MAX_DEPTH) return
      for (index in 0 until node.childCount) {
        val child = node.child(index) ?: continue
        walk(child, nextParent, depth + 1)
      }
    }

    walk(root, null, 0)

    val relevantCount = candidates.size
    val truncated = relevantCount > options.maxNodes
    if (truncated) {
      applyBudget(candidates, options.maxNodes)
    }

    var nextId = 1
    val kept = ArrayList<Candidate>(minOf(relevantCount, options.maxNodes))
    for (candidate in candidates) {
      if (candidate.kept) {
        candidate.id = nextId++
        kept.add(candidate)
      } else {
        discarded.add(candidate.source)
      }
    }

    val nodes = kept.map { toUiNode(it, options.maxTextLength) }
    return Result(
        nodes = nodes,
        handles = kept.map { it.source },
        discarded = discarded,
        totalNodeCount = visited,
        relevantNodeCount = relevantCount,
        truncated = truncated,
        scrollableHint = sawScrollable && sawOffScreen,
        limited = relevantCount < LIMITED_NODE_THRESHOLD,
    )
  }

  /**
   * Keeps the [maxNodes] highest-priority candidates, breaking ties by document order so
   * the surviving list still reads top-to-bottom the way the screen does.
   */
  private fun applyBudget(candidates: List<Candidate>, maxNodes: Int) {
    candidates.asSequence()
        .withIndex()
        .sortedWith(compareByDescending<IndexedValue<Candidate>> { it.value.priority }
            .thenBy { it.index })
        .drop(maxNodes)
        .forEach { it.value.kept = false }
  }

  /**
   * A node is worth listing when the agent could act on it, or read something from it.
   * Invisible, disabled-and-silent and zero-size nodes never qualify.
   */
  private fun isRelevant(node: NodeSource): Boolean {
    if (!node.isVisibleToUser) return false
    if (node.bounds.isEmpty) return false
    val actionable =
        node.isClickable ||
            node.isLongClickable ||
            node.isEditable ||
            node.isScrollable ||
            node.isCheckable
    val readable =
        !node.text.isNullOrBlank() ||
            !node.contentDescription.isNullOrBlank() ||
            !node.hintText.isNullOrBlank()
    return actionable || readable
  }

  /**
   * How much this node is worth when the budget runs out.
   *
   * Things the agent can act on outrank things it can only read, and anything the user can
   * actually see outranks content scrolled off the edge of the screen.
   */
  private fun priorityOf(node: NodeSource, onScreen: Boolean): Int {
    var score =
        when {
          node.isEditable -> 100
          node.isClickable || node.isCheckable -> 90
          node.isLongClickable -> 70
          node.isScrollable -> 60
          !node.text.isNullOrBlank() -> 50
          !node.contentDescription.isNullOrBlank() -> 40
          else -> 20
        }
    if (onScreen) score += 100
    if (node.isFocused) score += 25
    // A labelled control is far more useful to the planner than an anonymous one.
    if (!node.text.isNullOrBlank() || !node.contentDescription.isNullOrBlank()) score += 10
    if (!node.isEnabled) score -= 30
    return score
  }

  private fun toUiNode(candidate: Candidate, maxTextLength: Int): UiNode {
    val node = candidate.source
    val password = isPasswordField(node)
    return UiNode(
        id = candidate.id,
        // Withheld rather than truncated: a password must never reach a prompt or a log.
        text = if (password) null else truncate(node.text, maxTextLength),
        desc = if (password) null else truncate(node.contentDescription, maxTextLength),
        hint = truncate(node.hintText, maxTextLength),
        viewId = shortViewId(node.viewIdResourceName),
        className = shortClassName(node.className),
        clickable = node.isClickable,
        longClickable = node.isLongClickable,
        editable = node.isEditable,
        scrollable = node.isScrollable,
        checkable = node.isCheckable,
        checked = node.isChecked,
        focused = node.isFocused,
        password = password,
        bounds = node.bounds,
        parentId = nearestKeptAncestorId(candidate),
    )
  }

  /**
   * Walks up past dropped ancestors so a surviving node still reports a real parent.
   */
  private fun nearestKeptAncestorId(candidate: Candidate): Int? {
    var parent = candidate.parent
    while (parent != null) {
      if (parent.kept) return parent.id
      parent = parent.parent
    }
    return null
  }

  /**
   * True when this field holds a secret.
   *
   * The platform flag is authoritative when set, but plenty of apps forget it, so an
   * editable field whose hint or resource id talks about passwords or PINs is treated the
   * same way. False positives here cost a little context; false negatives leak a password.
   */
  fun isPasswordField(node: NodeSource): Boolean {
    if (node.isPassword) return true
    if (!node.isEditable) return false
    val haystack =
        buildString {
              append(node.viewIdResourceName.orEmpty())
              append(' ')
              append(node.hintText.orEmpty())
              append(' ')
              append(node.contentDescription.orEmpty())
            }
            .lowercase()
    return PASSWORD_HINTS.any { haystack.contains(it) }
  }

  /** Trims whitespace, collapses newlines and caps length with an ellipsis. */
  fun truncate(value: String?, maxLength: Int): String? {
    val cleaned = value?.replace(Regex("\\s+"), " ")?.trim()
    if (cleaned.isNullOrEmpty()) return null
    return if (cleaned.length <= maxLength) cleaned else cleaned.take(maxLength - 1) + "…"
  }

  /** `com.android.chrome:id/search_box` becomes `search_box`. */
  fun shortViewId(viewIdResourceName: String?): String? =
      viewIdResourceName?.substringAfterLast('/')?.takeIf { it.isNotBlank() }

  /** `android.widget.EditText` becomes `EditText`. */
  fun shortClassName(className: String?): String? =
      className?.substringAfterLast('.')?.takeIf { it.isNotBlank() }
}
