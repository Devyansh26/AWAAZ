package com.awaaz.app.screen

import android.graphics.Rect
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Adapts a real [AccessibilityNodeInfo] to [NodeSource].
 *
 * The only place in the snapshot pipeline that touches Android types. Bounds are read
 * once at construction because `getBoundsInScreen` allocates, and the builder consults
 * them repeatedly.
 */
class AccessibilityNodeSource(val node: AccessibilityNodeInfo) : NodeSource {

  override val packageName: String? = node.packageName?.toString()
  override val className: String? = node.className?.toString()
  override val viewIdResourceName: String? = node.viewIdResourceName

  override val text: String? = node.text?.toString()
  override val contentDescription: String? = node.contentDescription?.toString()
  override val hintText: String? = node.hintText?.toString()

  override val isVisibleToUser: Boolean = node.isVisibleToUser
  override val isEnabled: Boolean = node.isEnabled
  override val isClickable: Boolean = node.isClickable
  override val isLongClickable: Boolean = node.isLongClickable
  override val isEditable: Boolean = node.isEditable
  override val isScrollable: Boolean = node.isScrollable
  override val isCheckable: Boolean = node.isCheckable
  override val isChecked: Boolean = node.isChecked
  override val isFocused: Boolean = node.isFocused
  override val isPassword: Boolean = node.isPassword

  override val bounds: Bounds =
      Rect().let { rect ->
        node.getBoundsInScreen(rect)
        Bounds(rect.left, rect.top, rect.right, rect.bottom)
      }

  override val childCount: Int = node.childCount

  override fun child(index: Int): NodeSource? =
      // Null is routine during window transitions, not an error.
      runCatching { node.getChild(index) }.getOrNull()?.let { AccessibilityNodeSource(it) }

  override fun recycle() {
    // Deprecated and a no-op from API 33, but still frees the handle on older devices.
    @Suppress("DEPRECATION") runCatching { node.recycle() }
  }
}
