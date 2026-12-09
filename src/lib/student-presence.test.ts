import { describe, expect, it } from "vitest";
import {
  STUDENT_PRESENCE_HEARTBEAT_INTERVAL_MS,
  studentPresenceHeartbeatIsDue,
  studentStateRefreshDelayMs,
} from "./student-presence";

describe("student presence heartbeat", () => {
  it("fits inside the 25 second presence window with one miss to spare", () => {
    expect(STUDENT_PRESENCE_HEARTBEAT_INTERVAL_MS).toBe(15_000);
  });

  it("is due immediately and then at most once every fifteen seconds", () => {
    expect(studentPresenceHeartbeatIsDue(null, 1_000)).toBe(true);
    expect(studentPresenceHeartbeatIsDue(1_000, 15_999)).toBe(false);
    expect(
      studentPresenceHeartbeatIsDue(
        1_000,
        1_000 + STUDENT_PRESENCE_HEARTBEAT_INTERVAL_MS,
      ),
    ).toBe(true);
  });
});

describe("student state refresh delay", () => {
  it("stays within 2.5–3.5 seconds", () => {
    expect(studentStateRefreshDelayMs(0)).toBe(2_500);
    expect(studentStateRefreshDelayMs(0.5)).toBe(3_000);
    expect(studentStateRefreshDelayMs(1)).toBe(3_499);
    expect(studentStateRefreshDelayMs(-1)).toBe(2_500);
  });
});
