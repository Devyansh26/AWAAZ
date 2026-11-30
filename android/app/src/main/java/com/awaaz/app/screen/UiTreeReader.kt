package com.awaaz.app.screen

import android.view.accessibility.AccessibilityNodeInfo
import com.awaaz.app.service.AwaazAccessibilityService
import com.awaaz.app.util.AwaazLog
import java.util.concurrent.atomic.AtomicInteger

/**
 * Reads the live accessibility tree and hands out [ScreenSnapshot]s.
 *
 * This object is the boundary that keeps `AccessibilityNodeInfo` inside Kotlin. The agent
 * receives small integers; the handles behind them stay in [currentHandles], scoped to one
 * snapshot. When a newer snapshot is taken the old handles are released, so an action
 * planned against a screen that has since changed resolves to nothing and is reported as
 * `STALE_SNAPSHOT` rather than tapping whatever moved into that position.
 *
 * The filtering and serialisation rules live in [SnapshotBuilder], which is Android-free
 * and unit-tested; this class only deals with the platform and with handle lifetime.
 */
object UiTreeReader {

  private val nextSnapshotId = AtomicInteger(1)

  private val lock = Any()

  /** Id of the snapshot whose handles are currently resolvable. */
  private var currentSnapshotId: Int = 0

  /** `nodeId -> live handle` for [currentSnapshotId] only. */
  private var currentHandles: Map<Int, AccessibilityNodeInfo> = emptyMap()

  /** Why a snapshot could not be taken. */
  enum class Failure {
    /** Awaaz's accessibility service is not bound. */
    NO_SERVICE,
  }

  /** Either a snapshot or the reason there isn't one. */
  sealed interface Outcome {
    data class Success(val snapshot: ScreenSnapshot) : Outcome

    data class Failed(val reason: Failure) : Outcome
  }

  /**
   * Reads the active window.
   *
   * A window with no root — which happens on secure screens and mid-transition — still
   * produces a snapshot, marked `limited`, so the agent can react rather than retry blind.
   */
  fun capture(options: SnapshotBuilder.Options = SnapshotBuilder.Options()): Outcome {
    val service = AwaazAccessibilityService.instance.value
    if (service == null) {
      AwaazLog.w("getSnapshot called with no accessibility service bound")
      return Outcome.Failed(Failure.NO_SERVICE)
    }

    val snapshotId = nextSnapshotId.getAndIncrement()
    val root = service.rootInActiveWindow
    if (root == null) {
      releaseHandles()
      return Outcome.Success(emptySnapshot(snapshotId))
    }

    val source = AccessibilityNodeSource(root)
    val result = SnapshotBuilder.build(source, service.screenBounds(), options)

    storeHandles(snapshotId, result)

    val snapshot =
        ScreenSnapshot(
            snapshotId = snapshotId,
            packageName = source.packageName.orEmpty(),
            activityHint = activityHintOf(service, source),
            timestamp = System.currentTimeMillis(),
            lastUiChangeAt = AwaazAccessibilityService.lastUiChangeAtMs,
            nodes = result.nodes,
            relevantNodeCount = result.relevantNodeCount,
            totalNodeCount = result.totalNodeCount,
            truncated = result.truncated,
            scrollableHint = result.scrollableHint,
            limited = result.limited,
        )
    AwaazLog.d(
        "snapshot $snapshotId ${snapshot.packageName} " +
            "${result.nodes.size}/${result.relevantNodeCount} nodes of ${result.totalNodeCount}")
    return Outcome.Success(snapshot)
  }

  /**
   * Resolves a node id from [snapshotId] to its live handle.
   *
   * Returns null when the snapshot has been superseded or the id is unknown — the caller
   * turns that into `STALE_SNAPSHOT`. Used by the action executor from Milestone 3.
   */
  fun resolve(snapshotId: Int, nodeId: Int): AccessibilityNodeInfo? =
      synchronized(lock) {
        if (snapshotId != currentSnapshotId) null else currentHandles[nodeId]
      }

  /** True when [snapshotId] is the most recent reading and its handles are still live. */
  fun isCurrent(snapshotId: Int): Boolean =
      synchronized(lock) { snapshotId == currentSnapshotId }

  /** Drops the current handles, e.g. when the service disconnects. */
  fun releaseHandles() {
    synchronized(lock) {
      currentHandles.values.forEach { recycleQuietly(it) }
      currentHandles = emptyMap()
      currentSnapshotId = 0
    }
  }

  private fun storeHandles(snapshotId: Int, result: SnapshotBuilder.Result) {
    val handles = LinkedHashMap<Int, AccessibilityNodeInfo>(result.nodes.size)
    result.nodes.forEachIndexed { index, node ->
      val source = result.handles.getOrNull(index)
      if (source is AccessibilityNodeSource) {
        handles[node.id] = source.node
      }
    }
    synchronized(lock) {
      // Release the previous reading before adopting this one; the agent only ever acts
      // against the newest snapshot.
      currentHandles.values.forEach { recycleQuietly(it) }
      currentHandles = handles
      currentSnapshotId = snapshotId
    }
    // Nodes that did not make the cut are released immediately.
    result.discarded.forEach { it.recycle() }
  }

  private fun recycleQuietly(node: AccessibilityNodeInfo) {
    @Suppress("DEPRECATION") runCatching { node.recycle() }
  }

  /**
   * Best-effort screen identity. The real activity name is not exposed to accessibility
   * services, so the window title — or failing that the root's view id or class — is the
   * closest usable hint for the planner.
   */
  private fun activityHintOf(
      service: AwaazAccessibilityService,
      root: AccessibilityNodeSource,
  ): String {
    service.activeWindowTitle()?.takeIf { it.isNotBlank() }?.let {
      return it
    }
    SnapshotBuilder.shortViewId(root.viewIdResourceName)?.let {
      return it
    }
    return SnapshotBuilder.shortClassName(root.className).orEmpty()
  }

  private fun emptySnapshot(snapshotId: Int) =
      ScreenSnapshot(
          snapshotId = snapshotId,
          packageName = "",
          activityHint = "",
          timestamp = System.currentTimeMillis(),
          lastUiChangeAt = AwaazAccessibilityService.lastUiChangeAtMs,
          nodes = emptyList(),
          relevantNodeCount = 0,
          totalNodeCount = 0,
          truncated = false,
          scrollableHint = false,
          limited = true,
      )
}
