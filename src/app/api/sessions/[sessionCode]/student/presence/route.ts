import { getSession } from "@/lib/edie-store";
import { admitParticipant } from "@/lib/participant-admission";
import { NO_STORE_HEADERS } from "@/lib/student-session-state";

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/sessions/[sessionCode]/student/presence">,
) {
  const { sessionCode: sessionId } = await ctx.params;
  const session = await getSession(sessionId);

  if (!session) {
    return Response.json(
      { error: "Session not found." },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    participantId?: unknown;
  };

  try {
    const admission = await admitParticipant(
      session,
      typeof body.participantId === "string" ? body.participantId : "",
    );

    return Response.json(
      { admission, session: { isOpen: session.isOpen } },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "A valid participant identifier is required.",
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
}
