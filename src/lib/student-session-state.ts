import {
  getActivePoll,
  type ParticipantPoll,
  type Session,
} from "@/lib/edie-store";

/** The active poll as every student sees it, before their own selection is added. */
export type SharedParticipantPoll = Omit<ParticipantPoll, "selectedOptionIds">;

export type StudentSessionState = {
  activePoll: SharedParticipantPoll | null;
  session: {
    code: string;
    isOpen: boolean;
    prompt: string;
    textInputEnabled: boolean;
    gifInputEnabled: boolean;
    drawingInputEnabled: boolean;
    imageInputEnabled: boolean;
    imageEmbedsEnabled: boolean;
    timerDurationSeconds: number;
    timerEndsAt: string | null;
  };
};

/**
 * Shared CDN rules for the student state route. Browsers always revalidate;
 * shared caches (Vercel's CDN, or any RFC 9213 CDN in front of Community)
 * may reuse a response for two seconds and serve it stale for five more
 * while refreshing it in the background.
 */
export const STUDENT_STATE_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=0, must-revalidate",
  "CDN-Cache-Control": "public, max-age=2, stale-while-revalidate=5",
} as const;

export const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

/**
 * Builds the part of a student's live view that is identical for everyone
 * in the session. It must never include anything about a particular
 * participant, because the response is cached and shared at the CDN.
 */
export async function buildStudentSessionState(
  sessionId: string,
  session: Session,
  now = Date.now(),
): Promise<StudentSessionState> {
  const poll = session.isOpen
    ? await getActivePoll(sessionId).catch(() => null)
    : null;
  let activePoll: SharedParticipantPoll | null = null;

  if (poll) {
    const solutionRevealed =
      poll.solutionRevealed ||
      poll.votingEndedAt !== null ||
      new Date(poll.endsAt).getTime() <= now;
    activePoll = {
      ...poll,
      solutionRevealed,
      correctOptionIds: solutionRevealed ? poll.correctOptionIds : [],
    };
  }

  return {
    activePoll,
    session: {
      code: session.code,
      isOpen: session.isOpen,
      prompt: session.prompt,
      textInputEnabled: session.textInputEnabled,
      gifInputEnabled: session.gifInputEnabled,
      drawingInputEnabled: session.drawingInputEnabled,
      imageInputEnabled: session.imageInputEnabled,
      imageEmbedsEnabled: session.imageEmbedsEnabled,
      timerDurationSeconds: session.timerDurationSeconds,
      timerEndsAt: session.timerEndsAt,
    },
  };
}
