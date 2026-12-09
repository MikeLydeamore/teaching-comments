import { getPollResponse, getSession } from "@/lib/edie-store";
import { admitParticipant } from "@/lib/participant-admission";
import { buildStudentSessionState } from "@/lib/student-session-state";

// TODO: remove after 2027-01-31. Superseded by `./state` (shared, CDN-cached),
// `./presence` and `GET /api/polls/[id]/response`. Kept so student tabs that
// were open during the deploy keep working until they reload.
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/sessions/[sessionCode]/student">,
) {
  const { sessionCode } = await ctx.params;
  const session = await getSession(sessionCode);

  if (!session) {
    return Response.json({ error: "Session not found." }, { status: 404 });
  }

  const searchParams = new URL(request.url).searchParams;
  const participantId = searchParams.get("participantId") ?? "";
  let admission = null;

  if (searchParams.get("presence") === "1") {
    try {
      admission = await admitParticipant(session, participantId);
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : "A valid participant identifier is required." },
        { status: 400 },
      );
    }

    if (admission.status === "full") {
      return Response.json({
        admission,
        session: { isOpen: session.isOpen },
      });
    }
  }

  const state = await buildStudentSessionState(sessionCode, session);
  let selectedOptionIds: string[] = [];

  if (state.activePoll && participantId) {
    const response = await getPollResponse(state.activePoll.id, participantId).catch(() => null);
    selectedOptionIds = response?.optionIds ?? [];
  }

  return Response.json({
    activePoll: state.activePoll ? { ...state.activePoll, selectedOptionIds } : null,
    admission,
    session: state.session,
  });
}
