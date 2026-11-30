package com.awaaz.app.overlay

import android.animation.ObjectAnimator
import android.animation.PropertyValuesHolder
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.awaaz.app.bridge.AwaazEventBus
import com.awaaz.app.service.AwaazAccessibilityService
import com.awaaz.app.service.RunLauncher
import com.awaaz.app.util.AwaazLog
import kotlin.math.abs

/**
 * Awaaz's face while it works in other apps: one small bubble.
 *
 * Native Views, because the React activity is stopped for every real run. The bubble expands
 * only when the user has to choose: the confirmation card, and the in-call buttons when voice
 * cannot work.
 *
 * An invisible one-pixel application overlay sits beside it. From Android 15 only that window
 * type, actually showing, permits a foreground service to start from the background; the
 * accessibility overlay the bubble uses does not count.
 *
 * All View work happens on the main thread; callers from coroutines must post.
 */
class OverlayController private constructor(private val app: Context) {

  companion object {
    @Volatile private var shared: OverlayController? = null

    /** One per process: a run can start natively before any bridge module exists. */
    fun get(context: Context): OverlayController =
        shared
            ?: synchronized(this) {
              shared ?: OverlayController(context.applicationContext).also { shared = it }
            }

    private const val BUBBLE_DP = 56
    private const val BUTTON_DP = 64
    private const val FADE_MS = 400L
    private const val PREFS = "awaaz_bubble"
  }

  enum class State(val color: Int, val ink: Int) {
    IDLE(Color.parseColor("#4B5563"), Color.WHITE),
    LISTENING(Color.parseColor("#D32F2F"), Color.WHITE),
    WORKING(Color.parseColor("#4B5563"), Color.WHITE),
    DONE(Color.parseColor("#1B7F3B"), Color.WHITE),
    FAILED(Color.parseColor("#FFB300"), Color.BLACK);

    companion object {
      fun of(name: String): State =
          entries.firstOrNull { it.name.equals(name, ignoreCase = true) } ?: IDLE
    }
  }

  private val handler = Handler(Looper.getMainLooper())
  private val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** A window together with the manager that added it: the two kinds use different ones. */
  private class Window(val manager: WindowManager, val view: View) {
    fun remove() {
      runCatching { manager.removeView(view) }
    }
  }

  private var anchor: Window? = null
  private var bubble: Window? = null
  private var bubbleView: BubbleView? = null
  private var bubbleParams: WindowManager.LayoutParams? = null
  private var card: Window? = null
  private var pulse: ObjectAnimator? = null
  private var stopLabel = "Stop"

  fun canDraw(): Boolean = Settings.canDrawOverlays(app)

  // --- The bubble ---------------------------------------------------------------

  fun show() {
    handler.removeCallbacksAndMessages(null)
    showAnchor()
    bubbleView?.let {
      it.animate().cancel()
      it.alpha = 1f
      return
    }
    val view = BubbleView(app)
    view.setOnClickListener { RunLauncher.stop(app, "overlay") }
    val params =
        params(dp(BUBBLE_DP), dp(BUBBLE_DP), focusable = false).apply {
          gravity = Gravity.TOP or Gravity.START
          x = prefs.getInt("x", screenWidth() - dp(BUBBLE_DP + 12)).coerceIn(0, maxX())
          y = prefs.getInt("y", dp(160)).coerceIn(0, maxY())
        }
    bubble = add(view, params) ?: return
    bubbleView = view
    bubbleParams = params
    makeDraggable(view, params)
    update(State.IDLE.name, null, null)
  }

  /** Changes colour and icon, and tells TalkBack. */
  fun update(state: String?, announcement: String?, newStopLabel: String?) {
    newStopLabel?.let { stopLabel = it }
    val view = bubbleView ?: return
    state?.let {
      view.state = State.of(it)
      setPulsing(view.state == State.LISTENING)
      if (view.state == State.FAILED) flash(view)
    }
    if (!announcement.isNullOrBlank()) {
      view.contentDescription = "$announcement. $stopLabel"
      @Suppress("DEPRECATION") view.announceForAccessibility(announcement)
    } else if (view.contentDescription == null) {
      view.contentDescription = "Awaaz. $stopLabel"
    }
  }

