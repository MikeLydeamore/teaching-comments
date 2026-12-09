import { beforeEach, describe, expect, it, vi } from "vitest";

const { getPoll, getPollResponse, getSession, requireParticipantAdmission, savePollResponse } = vi.hoisted(() => ({
  getPoll: vi.fn(),
  getPollResponse: vi.fn(),
  getSession: vi.fn(),
  requireParticipantAdmission: vi.fn(),
  savePollResponse: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => ({ value: "accepted" }) })),
}));
vi.mock("@/lib/edie-store", () => ({ getPoll, getPollResponse, getSession, savePollResponse }));
vi.mock("@/lib/student-consent-cookie", () => ({ studentConsentCookieName: () => "consent" }));
vi.mock("@/lib/participant-admission", () => ({ requireParticipantAdmission }));

import { GET, PUT } from "./route";

beforeEach(() => {
  getPoll.mockReset();
  getPollResponse.mockReset();
  getSession.mockReset();
  requireParticipantAdmission.mockReset();
  savePollResponse.mockReset();
  getPoll.mockResolvedValue({ id: "poll-1", sessionCode: "session-1" });
  getSession.mockResolvedValue({ id: "session-1" });
});

describe("poll participant capacity", () => {
  it("does not save a poll response when the session is full", async () => {
    requireParticipantAdmission.mockResolvedValue(Response.json(
      { code: "SESSION_CAPACITY_REACHED" },
      { status: 429 },
    ));

    const response = await PUT(new Request("https://example.test/api/polls/poll-1/response", {
      method: "PUT",
      body: JSON.stringify({ participantId: "participant_123", optionIds: ["option-1"] }),
    }), { params: Promise.resolve({ id: "poll-1" }) } as never);

    expect(response.status).toBe(429);
    expect(savePollResponse).not.toHaveBeenCalled();
  });
});

describe("participant poll selection", () => {
  const context = { params: Promise.resolve({ id: "poll-1" }) } as never;
  const get = (query = "?participantId=participant_123") =>
    GET(new Request(`https://example.test/api/polls/poll-1/response${query}`), context);

  it("returns the participant's saved selection without caching", async () => {
    getPollResponse.mockResolvedValue({ pollId: "poll-1", participantId: "participant_123", optionIds: ["b"] });

    const response = await get();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(getPollResponse).toHaveBeenCalledWith("poll-1", "participant_123");
    await expect(response.json()).resolves.toEqual({ optionIds: ["b"] });
  });

  it("returns an empty selection when the participant has not voted", async () => {
    getPollResponse.mockResolvedValue(null);

    const response = await get();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ optionIds: [] });
  });

  it("returns 404 for an unknown poll", async () => {
    getPoll.mockResolvedValue(null);

    const response = await get();

    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(getPollResponse).not.toHaveBeenCalled();
  });

  it("requires a participant identifier", async () => {
    const response = await get("");

    expect(response.status).toBe(400);
    expect(getPoll).not.toHaveBeenCalled();
  });

  it("rejects a malformed participant identifier", async () => {
    getPollResponse.mockRejectedValue(new Error("Invalid participant."));

    const response = await get("?participantId=bad");

    expect(response.status).toBe(400);
  });
});
