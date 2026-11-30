package com.awaaz.app.screen

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The filtering rules in [SnapshotBuilder] decide what the LLM can see, which makes them
 * the highest-leverage logic in the native layer: a node wrongly dropped is a step the
 * agent cannot take, and a password wrongly kept is a secret in a prompt.
 */
class SnapshotBuilderTest {

  private val screen = Bounds(0, 0, 1080, 1920)

  private fun build(
      root: NodeSource,
      options: SnapshotBuilder.Options = SnapshotBuilder.Options(),
  ) = SnapshotBuilder.build(root, screen, options)

  // --- Relevance ---------------------------------------------------------------

  @Test
  fun `keeps interactive and text nodes, drops structural wrappers`() {
    val tree = wrapper(wrapper(button("Send"), label("Message sent")))

    val result = build(tree)

    assertEquals(listOf("Send", "Message sent"), result.nodes.map { it.text })
    // Both wrappers were walked but neither was listed.
    assertEquals(4, result.totalNodeCount)
    assertEquals(2, result.relevantNodeCount)
  }

  @Test
  fun `drops invisible nodes`() {
    val tree = wrapper(button("Visible"), FakeNode(text = "Hidden", isVisibleToUser = false))

    val result = build(tree)

    assertEquals(listOf("Visible"), result.nodes.map { it.text })
  }

  @Test
  fun `drops zero-size nodes even when they claim to be clickable`() {
    val tree = wrapper(button("Real"), FakeNode(text = "Ghost", isClickable = true, bounds = Bounds(10, 10, 10, 10)))

    val result = build(tree)

    assertEquals(listOf("Real"), result.nodes.map { it.text })
  }

  @Test
  fun `keeps a node that only has a content description`() {
    val tree = wrapper(FakeNode(contentDescription = "Back", isClickable = true))

    val result = build(tree)

    assertEquals(1, result.nodes.size)
    assertEquals("Back", result.nodes[0].desc)
  }

  @Test
  fun `keeps an empty input for its hint alone`() {
    val tree = wrapper(input(hint = "Search or type URL", viewId = "search_box"))

    val result = build(tree)

    assertEquals(1, result.nodes.size)
    assertEquals("Search or type URL", result.nodes[0].hint)
    assertTrue(result.nodes[0].editable)
  }

  // --- Password redaction ------------------------------------------------------

  @Test
  fun `never includes the content of a password field`() {
    val tree = wrapper(input(text = "hunter2", viewId = "password", password = true))

    val result = build(tree)

    val node = result.nodes.single()
    assertTrue(node.password)
    assertNull(node.text)
    assertNull(node.desc)
    // The field itself still appears, so the agent knows it is there and can ask the user.
    assertEquals("password", node.viewId)
  }

  @Test
  fun `treats an editable field as a password when the app forgot to flag it`() {
    val byViewId = input(text = "secret", viewId = "login_password")
    val byHint = input(text = "123456", hint = "Enter OTP")
    val ordinary = input(text = "devyansh", viewId = "username")

    val result = build(wrapper(byViewId, byHint, ordinary))

    assertTrue(result.nodes[0].password)
    assertNull(result.nodes[0].text)
    assertTrue(result.nodes[1].password)
    assertNull(result.nodes[1].text)
    assertFalse(result.nodes[2].password)
    assertEquals("devyansh", result.nodes[2].text)
  }

  @Test
  fun `redaction never serialises password text into the bridge map`() {
    val tree = wrapper(input(text = "hunter2", viewId = "password", password = true))

    val serialised = build(tree).nodes.single().toMap().toString()

    assertFalse(serialised.contains("hunter2"))
  }

  // --- Text handling -----------------------------------------------------------

  @Test
  fun `truncates long text and collapses whitespace`() {
    val long = "a".repeat(200)
    val messy = label("  Leaving\n  now  ")

    val result = build(wrapper(label(long), messy), SnapshotBuilder.Options(maxTextLength = 20))

    assertEquals(20, result.nodes[0].text?.length)
    assertTrue(result.nodes[0].text!!.endsWith("…"))
    assertEquals("Leaving now", result.nodes[1].text)
  }

