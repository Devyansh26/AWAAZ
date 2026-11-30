package com.awaaz.app.service

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.awaaz.app.MainActivity
import com.awaaz.app.R
import com.awaaz.app.call.CallController
import com.awaaz.app.util.AwaazLog
import com.awaaz.app.util.AwaazPermissions

/**
 * Keeps Awaaz's process alive and user-visible for the duration of a run.
 *
 * A run happens while the user is inside *other* apps, so without a foreground service
 * Android is free to freeze or kill the process mid-task. The persistent notification
 * carries a Stop action, which is the one control that must always be reachable.
 *
 * Android 12+ forbids starting a foreground service from the background — callers must
 * therefore show the native overlay first (apps with a visible overlay window are exempt)
 * and treat [start] returning false as "tell the user to open Awaaz".
 */
class AwaazForegroundService : Service() {

  companion object {
    const val CHANNEL_ID = "awaaz_agent"
    private const val NOTIFICATION_ID = 1001

    private const val ACTION_START = "com.awaaz.app.action.START_PIPELINE"
    private const val ACTION_STOP = "com.awaaz.app.action.STOP_PIPELINE"
    private const val ACTION_USER_STOP = "com.awaaz.app.action.USER_STOP"
    private const val EXTRA_REASON = "reason"

    /** True while the service is running and holding its notification. */
    @Volatile
    var isRunning: Boolean = false
      private set

    /**
     * Starts the service with a [reason] shown in the notification.
     *
     * @return false when Android refused the start (background start restrictions, no
     *   notification permission on some OEMs) — never throws.
     */
    fun start(context: Context, reason: String): Boolean {
      val intent =
          Intent(context, AwaazForegroundService::class.java).apply {
            action = ACTION_START
            putExtra(EXTRA_REASON, reason)
          }
      return try {
        context.startForegroundService(intent)
        true
      } catch (t: Throwable) {
        AwaazLog.w("Could not start foreground service", t)
        false
      }
    }

    /** Stops the service if it is running. */
    fun stop(context: Context) {
      try {
        context.startService(
            Intent(context, AwaazForegroundService::class.java).apply { action = ACTION_STOP })
      } catch (t: Throwable) {
        // Service already gone; nothing to stop.
        AwaazLog.d("Foreground service stop ignored: ${t.message}")
      }
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        shutdown()
        return START_NOT_STICKY
      }
      ACTION_USER_STOP -> {
        RunLauncher.stop(this, "notification")
        shutdown()
        return START_NOT_STICKY
      }
    }

    val reason = intent?.getStringExtra(EXTRA_REASON) ?: getString(R.string.notification_agent_working)
    return try {
      startForegroundCompat(buildNotification(reason))
      acquireWakeLock()
      isRunning = true
      AwaazLog.i("Foreground service started: $reason")
      START_NOT_STICKY
    } catch (t: Throwable) {
      // Typically ForegroundServiceStartNotAllowedException or a missing mic grant.
      AwaazLog.e("startForeground failed", t)
      stopSelf()
      START_NOT_STICKY
    }
  }

  override fun onDestroy() {
    isRunning = false
    // Whatever ended the run, the user gets their microphone back.
    CallController.restore(this)
    releaseWakeLock()
    AwaazLog.i("Foreground service stopped")
    super.onDestroy()
  }

  private fun startForegroundCompat(notification: Notification) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      try {
        startForeground(NOTIFICATION_ID, notification, foregroundTypes())
      } catch (denied: SecurityException) {
        // Android 14+ can refuse the microphone type to a start from the background. The
        // run is still worth having: the recogniser may work, and typed runs need no mic.
        AwaazLog.w("Microphone service type refused; continuing without it", denied)
        startForeground(
            NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
      }
    } else {
      // API 26-28 has no typed foreground services.
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  /**
   * The manifest declares `microphone|specialUse`; the microphone type is only claimed when
   * RECORD_AUDIO is actually granted, because claiming it without the permission makes
   * Android 14+ reject the start outright.
   */
  private fun foregroundTypes(): Int {
    val special = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
    return if (AwaazPermissions.hasMicrophonePermission(this)) {
      special or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    } else {
      special
    }
  }

  private fun buildNotification(reason: String): Notification {
    val openApp =
        PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    val stop =
        PendingIntent.getService(
            this,
            1,
            Intent(this, AwaazForegroundService::class.java).apply { action = ACTION_USER_STOP },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    return NotificationCompat.Builder(this, CHANNEL_ID)
        .setContentTitle(getString(R.string.notification_agent_title))
        .setContentText(reason)
        .setSmallIcon(android.R.drawable.ic_btn_speak_now)
        .setOngoing(true)
        .setSilent(true)
        .setContentIntent(openApp)
        .addAction(0, getString(R.string.notification_action_stop), stop)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .build()
  }

  private fun acquireWakeLock() {
    if (wakeLock != null) return
    wakeLock =
        getSystemService(PowerManager::class.java)
            ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "awaaz:agent")
            ?.apply {
              setReferenceCounted(false)
              // Bounded so a wedged run can never drain the battery indefinitely.
              acquire(10 * 60 * 1000L)
            }
  }

  private fun releaseWakeLock() {
    wakeLock?.takeIf { it.isHeld }?.release()
    wakeLock = null
  }

  private fun shutdown() {
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }
}
