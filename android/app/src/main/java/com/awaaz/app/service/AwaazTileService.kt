package com.awaaz.app.service

import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import com.awaaz.app.bridge.AwaazEventBus
import com.awaaz.app.util.AwaazLog

/**
 * The Quick Settings trigger.
 *
 * A fallback for when the volume gesture is awkward — one-handed, gloved, or on an OEM
 * build that has claimed the volume keys for something else. Pulling down the shade and
 * tapping once is slower than a double press, but it always works.
 *
 * The tile reflects whether a run is in progress, so tapping it a second time stops the
 * run rather than starting a second one.
 */
class AwaazTileService : TileService() {

  override fun onStartListening() {
    super.onStartListening()
    refresh()
  }

  override fun onClick() {
    super.onClick()
    if (AwaazForegroundService.isRunning) {
      AwaazLog.i("Tile tapped while running: stop")
      AwaazEventBus.emit(AwaazEventBus.EVENT_STOP_REQUESTED, mapOf("source" to "tile"))
    } else {
      AwaazLog.i("Tile tapped: trigger")
      AwaazEventBus.emit(AwaazEventBus.EVENT_TRIGGER, mapOf("source" to "tile"))
    }
    refresh()
  }

  /** Mirrors the run state into the tile's label and active/inactive look. */
  private fun refresh() {
    val tile = qsTile ?: return
    val running = AwaazForegroundService.isRunning
    tile.state = if (running) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
    tile.label = if (running) "Awaaz · stop" else "Awaaz"
    runCatching { tile.updateTile() }
        .onFailure { AwaazLog.w("Could not update the tile", it) }
  }
}
