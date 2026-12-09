import { beforeEach, describe, expect, it, vi } from "vitest";

const { admitParticipantMock, getSessionMock } = vi.hoisted(() => ({
  admitParticipantMock: vi.fn(),
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/edie-store", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/participant-admission", () => ({
  admitParticipant: admitParticipantMock,
}));

// No path aliases under Vitest, so load the real helper through a relative path.
vi.mock("@/lib/student-session-state", () => import("../../../../../../lib/student-session-state"));

import { POST } from "./route";

const session = { id: "session-uuid", code: "room-1", isOpen: true };
const context = { params: Promise.resolve({ sessionCode: "session-uuid" }) };
const request = (body: unknown) =>
  new Request("https://example.test/api/sessions/session-uuid/student/presence", {
    method: "POST",
    body: JSON.stringify(body),
  });

beforeEach(() => {
  admitParticipantMock.mockReset();
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue(session);
});

describe("student presence route", () => {
  it("admits the participant without caching", async () => {
    admitParticipantMock.mockResolvedValue({
      status: "admitted",
      connectedParticipants: 1,
      limit: 30,
    });

    const response = await POST(request({ participantId: "participant_123" }), context as never);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(admitParticipantMock).toHaveBeenCalledWith(session, "participant_123");
    await expect(response.json()).resolves.toEqual({
      admission: { status: "admitted", connectedParticipants: 1, limit: 30 },
      session: { isOpen: true },
    });
  });

  it("reports a full session", async () => {
    admitParticipantMock.mockResolvedValue({
      status: "full",
      connectedParticipants: 30,
      limit: 30,
    });

    const response = await POST(request({ participantId: "participant_123" }), context as never);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      admission: { status: "full", connectedParticipants: 30, limit: 30 },
      session: { isOpen: true },
    });
  });

  it("rejects an invalid participant identifier", async () => {
    admitParticipantMock.mockRejectedValue(new Error("Invalid participant."));

    const response = await POST(request({ participantId: 42 }), context as never);

    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(admitParticipantMock).toHaveBeenCalledWith(session, "");
    await expect(response.json()).resolves.toEqual({ error: "Invalid participant." });
  });

  it("returns 404 for an unknown session", async () => {
    getSessionMock.mockResolvedValue(null);

    const response = await POST(request({ participantId: "participant_123" }), context as never);

    expect(response.status).toBe(404);
    expect(admitParticipantMock).not.toHaveBeenCalled();
  });
});
