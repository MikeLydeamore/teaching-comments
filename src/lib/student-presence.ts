/**
 * How often an admitted student re-announces presence. The server counts a
 * participant as present for 25 s (`PRESENCE_ACTIVE_WINDOW_MS`), so one
 * missed heartbeat is tolerated.
 */
export const STUDENT_PRESENCE_HEARTBEAT_INTERVAL_MS = 15_000;

/** Students refresh the shared session state every 2.5–3.5 s. */
export const STUDENT_STATE_REFRESH_MIN_MS = 2_500;
export const STUDENT_STATE_REFRESH_JITTER_MS = 1_000;

export function studentStateRefreshDelayMs(random = Math.random()) {
  return (
    STUDENT_STATE_REFRESH_MIN_MS +
    Math.floor(Math.min(Math.max(random, 0), 0.999999) * STUDENT_STATE_REFRESH_JITTER_MS)
  );
}

export function studentPresenceHeartbeatIsDue(
  lastHeartbeatAt: number | null,
  currentTime: number,
) {
  return (
    lastHeartbeatAt === null ||
    currentTime - lastHeartbeatAt >= STUDENT_PRESENCE_HEARTBEAT_INTERVAL_MS
  );
}
