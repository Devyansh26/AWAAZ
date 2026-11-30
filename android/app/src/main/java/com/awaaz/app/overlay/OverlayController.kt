package com.awaaz.app.overlay

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.awaaz.app.bridge.AwaazEventBus
import com.awaaz.app.util.AwaazLog

/**
 * Awaaz's face while it is working in other apps.
 *
 * Built from classic Android Views, not React, for one hard reason: it has to stay on
 * screen and keep updating while the React activity is in the background — which is where
 * it spends every real run. A React-rendered overlay would freeze the moment the activity
 * stopped.
 *
 * It also earns Awaaz its Android 12+ foreground-service exemption: an app with a visible
 * overlay window may start a foreground service from the background, which is why the
 * pipeline always shows this *before* starting the microphone service.
 *
 * All View work happens on the main thread; callers from coroutines must post.
 */
class OverlayController(private val context: Context) {

  private val windowManager =
      context.getSystemService(Context.WINDOW_SERVICE) as WindowManager

  private var panel: LinearLayout? = null
  private var statusView: TextView? = null
  private var transcriptView: TextView? = null
  private var planContainer: LinearLayout? = null
  private var confirmPanel: View? = null

  /** True while the status panel is attached. */
  val isShowing: Boolean
    get() = panel != null

  /** Whether the user has granted "Display over other apps". */
  fun canDraw(): Boolean = Settings.canDrawOverlays(context)

  // --- The status panel ---------------------------------------------------------

  /**
   * Shows the panel.
   *
   * Safe to call repeatedly; a second call is a no-op rather than a second window.
   */
  fun show() {
    if (panel != null) return
    if (!canDraw()) {
      AwaazLog.w("Overlay permission not granted; cannot show the panel")
      return
    }

    val root =
        LinearLayout(context).apply {
          orientation = LinearLayout.VERTICAL
          background = panelBackground()
          setPadding(dp(16), dp(14), dp(16), dp(14))
          elevation = dp(8).toFloat()
        }

    val title =
        TextView(context).apply {
          text = "Awaaz"
          setTextColor(Color.parseColor("#E9ECF5"))
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
          typeface = android.graphics.Typeface.DEFAULT_BOLD
        }

    val status =
        TextView(context).apply {
          text = "Starting…"
          setTextColor(Color.parseColor("#FF7A45"))
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
          setPadding(0, dp(4), 0, 0)
        }

    val transcript =
        TextView(context).apply {
          setTextColor(Color.parseColor("#8C95AE"))
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
          visibility = View.GONE
          setPadding(0, dp(4), 0, 0)
        }

    val plan =
        LinearLayout(context).apply {
          orientation = LinearLayout.VERTICAL
          setPadding(0, dp(8), 0, 0)
        }

    val planScroll =
        ScrollView(context).apply {
          addView(plan)
          layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(180))
        }

    val stop =
        TextView(context).apply {
          text = "STOP"
          setTextColor(Color.WHITE)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
          typeface = android.graphics.Typeface.DEFAULT_BOLD
          gravity = Gravity.CENTER
          background = pillBackground(Color.parseColor("#F87171"))
          setPadding(dp(18), dp(9), dp(18), dp(9))
          setOnClickListener {
            AwaazEventBus.emit(
                AwaazEventBus.EVENT_STOP_REQUESTED, mapOf("source" to "overlay"))
          }
          layoutParams =
              LinearLayout.LayoutParams(
                      LinearLayout.LayoutParams.WRAP_CONTENT,
                      LinearLayout.LayoutParams.WRAP_CONTENT)
                  .apply {
                    topMargin = dp(10)
                    gravity = Gravity.END
                  }
        }

    root.addView(title)
    root.addView(status)
    root.addView(transcript)
    root.addView(planScroll)
    root.addView(stop)

