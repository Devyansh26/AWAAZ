package com.awaaz.app.screen

/**
 * One node as the agent sees it.
 *
 * This is the LLM's entire picture of the screen, so every field earns its place and
 * nothing is sent verbatim: ids are small integers scoped to a snapshot, class and view
 * ids are shortened to their last segment, text is truncated, and password content is
 * never present at all.
 */
data class UiNode(
    /** Small integer, unique within one snapshot. Actions refer to nodes by this. */
    val id: Int,
    /** Visible label, truncated. Null for password fields and nodes with no text. */
    val text: String?,
    /** Content description, truncated. Often the only label on an icon button. */
    val desc: String?,
    /** Hint shown in an empty input, truncated. */
    val hint: String?,
    /** Resource id suffix only, e.g. `search_box` from `com.android.chrome:id/search_box`. */
    val viewId: String?,
    /** Short widget name, e.g. `EditText`. */
    val className: String?,
    val clickable: Boolean,
    val longClickable: Boolean,
    val editable: Boolean,
    val scrollable: Boolean,
    val checkable: Boolean,
    val checked: Boolean,
    val focused: Boolean,
    /** True when this is a password field: its content is withheld and typing is refused. */
    val password: Boolean,
    val bounds: Bounds,
    /** Nearest ancestor that also survived filtering, or null for a top-level node. */
    val parentId: Int?,
) {
  /**
   * Bridge representation. Flags are emitted only when true and text fields only when
   * present, because this map is serialised into every LLM prompt and absent keys are
   * cheaper than `false`.
   */
  fun toMap(): Map<String, Any?> {
    val map = LinkedHashMap<String, Any?>(16)
    map["id"] = id
    text?.let { map["text"] = it }
    desc?.let { map["desc"] = it }
    hint?.let { map["hint"] = it }
    viewId?.let { map["viewId"] = it }
    className?.let { map["className"] = it }
    if (clickable) map["clickable"] = true
    if (longClickable) map["longClickable"] = true
    if (editable) map["editable"] = true
    if (scrollable) map["scrollable"] = true
    if (checkable) map["checkable"] = true
    if (checked) map["checked"] = true
    if (focused) map["focused"] = true
    if (password) map["password"] = true
    map["bounds"] = bounds.toList()
    parentId?.let { map["parentId"] = it }
    return map
  }
}
