package com.awaaz.app.screen

/**
 * The slice of an accessibility node that [SnapshotBuilder] needs.
 *
 * `AccessibilityNodeInfo` cannot be constructed meaningfully in a JVM unit test, and the
 * filtering rules here — which nodes matter, how text is truncated, when a field counts as
 * a password — are exactly the rules most worth testing. So the builder works against this
 * interface, [AccessibilityNodeSource] adapts the real thing, and the tests supply trees
 * built by hand.
 */
interface NodeSource {

  val packageName: String?
  /** Fully qualified widget class, e.g. `android.widget.EditText`. */
  val className: String?
  /** Full resource name, e.g. `com.android.chrome:id/search_box`. */
  val viewIdResourceName: String?

  val text: String?
  val contentDescription: String?
  val hintText: String?

  val isVisibleToUser: Boolean
  val isEnabled: Boolean
  val isClickable: Boolean
  val isLongClickable: Boolean
  val isEditable: Boolean
  val isScrollable: Boolean
  val isCheckable: Boolean
  val isChecked: Boolean
  val isFocused: Boolean
  /** The platform's own password marking; [SnapshotBuilder] widens this heuristically. */
  val isPassword: Boolean

  val bounds: Bounds

  val childCount: Int

  /**
   * Child at [index], or null when the platform fails to hand it over — which happens
   * routinely during window transitions and must never be treated as an error.
   */
  fun child(index: Int): NodeSource?

  /** Releases the underlying handle. A no-op for test fakes and on API 33+. */
  fun recycle()
}
