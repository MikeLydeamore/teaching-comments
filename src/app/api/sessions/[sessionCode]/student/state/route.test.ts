import { beforeEach, describe, expect, it, vi } from "vitest";

const { getActivePollMock, getPollResponseMock, getSessionMock } = vi.hoisted(() => ({
  getActivePollMock: vi.fn(),
  getPollResponseMock: vi.fn(),
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/edie-store", () => ({
  getActivePoll: getActivePollMock,
  getPollResponse: getPollResponseMock,
  getSession: getSessionMock,
}));

// No path aliases under Vitest, so load the real helper through a relative path.
vi.mock("@/lib/student-session-state", () => import("../../../../../../lib/student-session-state"));

import { GET } from "./route";

const session = {
  code: "room-1",
  drawingInputEnabled: true,
  gifInputEnabled: false,
  id: "session-uuid",
  imageEmbedsEnabled: true,
  imageInputEnabled: false,
  isOpen: true,
  prompt: "Prompt",
  textInputEnabled: true,
  timerDurationSeconds: 30,
  timerEndsAt: null,
  title: "Internal title",
  submissionsScreeningEnabled: true,
};
const future = () => new Date(Date.now() + 60_000).toISOString();
const past = () => new Date(Date.now() - 1_000).toISOString();
const poll = (overrides: Record<string, unknown> = {}) => ({
  id: "poll-1",
  sessionCode: "session-uuid",
  question: "Which?",
  selectionMode: "single",
  options: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
  correctOptionIds: ["b"],
  solutionRevealed: false,
  status: "active",
  durationSeconds: 60,
  startedAt: past(),
  endsAt: future(),
  votingEndedAt: null,
  endedAt: null,
  createdAt: past(),
  updatedAt: past(),
  ...overrides,
});
const context = { params: Promise.resolve({ sessionCode: "session-uuid" }) };
const request = () =>
  new Request("https://example.test/api/sessions/session-uuid/student/state");

beforeEach(() => {
  getActivePollMock.mockReset();
  getPollResponseMock.mockReset();
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue(session);
  getActivePollMock.mockResolvedValue(null);
});

describe("shared student state route", () => {
  it("returns only the shared session fields with CDN cache headers", async () => {
    const response = await GET(request(), context as never);

    expect(response.status).toBe(200);
    expect(response.headers.get("CDN-Cache-Control")).toBe(
      "public, max-age=2, stale-while-revalidate=5",
    );
    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=0, must-revalidate",
    );
    await expect(response.json()).resolves.toEqual({
      activePoll: null,
      session: {
        code: "room-1",
        isOpen: true,
        prompt: "Prompt",
        textInputEnabled: true,
        gifInputEnabled: false,
        drawingInputEnabled: true,
        imageInputEnabled: false,
        imageEmbedsEnabled: true,
        timerDurationSeconds: 30,
        timerEndsAt: null,
      },
    });
  });

  it("carries no per-student data and never reads a poll response", async () => {
    getActivePollMock.mockResolvedValue(poll());

    const payload = await (await GET(request(), context as never)).json();

    expect(payload).not.toHaveProperty("admission");
    expect(payload.activePoll).not.toHaveProperty("selectedOptionIds");
    expect(getPollResponseMock).not.toHaveBeenCalled();
  });

  it("hides correct answers until the solution is revealed", async () => {
    getActivePollMock.mockResolvedValue(poll());

    const payload = await (await GET(request(), context as never)).json();

    expect(payload.activePoll).toMatchObject({
      id: "poll-1",
      correctOptionIds: [],
      solutionRevealed: false,
    });
  });

  it.each([
    ["the teacher reveals it", { solutionRevealed: true }],
    ["voting has ended", { votingEndedAt: past() }],
    ["the poll timer has run out", { endsAt: past() }],
  ])("shows correct answers once %s", async (_label, overrides) => {
    getActivePollMock.mockResolvedValue(poll(overrides));

    const payload = await (await GET(request(), context as never)).json();

    expect(payload.activePoll).toMatchObject({
      correctOptionIds: ["b"],
      solutionRevealed: true,
    });
  });

  it("returns no poll while the session is closed", async () => {
    getSessionMock.mockResolvedValue({ ...session, isOpen: false });
    getActivePollMock.mockResolvedValue(poll());

    const payload = await (await GET(request(), context as never)).json();

    expect(payload.activePoll).toBeNull();
    expect(payload.session.isOpen).toBe(false);
  });

  it("returns an uncached 404 for an unknown session", async () => {
    getSessionMock.mockResolvedValue(null);

    const response = await GET(request(), context as never);

    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("CDN-Cache-Control")).toBeNull();
  });
});
