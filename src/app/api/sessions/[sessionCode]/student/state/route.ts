import { getSession } from "@/lib/edie-store";
import {
  NO_STORE_HEADERS,
  STUDENT_STATE_CACHE_HEADERS,
  buildStudentSessionState,
} from "@/lib/student-session-state";

/**
 * Session state shared by every student, cached briefly at the CDN.
 * Do not read cookies, headers or search params here: the response is
 * shared between students and anything per-request would leak or break
 * caching. Per-student data lives in `../presence` and `/api/polls/[id]/response`.
 */
export async function GET(
  _request: Request,
  ctx: RouteContext<"/api/sessions/[sessionCode]/student/state">,
) {
  const { sessionCode: sessionId } = await ctx.params;
  const session = await getSession(sessionId);

  if (!session) {
    return Response.json(
      { error: "Session not found." },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  return Response.json(await buildStudentSessionState(sessionId, session), {
    headers: STUDENT_STATE_CACHE_HEADERS,
  });
}
