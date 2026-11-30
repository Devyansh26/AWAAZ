package com.awaaz.app.input

import com.awaaz.app.input.DoublePressDetector.Gesture
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The volume trigger is the first thing a user touches, and it shares a key with one of
 * the phone's most-used controls. The rule these tests protect is simple and absolute:
 * **a single press is never consumed**, so volume keeps working.
 */
class DoublePressDetectorTest {

  /** A clock the test drives by hand. */
  private class FakeClock(var nowMs: Long = 1_000L) {
    fun advance(ms: Long) {
      nowMs += ms
    }
  }

  private fun detector(windowMs: Long = 400L): Pair<DoublePressDetector, FakeClock> {
    val clock = FakeClock()
    return DoublePressDetector(windowMs) { clock.nowMs } to clock
  }

  @Test
  fun `a single press completes no gesture`() {
    val (detector, _) = detector()

    assertEquals(Gesture.NONE, detector.onPress())
  }

  @Test
  fun `two presses inside the window are a double press`() {
    val (detector, clock) = detector()

    assertEquals(Gesture.NONE, detector.onPress())
    clock.advance(200)
    assertEquals(Gesture.DOUBLE, detector.onPress())
  }

  @Test
  fun `two presses exactly at the window boundary still count`() {
    val (detector, clock) = detector(windowMs = 400)

    detector.onPress()
    clock.advance(400)

    assertEquals(Gesture.DOUBLE, detector.onPress())
  }

  @Test
  fun `two presses outside the window do not`() {
    val (detector, clock) = detector(windowMs = 400)

    detector.onPress()
    clock.advance(401)

    assertEquals(Gesture.NONE, detector.onPress())
  }

  @Test
  fun `slow repeated presses never trigger, however many there are`() {
    val (detector, clock) = detector(windowMs = 400)

    repeat(10) {
      assertEquals(Gesture.NONE, detector.onPress())
      clock.advance(800)
    }
  }

  @Test
  fun `three quick presses are a triple, for stop`() {
    val (detector, clock) = detector()

    assertEquals(Gesture.NONE, detector.onPress())
    clock.advance(120)
    assertEquals(Gesture.DOUBLE, detector.onPress())
    clock.advance(120)
    assertEquals(Gesture.TRIPLE, detector.onPress())
  }

  @Test
  fun `a slow triple still stops, because the window is between presses`() {
    val (detector, clock) = detector(windowMs = 400)

    detector.onPress()
    clock.advance(350)
    assertEquals(Gesture.DOUBLE, detector.onPress())
    clock.advance(350)
    assertEquals(Gesture.TRIPLE, detector.onPress())
  }

  @Test
  fun `a triple clears the state so the next press starts fresh`() {
    val (detector, clock) = detector()

    detector.onPress()
    clock.advance(100)
    detector.onPress()
    clock.advance(100)
    detector.onPress()

    assertEquals(0, detector.pendingPresses)
    assertEquals(Gesture.NONE, detector.onPress())
  }

  @Test
  fun `an old press is forgotten rather than combining with a new one`() {
    val (detector, clock) = detector(windowMs = 400)

    detector.onPress()
    clock.advance(5_000)
    assertEquals(Gesture.NONE, detector.onPress())
    clock.advance(100)
    assertEquals(Gesture.DOUBLE, detector.onPress())
  }

  @Test
  fun `reset forgets an in-progress gesture`() {
    val (detector, clock) = detector()

    detector.onPress()
    detector.reset()
    clock.advance(50)

    assertEquals(Gesture.NONE, detector.onPress())
    assertEquals(1, detector.pendingPresses)
  }

  @Test
  fun `a wider window makes slower double presses work`() {
    val (detector, clock) = detector(windowMs = 1_000)

    detector.onPress()
    clock.advance(900)

    assertEquals(Gesture.DOUBLE, detector.onPress())
  }

  @Test
  fun `a narrow window rejects what a wide one would accept`() {
    val (detector, clock) = detector(windowMs = 200)

    detector.onPress()
    clock.advance(300)

    assertEquals(Gesture.NONE, detector.onPress())
  }
}