  @Test
  fun `shortens view ids and class names`() {
    val result = build(wrapper(button("Go", viewId = "search_go")))

    val node = result.nodes.single()
    assertEquals("search_go", node.viewId)
    assertEquals("Button", node.className)
  }

  // --- Parenting ---------------------------------------------------------------

  @Test
  fun `reparents children past dropped wrappers`() {
    val tree = wrapper(FakeNode(text = "Row", isClickable = true, children = listOf(wrapper(label("Inner")))))

    val result = build(tree)

    val row = result.nodes[0]
    val inner = result.nodes[1]
    assertNull(row.parentId)
    assertEquals(row.id, inner.parentId)
  }

  // --- Budget ------------------------------------------------------------------

  @Test
  fun `keeps interactive nodes over decorative ones when over budget`() {
    val labels = (1..20).map { label("label $it") }
    val buttons = (1..5).map { button("button $it") }

    val result = build(wrapper(*(labels + buttons).toTypedArray()), SnapshotBuilder.Options(maxNodes = 5))

    assertTrue(result.truncated)
    assertEquals(5, result.nodes.size)
    assertTrue(result.nodes.all { it.text?.startsWith("button") == true })
    assertEquals(25, result.relevantNodeCount)
  }

  @Test
  fun `prefers on-screen nodes over ones scrolled out of view`() {
    val offScreen = button("Off screen", bounds = Bounds(0, 4000, 200, 4100))
    val onScreen = label("On screen", bounds = Bounds(0, 100, 200, 140))

    val result = build(wrapper(offScreen, onScreen), SnapshotBuilder.Options(maxNodes = 1))

    assertEquals("On screen", result.nodes.single().text)
  }

  @Test
  fun `preserves document order among the nodes it keeps`() {
    val tree = wrapper(button("first"), label("filler"), button("second"), button("third"))

    val result = build(tree, SnapshotBuilder.Options(maxNodes = 3))

    assertEquals(listOf("first", "second", "third"), result.nodes.map { it.text })
    assertEquals(listOf(1, 2, 3), result.nodes.map { it.id })
  }

  @Test
  fun `deprioritises disabled controls`() {
    val disabled = button("Disabled", enabled = false)
    val enabled = button("Enabled")

    val result = build(wrapper(disabled, enabled), SnapshotBuilder.Options(maxNodes = 1))

    assertEquals("Enabled", result.nodes.single().text)
  }

  @Test
  fun `releases the handles of every node it drops`() {
    val dropped = label("filler")
    val kept = button("Keep")

    val result = build(wrapper(dropped, kept), SnapshotBuilder.Options(maxNodes = 1))

    result.discarded.forEach { it.recycle() }
    assertTrue(dropped.recycled)
    assertFalse(kept.recycled)
  }

  // --- Screen-level signals ----------------------------------------------------

  @Test
  fun `flags a window that exposes nothing readable as limited`() {
    val result = build(wrapper(label("Loading")))

    assertTrue(result.limited)
  }

  @Test
  fun `does not flag an ordinary screen as limited`() {
    val result = build(wrapper(button("A"), button("B"), label("C")))

    assertFalse(result.limited)
  }

  @Test
  fun `hints at scrolling only when a scrollable holds content past the screen edge`() {
    val scrollableWithOverflow =
        FakeNode(
            className = "androidx.recyclerview.widget.RecyclerView",
            isScrollable = true,
            bounds = Bounds(0, 0, 1080, 1920),
            children = listOf(label("row", bounds = Bounds(0, 2000, 1080, 2100))),
        )

    assertTrue(build(wrapper(scrollableWithOverflow)).scrollableHint)
    assertFalse(build(wrapper(button("A"), button("B"), label("C"))).scrollableHint)
  }
}
