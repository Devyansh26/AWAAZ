package com.awaaz.app.actions

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import com.awaaz.app.actions.ActionResult.ErrorType
import com.awaaz.app.overlay.OverlayController
import com.awaaz.app.screen.AccessibilityNodeSource
import com.awaaz.app.screen.Bounds
import com.awaaz.app.screen.SnapshotBuilder
import com.awaaz.app.screen.UiTreeReader
import com.awaaz.app.service.AwaazAccessibilityService
import com.awaaz.app.util.AwaazLog
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Awaaz's hands.
 *
 * Every action the agent can take on another app goes through here. Three rules shape the
 * implementation:
 *
 *  - **Nothing throws.** Every path returns an [ActionResult] the agent can reason about.
 *  - **Actions name the snapshot they were planned against.** If the screen has moved on,
 *    the action is refused as `STALE_SNAPSHOT` rather than landing on whatever has since
 *    slid into that position.
 *  - **Each action has a fallback.** Apps lie about their own nodes constantly: a
 *    "button" that is not clickable, a text field that ignores `ACTION_SET_TEXT`. When the
 *    accessibility API route fails, a gesture or the clipboard usually works.
 */
object ActionExecutor {

  /** Gesture timings that feel like a person rather than a machine. */
  private const val TAP_DURATION_MS = 60L
  private const val SWIPE_DURATION_MS = 300L

  // --- Apps --------------------------------------------------------------------

  /**
   * Launches the app [nameOrPackage] names.
   *
   * Matching is fuzzy and case-insensitive because the agent names apps the way a person
   * speaks them. When nothing matches, the error carries the closest labels so the agent
   * can tell the user what *is* installed rather than failing blankly.
   */
  suspend fun openApp(context: Context, nameOrPackage: String): ActionResult {
    val apps = installedApps(context)
    if (apps.isEmpty()) {
      return ActionResult.fail(
          ErrorType.INTERNAL,
          "Could not read the list of installed apps.",
      )
    }
    val match = AppMatcher.match(nameOrPackage, apps)
    if (match == null) {
      val suggestions = AppMatcher.suggestions(nameOrPackage, apps)
      val names = suggestions.joinToString(", ") { it.label }
      return ActionResult.fail(
          ErrorType.APP_NOT_FOUND,
          if (suggestions.isEmpty()) {
            "No installed app matches \"$nameOrPackage\"."
          } else {
            "No installed app matches \"$nameOrPackage\". Closest: $names."
          },
          mapOf("candidates" to suggestions.map { it.label }),
      )
    }

    val intent =
        context.packageManager.getLaunchIntentForPackage(match.packageName)
            ?: return ActionResult.fail(
                ErrorType.APP_NOT_FOUND,
                "${match.label} is installed but has no launcher screen.",
            )
    return try {
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
      context.startActivity(intent)
      // The agent waits for the app itself, by watching which one is in front.
      ActionResult.ok(
          "Opened ${match.label}.",
          mapOf("packageName" to match.packageName, "label" to match.label),
      )
    } catch (t: Throwable) {
      AwaazLog.w("Could not launch ${match.packageName}", t)
      ActionResult.fail(ErrorType.INTERNAL, "Could not open ${match.label}: ${t.message}")
    }
  }

  /** Every launchable app on the device, as the matcher wants them. */
  fun installedApps(context: Context): List<InstalledApp> =
      runCatching {
            val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            context.packageManager.queryIntentActivities(intent, 0).mapNotNull { resolved ->
              val packageName = resolved.activityInfo?.packageName ?: return@mapNotNull null
              val label = resolved.loadLabel(context.packageManager)?.toString() ?: packageName
              InstalledApp(label, packageName)
            }
          }
          .onFailure { AwaazLog.w("Could not query installed apps", it) }
          .getOrDefault(emptyList())
          .distinctBy { it.packageName }

  // --- Node actions ------------------------------------------------------------

  /**
   * Taps the node.
   *
   * Many apps mark the label clickable rather than the row, or neither, so this walks up
   * to the nearest clickable ancestor and finally falls back to a gesture at the node's
   * centre — which works regardless of what the app claims.
   */
  suspend fun click(snapshotId: Int, nodeId: Int): ActionResult =
      withNode(snapshotId, nodeId) { node ->
        val target = nearestActionable(node) { it.isClickable }
        if (target != null && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
          return@withNode ActionResult.ok("Clicked node $nodeId.")
        }
        val bounds = AccessibilityNodeSource(node).bounds
        if (bounds.isEmpty) {
          return@withNode ActionResult.fail(
              ErrorType.NOT_ACTIONABLE,
              "Node $nodeId has no clickable ancestor and no area to tap.",
          )
        }
        if (tapAt(bounds.centerX.toFloat(), bounds.centerY.toFloat())) {
          ActionResult.ok("Tapped node $nodeId at its centre (no clickable ancestor).")
        } else {
          ActionResult.fail(ErrorType.NOT_ACTIONABLE, "Could not click node $nodeId.")
        }
      }

