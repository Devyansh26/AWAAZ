package com.awaaz.app.actions

/**
 * Outcome of a single action.
 *
 * Every action returns one of these rather than throwing: the agent has to be able to read
 * a failure, reason about it and try something else, which it cannot do with an exception.
 * [errorType] is the machine-readable part the loop branches on; [message] is for the LLM
 * and the logs.
 */
data class ActionResult(
    val success: Boolean,
    val message: String,
    val errorType: ErrorType? = null,
    /** Extra detail some actions return, e.g. the package that was launched. */
    val data: Map<String, Any?> = emptyMap(),
) {
  /** Why an action failed. The agent treats each of these differently. */
  enum class ErrorType {
    /** The snapshot the action quoted is no longer the current one. Re-read the screen. */
    STALE_SNAPSHOT,
    /** The node id is not in that snapshot. */
    NODE_NOT_FOUND,
    /** The node is gone from the window — the screen moved under us. */
    NODE_DETACHED,
    /** Nothing in the node's ancestry can be clicked, and the gesture fallback failed. */
    NOT_ACTIONABLE,
    /** No installed app matched the name. `data["candidates"]` lists near misses. */
    APP_NOT_FOUND,
    /** Awaaz's accessibility service is not bound. */
    NO_SERVICE,
    /** Refused: Awaaz never types into password fields. */
    PASSWORD_FIELD,
    /** Refused by the blocklist. */
    BLOCKED,
    /** The gesture was dispatched but the system reported it cancelled. */
    GESTURE_FAILED,
    /** Nothing happened within the time allowed. */
    TIMEOUT,
    /** Anything unexpected. */
    INTERNAL,
  }

  /** Shape handed across the bridge; mirrored by `ActionResult` in `src/native/types.ts`. */
  fun toMap(): Map<String, Any?> =
      mapOf(
          "success" to success,
          "message" to message,
          "errorType" to errorType?.name,
      ) + data

  companion object {
    fun ok(message: String, data: Map<String, Any?> = emptyMap()) =
        ActionResult(true, message, null, data)

    fun fail(
        errorType: ErrorType,
        message: String,
        data: Map<String, Any?> = emptyMap(),
    ) = ActionResult(false, message, errorType, data)
  }
}