  /** Fades the bubble away and removes everything. */
  fun hide() {
    hideCard()
    anchor?.remove()
    anchor = null
    val leaving = bubble
    setPulsing(false)
    bubbleView?.animate()?.alpha(0f)?.setDuration(FADE_MS)?.start()
    // A posted removal rather than an animation listener: those do not fire when the user
    // has animations switched off.
    handler.postDelayed(
        {
          leaving?.remove()
          if (bubble === leaving) {
            bubble = null
            bubbleView = null
            bubbleParams = null
          }
        },
        FADE_MS)
  }

  /** Lets an injected tap reach the app underneath instead of landing on the bubble. */
  fun setTouchable(touchable: Boolean) {
    val window = bubble ?: return
    val params = bubbleParams ?: return
    val flag = WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
    params.flags = if (touchable) params.flags and flag.inv() else params.flags or flag
    runCatching { window.manager.updateViewLayout(window.view, params) }
  }

  private fun showAnchor() {
    if (anchor != null || !canDraw()) return
    val manager = app.getSystemService(WindowManager::class.java)
    val params =
        WindowManager.LayoutParams(
                1,
                1,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
                PixelFormat.TRANSLUCENT)
            .apply { gravity = Gravity.TOP or Gravity.START }
    val view =
        View(app).apply {
          importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
    runCatching { manager.addView(view, params) }
        .onSuccess { anchor = Window(manager, view) }
        .onFailure { AwaazLog.w("Could not add the service anchor", it) }
  }

  private fun setPulsing(on: Boolean) {
    pulse?.cancel()
    pulse = null
    val view = bubbleView ?: return
    view.scaleX = 1f
    view.scaleY = 1f
    // Honours the system's "remove animations" setting.
    if (!on || !ValueAnimator.areAnimatorsEnabled()) return
    pulse =
        ObjectAnimator.ofPropertyValuesHolder(
                view,
                PropertyValuesHolder.ofFloat(View.SCALE_X, 0.88f, 1f),
                PropertyValuesHolder.ofFloat(View.SCALE_Y, 0.88f, 1f))
            .apply {
              duration = 700L
              repeatMode = ValueAnimator.REVERSE
              repeatCount = ValueAnimator.INFINITE
              start()
            }
  }

  /** One brief dip, so failure differs from idle by more than colour. */
  private fun flash(view: View) {
    view.animate().alpha(0.3f).setDuration(150L).withEndAction {
      view.animate().alpha(1f).setDuration(150L).start()
    }.start()
  }

  @SuppressLint("ClickableViewAccessibility") // Taps still go through performClick below.
  private fun makeDraggable(view: View, params: WindowManager.LayoutParams) {
    val slop = ViewConfiguration.get(app).scaledTouchSlop
    var downX = 0f
    var downY = 0f
    var startX = 0
    var startY = 0
    var dragging = false
    view.setOnTouchListener { v, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = event.rawX
          downY = event.rawY
          startX = params.x
          startY = params.y
          dragging = false
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = (event.rawX - downX).toInt()
          val dy = (event.rawY - downY).toInt()
          if (dragging || abs(dx) > slop || abs(dy) > slop) {
            dragging = true
            params.x = (startX + dx).coerceIn(0, maxX())
            params.y = (startY + dy).coerceIn(0, maxY())
            bubble?.let { runCatching { it.manager.updateViewLayout(it.view, params) } }
          }
        }
        MotionEvent.ACTION_UP ->
            if (dragging) prefs.edit().putInt("x", params.x).putInt("y", params.y).apply()
            else v.performClick()
      }
      true
    }
  }

  // --- Cards --------------------------------------------------------------------

  /**
   * The single confirmation covering everything the run staged.
   *
   * Drawn by Awaaz rather than the app being operated, because it must not be spoofable.
   */
  fun showConfirmation(title: String, body: String, confirmLabel: String, cancelLabel: String) {
    val shown =
        showCard(
            title,
            body,
            listOf(
                CardButton(confirmLabel, Color.parseColor("#39FF88"), Color.BLACK) {
                  resolveConfirmation(true)
                },
                CardButton(cancelLabel, Color.parseColor("#26323A"), Color.WHITE) {
                  resolveConfirmation(false)
                }))
    if (!shown) {
      AwaazEventBus.emit(
          AwaazEventBus.EVENT_CONFIRMATION_RESULT,
          mapOf("confirmed" to false, "reason" to "window_failed"))
    }
  }

  /** The way to control a call when the microphone cannot be used. */
  fun showCallControls(title: String, end: String, mute: String, speaker: String, close: String) {
    fun button(label: String, action: String, background: Int, ink: Int) =
        CardButton(label, background, ink) {
          hideCard()
          AwaazEventBus.emit(AwaazEventBus.EVENT_CALL_BUTTON, mapOf("action" to action))
        }
    val plain = Color.parseColor("#26323A")
    val shown =
        showCard(
            title,
            null,
            listOf(
                button(end, "end", Color.parseColor("#D32F2F"), Color.WHITE),
                button(mute, "mute", plain, Color.WHITE),
                button(speaker, "speaker_on", plain, Color.WHITE),
                button(close, "close", plain, Color.WHITE)))
    if (!shown) {
      AwaazEventBus.emit(AwaazEventBus.EVENT_CALL_BUTTON, mapOf("action" to "close"))
    }
  }

  fun hideCard() {
    card?.remove()
    card = null
  }

  private fun resolveConfirmation(confirmed: Boolean) {
    hideCard()
    AwaazEventBus.emit(
        AwaazEventBus.EVENT_CONFIRMATION_RESULT, mapOf("confirmed" to confirmed))
  }

  private class CardButton(
      val label: String,
      val background: Int,
      val ink: Int,
      val onClick: () -> Unit,
  )

  private fun showCard(title: String, body: String?, buttons: List<CardButton>): Boolean {
    hideCard()
    val root =
        LinearLayout(app).apply {
          orientation = LinearLayout.VERTICAL
          background = rounded(Color.parseColor("#F20A0F0D"), 24)
          setPadding(dp(16), dp(16), dp(16), dp(16))
        }
    root.addView(
        text(title, 20f, bold = true).apply {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) isAccessibilityHeading = true
        })
    if (body != null) {
      root.addView(
          ScrollView(app).apply {
            addView(text(body, 20f))
            // Takes what is left after the buttons, so they stay on screen at any font size.
            layoutParams =
                LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f).apply {
                  topMargin = dp(8)
                }
          })
    }
    buttons.forEach { root.addView(button(it)) }

    val height =
        if (body == null) WindowManager.LayoutParams.WRAP_CONTENT
        else {
          root.measure(
              View.MeasureSpec.makeMeasureSpec(
                  screenWidth() - dp(32), View.MeasureSpec.EXACTLY),
              View.MeasureSpec.UNSPECIFIED)
          minOf(root.measuredHeight, screenHeight() * 3 / 5)
        }
    val params =
        params(screenWidth() - dp(32), height, focusable = true).apply {
          gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
          y = dp(24)
        }
    card = add(root, params)
    return card != null
  }

  private fun text(value: String, size: Float, bold: Boolean = false) =
      TextView(app).apply {
        text = value
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        if (bold) typeface = android.graphics.Typeface.DEFAULT_BOLD
      }

  private fun button(spec: CardButton): TextView =
      text(spec.label, 22f, bold = true).apply {
        setTextColor(spec.ink)
        gravity = Gravity.CENTER
        minHeight = dp(BUTTON_DP)
        background = rounded(spec.background, 16)
        setPadding(dp(16), dp(10), dp(16), dp(10))
        setOnClickListener { spec.onClick() }
        asButton(this)
        layoutParams =
            LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT)
                .apply { topMargin = dp(12) }
      }

  /** Makes TalkBack announce a plain View as a button. */
  private fun asButton(view: View) {
    view.accessibilityDelegate =
        object : View.AccessibilityDelegate() {
          override fun onInitializeAccessibilityNodeInfo(
              host: View,
              info: AccessibilityNodeInfo,
          ) {
            super.onInitializeAccessibilityNodeInfo(host, info)
            info.className = Button::class.java.name
          }
        }
  }

  // --- Windows ------------------------------------------------------------------

  private fun params(width: Int, height: Int, focusable: Boolean): WindowManager.LayoutParams {
    val type =
        if (AwaazAccessibilityService.isConnected)
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY
        else WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
    val flags =
        if (focusable) WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
        else WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
    return WindowManager.LayoutParams(width, height, type, flags, PixelFormat.TRANSLUCENT)
  }

  private fun add(view: View, params: WindowManager.LayoutParams): Window? {
    // An accessibility overlay can only be added through the service's own window manager.
    val owner: Context = AwaazAccessibilityService.instance.value ?: app
    val manager = owner.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    return runCatching {
          manager.addView(view, params)
          Window(manager, view)
        }
        .onFailure { AwaazLog.w("Could not add an overlay window", it) }
        .getOrNull()
  }

  /** The service is going away and takes its windows with it. */
  fun onServiceGone() {
    hideCard()
    bubble?.remove()
    bubble = null
    bubbleView = null
    bubbleParams = null
  }

  private fun rounded(color: Int, radiusDp: Int) =
      GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radiusDp).toFloat()
      }

  private fun screenWidth() = app.resources.displayMetrics.widthPixels

  private fun screenHeight() = app.resources.displayMetrics.heightPixels

  private fun maxX() = maxOf(0, screenWidth() - dp(BUBBLE_DP))

  private fun maxY() = maxOf(0, screenHeight() - dp(BUBBLE_DP))

  private fun dp(value: Int): Int = (value * app.resources.displayMetrics.density).toInt()

  /** A filled circle with one icon. Drawn, so it needs no drawables and no text. */
  private inner class BubbleView(context: Context) : View(context) {
    var state = State.IDLE
      set(value) {
        field = value
        invalidate()
      }

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val line =
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
          style = Paint.Style.STROKE
          strokeCap = Paint.Cap.ROUND
        }

    init {
      asButton(this)
    }

    override fun onDraw(canvas: Canvas) {
      val c = width / 2f
      val u = width / 24f
      fill.color = state.color
      canvas.drawCircle(c, c, c * 0.94f, fill)
      fill.color = state.ink
      line.color = state.ink
      line.strokeWidth = u * 1.6f
      when (state) {
        State.LISTENING -> {
          canvas.drawRoundRect(
              RectF(c - 2.2f * u, c - 6 * u, c + 2.2f * u, c + u), 2.2f * u, 2.2f * u, fill)
          canvas.drawArc(
              RectF(c - 4.2f * u, c - 4 * u, c + 4.2f * u, c + 3.6f * u), 0f, 180f, false, line)
          canvas.drawLine(c, c + 3.6f * u, c, c + 6 * u, line)
        }
        State.DONE -> {
          canvas.drawLine(c - 4.5f * u, c, c - 1.2f * u, c + 3.5f * u, line)
          canvas.drawLine(c - 1.2f * u, c + 3.5f * u, c + 5 * u, c - 3.8f * u, line)
        }
        State.FAILED -> {
          canvas.drawLine(c, c - 5 * u, c, c + 1.5f * u, line)
          canvas.drawCircle(c, c + 5 * u, u, fill)
        }
        State.WORKING ->
            for (offset in listOf(-4f, 0f, 4f)) canvas.drawCircle(c + offset * u, c, 1.2f * u, fill)
        State.IDLE -> canvas.drawCircle(c, c, 1.8f * u, fill)
      }
    }
  }
}
