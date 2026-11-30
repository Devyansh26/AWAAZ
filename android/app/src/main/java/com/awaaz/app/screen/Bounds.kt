package com.awaaz.app.screen

/**
 * On-screen rectangle of a node, in device pixels.
 *
 * Deliberately not `android.graphics.Rect`: the snapshot-building logic has to be unit
 * testable on a plain JVM, and the stubbed Android classes available there cannot carry
 * values. Conversion from `Rect` happens in [AccessibilityNodeSource], at the edge.
 */
data class Bounds(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
) {
  val width: Int
    get() = right - left

  val height: Int
    get() = bottom - top

  /** Centre point, which is where a gesture-based tap is aimed. */
  val centerX: Int
    get() = left + width / 2

  val centerY: Int
    get() = top + height / 2

  /** A node with no area cannot be seen or touched, whatever its flags claim. */
  val isEmpty: Boolean
    get() = width <= 0 || height <= 0

  /** True when any part of this rectangle falls inside [other]. */
  fun intersects(other: Bounds): Boolean =
      left < other.right && right > other.left && top < other.bottom && bottom > other.top

  /** True when this rectangle lies entirely within [other]. */
  fun within(other: Bounds): Boolean =
      left >= other.left && top >= other.top && right <= other.right && bottom <= other.bottom

  /** Compact `l,t,r,b` form; this is what the LLM sees, so it stays terse. */
  fun toList(): List<Int> = listOf(left, top, right, bottom)

  companion object {
    val EMPTY = Bounds(0, 0, 0, 0)
  }
}