    val params = panelParams()
    try {
      windowManager.addView(root, params)
      panel = root
      statusView = status
      transcriptView = transcript
      planContainer = plan
      AwaazLog.i("Overlay shown")
    } catch (t: Throwable) {
      AwaazLog.e("Could not add the overlay window", t)
    }
  }

  /** Updates the panel's contents. Ignored when the panel is not showing. */
  fun update(status: String?, transcript: String?, plan: List<PlanItem>?) {
    status?.let { statusView?.text = it }

    transcriptView?.let { view ->
      if (transcript.isNullOrBlank()) {
        view.visibility = View.GONE
      } else {
        view.text = "“$transcript”"
        view.visibility = View.VISIBLE
      }
    }

    plan?.let { items ->
      val container = planContainer ?: return@let
      container.removeAllViews()
      items.forEach { item -> container.addView(planRow(item)) }
    }
  }

  /** Removes the panel and any confirmation card. */
  fun hide() {
    hideConfirmation()
    panel?.let { view ->
      runCatching { windowManager.removeView(view) }
          .onFailure { AwaazLog.w("Could not remove the overlay", it) }
    }
    panel = null
    statusView = null
    transcriptView = null
    planContainer = null
  }

  // --- The confirmation card ----------------------------------------------------

  /**
   * Shows the single confirmation covering everything the run staged.
   *
   * Drawn by Awaaz rather than by the app being operated, because this is the one screen
   * that must not be spoofable: it is the user's last chance to see what is about to
   * happen. The result comes back as an event, so the agent can be waiting in a different
   * JS runtime entirely.
   */
  fun showConfirmation(title: String, body: String) {
    if (!canDraw()) {
      AwaazLog.w("Overlay permission not granted; cannot confirm")
      AwaazEventBus.emit(
          AwaazEventBus.EVENT_CONFIRMATION_RESULT,
          mapOf("confirmed" to false, "reason" to "no_overlay_permission"),
      )
      return
    }
    hideConfirmation()

    val card =
        LinearLayout(context).apply {
          orientation = LinearLayout.VERTICAL
          background = panelBackground()
          setPadding(dp(20), dp(18), dp(20), dp(18))
          elevation = dp(12).toFloat()
        }

    card.addView(
        TextView(context).apply {
          text = title
          setTextColor(Color.parseColor("#E9ECF5"))
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
          typeface = android.graphics.Typeface.DEFAULT_BOLD
        })

    card.addView(
        ScrollView(context).apply {
          addView(
              TextView(context).apply {
                text = body
                setTextColor(Color.parseColor("#C9CFE0"))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                setLineSpacing(dp(4).toFloat(), 1f)
              })
          layoutParams =
              LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(220))
                  .apply { topMargin = dp(12) }
        })

    val buttons =
        LinearLayout(context).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.END
          layoutParams =
              LinearLayout.LayoutParams(
                      LinearLayout.LayoutParams.MATCH_PARENT,
                      LinearLayout.LayoutParams.WRAP_CONTENT)
                  .apply { topMargin = dp(16) }
        }

    buttons.addView(
        actionButton("Cancel", Color.parseColor("#2A3147"), Color.parseColor("#E9ECF5")) {
          resolveConfirmation(false)
        })
    buttons.addView(
        actionButton("Confirm", Color.parseColor("#7C5CFF"), Color.WHITE) {
          resolveConfirmation(true)
        }
            .apply {
              (layoutParams as LinearLayout.LayoutParams).leftMargin = dp(10)
            })

    card.addView(buttons)

    try {
      windowManager.addView(card, confirmParams())
      confirmPanel = card
    } catch (t: Throwable) {
      AwaazLog.e("Could not show the confirmation card", t)
      AwaazEventBus.emit(
          AwaazEventBus.EVENT_CONFIRMATION_RESULT,
          mapOf("confirmed" to false, "reason" to "window_failed"),
      )
    }
  }

  /** Removes the confirmation card without answering. */
  fun hideConfirmation() {
    confirmPanel?.let { view ->
      runCatching { windowManager.removeView(view) }
    }
    confirmPanel = null
  }

  private fun resolveConfirmation(confirmed: Boolean) {
    hideConfirmation()
    AwaazEventBus.emit(
        AwaazEventBus.EVENT_CONFIRMATION_RESULT,
        mapOf("confirmed" to confirmed),
    )
  }

  // --- Views --------------------------------------------------------------------

  /** One line of the plan checklist. */
  data class PlanItem(val text: String, val state: String)

  private fun planRow(item: PlanItem): View {
    val mark =
        when (item.state) {
          "done" -> "✓" to "#34D399"
          "active" -> "▸" to "#FF7A45"
          "failed" -> "✕" to "#F87171"
          "skipped" -> "–" to "#5D6682"
          else -> "○" to "#5D6682"
        }
    return TextView(context).apply {
      text = "${mark.first}  ${item.text}"
      setTextColor(Color.parseColor(mark.second))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      setPadding(0, dp(3), 0, dp(3))
    }
  }

  private fun actionButton(
      label: String,
      background: Int,
      textColor: Int,
      onClick: () -> Unit,
  ): TextView =
      TextView(context).apply {
        text = label
        setTextColor(textColor)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        typeface = android.graphics.Typeface.DEFAULT_BOLD
        gravity = Gravity.CENTER
        setPadding(dp(22), dp(12), dp(22), dp(12))
        this.background = pillBackground(background)
        setOnClickListener { onClick() }
        layoutParams =
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT)
      }

  private fun panelBackground() =
      GradientDrawable().apply {
        setColor(Color.parseColor("#F2151A28"))
        cornerRadius = dp(18).toFloat()
        setStroke(dp(1), Color.parseColor("#28314A"))
      }

  private fun pillBackground(color: Int) =
      GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(12).toFloat()
      }

  /**
   * The status panel sits at the top and never takes focus.
   *
   * `FLAG_NOT_FOCUSABLE` matters: the overlay must not steal keyboard input from the app
   * Awaaz is typing into. `FLAG_WATCH_OUTSIDE_TOUCH` is deliberately absent so taps pass
   * straight through everywhere except on the Stop button itself.
   */
  private fun panelParams() =
      WindowManager.LayoutParams(
              WindowManager.LayoutParams.MATCH_PARENT,
              WindowManager.LayoutParams.WRAP_CONTENT,
              overlayType(),
              WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                  WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
              android.graphics.PixelFormat.TRANSLUCENT,
          )
          .apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = dp(48)
            x = dp(12)
            width = context.resources.displayMetrics.widthPixels - dp(24)
          }

  /** The confirmation card takes focus — it is a decision, not a status. */
  private fun confirmParams() =
      WindowManager.LayoutParams(
              WindowManager.LayoutParams.MATCH_PARENT,
              WindowManager.LayoutParams.WRAP_CONTENT,
              overlayType(),
              WindowManager.LayoutParams.FLAG_DIM_BEHIND,
              android.graphics.PixelFormat.TRANSLUCENT,
          )
          .apply {
            gravity = Gravity.CENTER
            dimAmount = 0.55f
            width = context.resources.displayMetrics.widthPixels - dp(32)
          }

  private fun overlayType() =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
      } else {
        @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
      }

  private fun dp(value: Int): Int =
      (value * context.resources.displayMetrics.density).toInt()
}
