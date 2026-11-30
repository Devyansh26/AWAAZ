package com.awaaz.app.input

/**
 * Decides when a sequence of key presses is a double press — or a triple.
 *
 * This is the one piece of Awaaz the user touches most, and it has a hard constraint: a
 * *single* Volume-Down press must still change the volume. So the detector never consumes
 * the first press, only the one that completes a gesture. That means the volume does move
 * once before Awaaz opens, which is the correct trade: a trigger that silently ate volume
 * presses would be far more annoying than a brief blip.
 *
 * Pure and clock-injected, so the timing rules can be tested without pressing anything.
 */
class DoublePressDetector(
    /** Two presses within this window count as a double press. */
    private val windowMs: Long = DEFAULT_WINDOW_MS,
    /** Supplies the current time; replaced in tests. */
    private val now: () -> Long = System::currentTimeMillis,
) {

  companion object {
    const val DEFAULT_WINDOW_MS = 400L

    /** Below this, ordinary volume adjustment starts firing the trigger. */
    const val MIN_WINDOW_MS = 150L

    /** Above this, two deliberate presses stop feeling connected. */
    const val MAX_WINDOW_MS = 1_200L
  }

  /** What a press amounted to. */
  enum class Gesture {
    /** Nothing yet — let the system handle it. */
    NONE,
    /** Two presses inside the window: start listening. */
    DOUBLE,
    /** Three presses inside the window: stop everything. */
    TRIPLE,
  }

  private var pressTimes = ArrayDeque<Long>()

  /**
   * Records a press and reports what it completed.
   *
   * @return the gesture this press finished, or [Gesture.NONE]. The caller consumes the
   *   key event only for a non-NONE result, so single presses reach the volume control.
   */
  fun onPress(): Gesture {
    val timestamp = now()
    // The window is the gap between presses, not the length of the whole gesture: three
    // presses in 400 ms is more than many older hands can manage.
    if (pressTimes.isNotEmpty() && timestamp - pressTimes.last() > windowMs) {
      reset()
    }
    pressTimes.addLast(timestamp)

    return when {
      pressTimes.size >= 3 -> {
        reset()
        Gesture.TRIPLE
      }
      pressTimes.size == 2 -> Gesture.DOUBLE
      else -> Gesture.NONE
    }
  }

  /**
   * Forgets any in-progress gesture.
   *
   * Called after a trigger fires and when the service rebinds, so a stale press from
   * minutes ago cannot combine with a fresh one.
   */
  fun reset() {
    pressTimes = ArrayDeque()
  }

  /** Presses currently counting towards a gesture. Exposed for tests and diagnostics. */
  val pendingPresses: Int
    get() = pressTimes.size
}
