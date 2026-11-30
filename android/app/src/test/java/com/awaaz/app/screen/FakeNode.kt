package com.awaaz.app.screen

/**
 * A hand-built accessibility node for tests.
 *
 * [SnapshotBuilder] works against [NodeSource] precisely so trees can be written out in a
 * test rather than captured from a device. Defaults describe an ordinary visible,
 * non-interactive container, so each test only states what it actually cares about.
 */
class FakeNode(
    override val packageName: String? = "com.example.app",
    override val className: String? = "android.view.View",
    override val viewIdResourceName: String? = null,
    override val text: String? = null,
    override val contentDescription: String? = null,
    override val hintText: String? = null,
    override val isVisibleToUser: Boolean = true,
    override val isEnabled: Boolean = true,
    override val isClickable: Boolean = false,
    override val isLongClickable: Boolean = false,
    override val isEditable: Boolean = false,
    override val isScrollable: Boolean = false,
    override val isCheckable: Boolean = false,
    override val isChecked: Boolean = false,
    override val isFocused: Boolean = false,
    override val isPassword: Boolean = false,
    override val bounds: Bounds = Bounds(0, 0, 100, 50),
    private val children: List<FakeNode> = emptyList(),
) : NodeSource {

  /** Set by [recycle], so tests can assert that dropped handles are released. */
  var recycled: Boolean = false
    private set

  override val childCount: Int = children.size

  override fun child(index: Int): NodeSource? = children.getOrNull(index)

  override fun recycle() {
    recycled = true
  }
}

/** A plain container that only exists to hold [children]; always filtered out. */
fun wrapper(vararg children: FakeNode, bounds: Bounds = Bounds(0, 0, 1080, 1920)) =
    FakeNode(className = "android.widget.FrameLayout", bounds = bounds, children = children.toList())

/** A labelled, tappable control. */
fun button(
    text: String,
    viewId: String? = null,
    bounds: Bounds = Bounds(0, 0, 200, 100),
    enabled: Boolean = true,
) =
    FakeNode(
        className = "android.widget.Button",
        text = text,
        viewIdResourceName = viewId?.let { "com.example.app:id/$it" },
        isClickable = true,
        isEnabled = enabled,
        bounds = bounds,
    )

/** A text input. */
fun input(
    text: String? = null,
    hint: String? = null,
    viewId: String? = null,
    password: Boolean = false,
    bounds: Bounds = Bounds(0, 0, 400, 100),
) =
    FakeNode(
        className = "android.widget.EditText",
        text = text,
        hintText = hint,
        viewIdResourceName = viewId?.let { "com.example.app:id/$it" },
        isEditable = true,
        isClickable = true,
        isPassword = password,
        bounds = bounds,
    )

/** A static label. */
fun label(text: String, bounds: Bounds = Bounds(0, 0, 300, 40)) =
    FakeNode(className = "android.widget.TextView", text = text, bounds = bounds)
