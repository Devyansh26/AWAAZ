package com.awaaz.app.screen

/**
 * A single reading of what is on the screen, as handed to the JS agent.
 *
 * Snapshots are immutable and identified by [snapshotId]. Every action the agent performs
 * names the snapshot it was planned against, so the native layer can reject taps aimed at
 * a screen that has already moved on (`STALE_SNAPSHOT`) instead of hitting whatever
 * happens to occupy that position now.
 */
data class ScreenSnapshot(
    /** Monotonic id for this reading, unique per process. */
    val snapshotId: Int,
    /** Package that owns the active window, e.g. `com.android.chrome`. */
    val packageName: String,
    /** Best available hint at the current screen's identity. */
    val activityHint: String,
    /** Wall-clock capture time in milliseconds. */
    val timestamp: Long,
    /** Wall-clock time of the last observed UI change before this reading. */
    val lastUiChangeAt: Long,
    /** The nodes the agent can see and act on. */
    val nodes: List<UiNode>,
    /** Nodes that passed the relevance filter, before the node budget was applied. */
    val relevantNodeCount: Int,
    /** Every node in the tree, including the structural wrappers that get collapsed. */
    val totalNodeCount: Int,
    /** True when the node budget forced nodes out of [nodes]. */
    val truncated: Boolean,
    /** True when content extends past the visible area, so scrolling may reveal more. */
    val scrollableHint: Boolean,
    /**
     * True when the window yielded essentially nothing readable — FLAG_SECURE screens,
     * games, Flutter/canvas apps. The agent falls back to a screenshot or asks the user.
     */
    val limited: Boolean,
) {
  /** Shape handed across the bridge; mirrored by `ScreenSnapshot` in `src/native/types.ts`. */
  fun toMap(): Map<String, Any?> =
      mapOf(
          "snapshotId" to snapshotId,
          "packageName" to packageName,
          "activityHint" to activityHint,
          "timestamp" to timestamp.toDouble(),
          "lastUiChangeAt" to lastUiChangeAt.toDouble(),
          "nodes" to nodes.map { it.toMap() },
          "relevantNodeCount" to relevantNodeCount,
          "totalNodeCount" to totalNodeCount,
          "truncated" to truncated,
          "scrollableHint" to scrollableHint,
          "limited" to limited,
      )
}
