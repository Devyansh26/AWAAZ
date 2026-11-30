package com.awaaz.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import com.awaaz.app.bridge.AwaazPackage
import com.awaaz.app.call.CallController
import com.awaaz.app.service.AwaazForegroundService
import com.awaaz.app.voice.TtsController
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost

/**
 * Application entry point for Awaaz — a voice-first AI companion that operates
 * smartphone apps through natural, hands-free conversation.
 *
 * Hosts the React Native runtime (UI + agent brain) and registers [AwaazPackage],
 * the single native module through which the JS agent reaches Android system APIs.
 */
class AwaazApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
        context = applicationContext,
        packageList =
            PackageList(this).packages.apply {
              // Awaaz's own bridge is linked manually; it lives in the app, not in a library.
              add(AwaazPackage())
            },
    )
  }

  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
    createAgentNotificationChannel()
    CallController.restore(this)
    // Warm the speech engine now, so the first sentence is not the one that waits for it.
    TtsController.get(this)
  }

  /**
   * The foreground service that keeps the agent loop alive needs its channel to exist
   * before the service can post its notification, so it is created at process start.
   */
  private fun createAgentNotificationChannel() {
    val manager = getSystemService(NotificationManager::class.java) ?: return
    val channel =
        NotificationChannel(
                AwaazForegroundService.CHANNEL_ID,
                getString(R.string.notification_channel_agent_name),
                NotificationManager.IMPORTANCE_LOW,
            )
            .apply {
              description = getString(R.string.notification_channel_agent_description)
              setShowBadge(false)
            }
    manager.createNotificationChannel(channel)
  }
}