  /** Long-presses the node, falling back to a long gesture at its centre. */
  suspend fun longClick(snapshotId: Int, nodeId: Int): ActionResult =
      withNode(snapshotId, nodeId) { node ->
        val target = nearestActionable(node) { it.isLongClickable }
        if (target != null && target.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK)) {
          return@withNode ActionResult.ok("Long-pressed node $nodeId.")
        }
        val bounds = AccessibilityNodeSource(node).bounds
        if (!bounds.isEmpty &&
            dispatchGesture(
                strokePath(bounds.centerX.toFloat(), bounds.centerY.toFloat()),
                durationMs = 650L,
            )) {
          ActionResult.ok("Long-pressed node $nodeId by gesture.")
        } else {
          ActionResult.fail(ErrorType.NOT_ACTIONABLE, "Could not long-press node $nodeId.")
        }
      }

  /**
   * Types [text] into the node, optionally submitting afterwards.
   *
   * Refuses password fields outright — this is the native half of that rule, deliberately
   * independent of the TypeScript policy, so no bug upstream can get a password typed.
   */
  suspend fun typeText(
      context: Context,
      snapshotId: Int,
      nodeId: Int,
      text: String,
      submit: Boolean,
  ): ActionResult =
      withNode(snapshotId, nodeId) { node ->
        if (SnapshotBuilder.isPasswordField(AccessibilityNodeSource(node))) {
          return@withNode ActionResult.fail(
              ErrorType.PASSWORD_FIELD,
              "Awaaz does not type into password fields. Ask the user to fill it in.",
          )
        }
        val target =
            nearestActionable(node) { it.isEditable }
                ?: return@withNode ActionResult.fail(
                    ErrorType.NOT_ACTIONABLE,
                    "Node $nodeId is not a text field.",
                )

        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val arguments =
            Bundle().apply {
              putCharSequence(
                  AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
            }
        var typed = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)

        if (!typed) {
          // Some editors (notably WebViews and custom IMEs) ignore ACTION_SET_TEXT but
          // accept a paste.
          typed = pasteInto(context, target, text)
        }
        if (!typed) {
          return@withNode ActionResult.fail(
              ErrorType.NOT_ACTIONABLE,
              "Could not enter text into node $nodeId.",
          )
        }

        if (submit) {
          val submitted = submitFrom(target)
          return@withNode ActionResult.ok(
              if (submitted) "Typed and submitted." else "Typed, but could not submit.",
          )
        }
        ActionResult.ok("Typed into node $nodeId.")
      }

  /** Pastes via the clipboard, for editors that ignore `ACTION_SET_TEXT`. */
  private fun pasteInto(
      context: Context,
      target: AccessibilityNodeInfo,
      text: String,
  ): Boolean =
      runCatching {
            val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return false
            clipboard.setPrimaryClip(ClipData.newPlainText("awaaz", text))
            target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            // Select everything first so the paste replaces rather than appends.
            target.performAction(
                AccessibilityNodeInfo.ACTION_SET_SELECTION,
                Bundle().apply {
                  putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 0)
                  putInt(
                      AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT,
                      target.text?.length ?: 0)
                })
            target.performAction(AccessibilityNodeInfo.ACTION_PASTE)
          }
          .getOrDefault(false)

  /** Sends the IME action (Search/Go/Send) that submits the field. */
  private fun submitFrom(target: AccessibilityNodeInfo): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      if (target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)) {
        return true
      }
    }
    // Older devices: the click action on a focused search field usually submits it.
    return target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
  }

  // --- Scrolling and gestures ---------------------------------------------------

  /** Which way to move the content. */
  enum class ScrollDirection {
    FORWARD,
    BACKWARD,
  }

  /**
   * Scrolls the most promising scrollable region.
   *
   * "Most promising" means the largest scrollable area on screen, which is almost always
   * the main list. Falls back to a swipe when the node refuses the scroll action.
   */
  suspend fun scroll(direction: ScrollDirection): ActionResult {
    val service =
        AwaazAccessibilityService.instance.value
            ?: return noService()
    val root =
        service.appRoot()
            ?: return ActionResult.fail(ErrorType.NODE_DETACHED, "No window to scroll.")

    val scrollable = findLargestScrollable(root, service.screenBounds())
    val action =
        if (direction == ScrollDirection.FORWARD) {
          AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
        } else {
          AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
        }
    if (scrollable != null && scrollable.performAction(action)) {
      waitForUiChange(600L)
      return ActionResult.ok("Scrolled ${direction.name.lowercase()}.")
    }

    // Nothing declared itself scrollable, or it refused: swipe the middle of the screen.
    val screen = service.screenBounds()
    val x = screen.centerX.toFloat()
    val from = if (direction == ScrollDirection.FORWARD) screen.height * 0.72f else screen.height * 0.3f
    val to = if (direction == ScrollDirection.FORWARD) screen.height * 0.3f else screen.height * 0.72f
    return if (swipe(x, from, x, to, SWIPE_DURATION_MS).success) {
      ActionResult.ok("Swiped to scroll ${direction.name.lowercase()}.")
    } else {
      ActionResult.fail(ErrorType.GESTURE_FAILED, "Could not scroll this screen.")
    }
  }

  /** Drags from one point to another. */
  suspend fun swipe(
      x1: Float,
      y1: Float,
      x2: Float,
      y2: Float,
      durationMs: Long = SWIPE_DURATION_MS,
  ): ActionResult {
    val path = Path().apply {
      moveTo(x1, y1)
      lineTo(x2, y2)
    }
    return if (dispatchGesture(path, durationMs)) {
      waitForUiChange(600L)
      ActionResult.ok("Swiped.")
    } else {
      ActionResult.fail(ErrorType.GESTURE_FAILED, "The swipe was not delivered.")
    }
  }

  /** Taps an absolute screen coordinate. Last resort when no node will do. */
  suspend fun tapXY(x: Float, y: Float): ActionResult =
      if (tapAt(x, y)) {
        ActionResult.ok("Tapped ($x, $y).")
      } else {
        ActionResult.fail(ErrorType.GESTURE_FAILED, "The tap was not delivered.")
      }

  private suspend fun tapAt(x: Float, y: Float): Boolean =
      dispatchGesture(strokePath(x, y), TAP_DURATION_MS)

  private fun strokePath(x: Float, y: Float) = Path().apply { moveTo(x, y) }

  /**
   * Dispatches a gesture and waits for the system's verdict.
   *
   * `dispatchGesture` returning true only means the gesture was accepted for dispatch, so
   * this suspends until the completion callback says it actually landed.
   */
  private suspend fun dispatchGesture(path: Path, durationMs: Long): Boolean {
    val service = AwaazAccessibilityService.instance.value ?: return false
    val gesture =
        GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, durationMs))
            .build()
    val overlay = OverlayController.get(service)
    withContext(Dispatchers.Main) { overlay.setTouchable(false) }
    // The window change has to reach the input dispatcher before the gesture does.
    delay(50L)
    val landed = withTimeoutOrNull(durationMs + 2_000L) {
      suspendCancellableCoroutine { continuation ->
        val callback =
            object : AccessibilityService.GestureResultCallback() {
              override fun onCompleted(description: GestureDescription?) {
                if (continuation.isActive) continuation.resume(true)
              }

              override fun onCancelled(description: GestureDescription?) {
                if (continuation.isActive) continuation.resume(false)
              }
            }
        if (!service.dispatchGesture(gesture, callback, null)) {
          if (continuation.isActive) continuation.resume(false)
        }
      }
    } ?: false
    withContext(Dispatchers.Main) { overlay.setTouchable(true) }
    return landed
  }

  // --- Global actions -----------------------------------------------------------

  /** Back, Home, Recents and the notification shade. */
  suspend fun globalAction(action: Int, label: String): ActionResult {
    val service = AwaazAccessibilityService.instance.value ?: return noService()
    return if (service.performGlobalAction(action)) {
      waitForUiChange(800L)
      ActionResult.ok("$label.")
    } else {
      ActionResult.fail(ErrorType.INTERNAL, "The system refused $label.")
    }
  }

  // --- Waiting ------------------------------------------------------------------

  /**
   * Waits until the screen stops changing, or [timeoutMs] passes.
   *
   * Driven by accessibility events rather than a blind sleep, so the agent moves on the
   * moment an app settles instead of always paying the worst case.
   *
   * @return true when a change was observed
   */
  suspend fun waitForUiChange(timeoutMs: Long): Boolean {
    val before = AwaazAccessibilityService.lastUiChangeAtMs
    val changed =
        withTimeoutOrNull(timeoutMs) {
          AwaazAccessibilityService.uiChanges.first { it > before }
          true
        } ?: false
    if (changed) {
      // Let the burst of changes that follows a transition settle before reading.
      settle()
    }
    return changed
  }

  /**
   * Waits for the result of something done at [sinceMs], then for the screen to go quiet.
   *
   * Returns at once when the change has already come and gone. Waiting for a *new* change
   * there, as [waitForUiChange] does, costs its full timeout on every settled screen.
   */
  suspend fun awaitSettled(sinceMs: Long, changeMs: Long, quietMs: Long, maxMs: Long) {
    if (AwaazAccessibilityService.lastUiChangeAtMs <= sinceMs) {
      withTimeoutOrNull(changeMs) {
        AwaazAccessibilityService.uiChanges.first { it > sinceMs }
      } ?: return
    }
    withTimeoutOrNull(maxMs) {
      while (true) {
        val quietFor =
            System.currentTimeMillis() - AwaazAccessibilityService.lastUiChangeAtMs
        if (quietFor >= quietMs) return@withTimeoutOrNull
        delay(quietMs - quietFor)
      }
    }
  }

  /** Waits for a short quiet period after the last observed change. */
  private suspend fun settle(quietMs: Long = 250L, maxMs: Long = 1_500L) {
    withTimeoutOrNull(maxMs) {
      var last = AwaazAccessibilityService.lastUiChangeAtMs
      while (true) {
        val quiet =
            withTimeoutOrNull(quietMs) {
              AwaazAccessibilityService.uiChanges.first { it > last }
            }
        if (quiet == null) return@withTimeoutOrNull
        last = quiet
      }
    }
  }

  // --- Helpers ------------------------------------------------------------------

  /** Resolves the node, running [block] with it, or explains why it could not. */
  private suspend inline fun withNode(
      snapshotId: Int,
      nodeId: Int,
      block: (AccessibilityNodeInfo) -> ActionResult,
  ): ActionResult {
    if (AwaazAccessibilityService.instance.value == null) return noService()
    if (!UiTreeReader.isCurrent(snapshotId)) {
      return ActionResult.fail(
          ErrorType.STALE_SNAPSHOT,
          "Snapshot $snapshotId is out of date — the screen has changed. Read it again.",
      )
    }
    val node =
        UiTreeReader.resolve(snapshotId, nodeId)
            ?: return ActionResult.fail(
                ErrorType.NODE_NOT_FOUND,
                "Node $nodeId is not in snapshot $snapshotId.",
            )
    if (!node.refresh()) {
      return ActionResult.fail(
          ErrorType.NODE_DETACHED,
          "Node $nodeId has left the screen. Read the screen again.",
      )
    }
    return try {
      block(node)
    } catch (t: Throwable) {
      AwaazLog.e("Action on node $nodeId failed", t)
      ActionResult.fail(ErrorType.INTERNAL, t.message ?: "Unexpected failure.")
    }
  }

  /** Walks up from [node] to the nearest ancestor satisfying [predicate], including itself. */
  private fun nearestActionable(
      node: AccessibilityNodeInfo,
      predicate: (AccessibilityNodeInfo) -> Boolean,
  ): AccessibilityNodeInfo? {
    var current: AccessibilityNodeInfo? = node
    var depth = 0
    while (current != null && depth < 8) {
      if (predicate(current)) return current
      current = current.parent
      depth++
    }
    return null
  }

  /** The biggest scrollable region intersecting the screen — almost always the main list. */
  private fun findLargestScrollable(
      root: AccessibilityNodeInfo,
      screen: Bounds,
  ): AccessibilityNodeInfo? {
    val screenRect = Rect(screen.left, screen.top, screen.right, screen.bottom)
    var best: AccessibilityNodeInfo? = null
    var bestArea = 0

    fun visit(node: AccessibilityNodeInfo, depth: Int) {
      if (depth > 40) return
      if (node.isScrollable && node.isVisibleToUser) {
        val rect = Rect()
        node.getBoundsInScreen(rect)
        if (Rect.intersects(rect, screenRect)) {
          val area = rect.width() * rect.height()
          if (area > bestArea) {
            bestArea = area
            best = node
          }
        }
      }
      for (index in 0 until node.childCount) {
        val child = runCatching { node.getChild(index) }.getOrNull() ?: continue
        visit(child, depth + 1)
      }
    }

    visit(root, 0)
    return best
  }

  private fun noService() =
      ActionResult.fail(
          ErrorType.NO_SERVICE,
          "Awaaz's accessibility service is not connected.",
      )
}
