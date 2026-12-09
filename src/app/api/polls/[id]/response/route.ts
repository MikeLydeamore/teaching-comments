import { cookies } from "next/headers";
import {
  getPoll,
  getPollResponse,
  getSession,
  savePollResponse,
} from "@/lib/edie-store";
import { studentConsentCookieName } from "@/lib/student-consent-cookie";
import { requireParticipantAdmission } from "@/lib/participant-admission";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** A participant's own saved selection. Fetched once per poll, not every refresh. */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/polls/[id]/response">,
) {
  const { id } = await ctx.params;
  const participantId =
    new URL(request.url).searchParams.get("participantId") ?? "";

  if (!participantId) {
    return Response.json(
      { error: "A valid participant identifier is required." },
      { status: 400, headers: NO_STORE },
    );
  }

  const poll = await getPoll(id);

  if (!poll) {
    return Response.json(
      { error: "Poll not found." },
      { status: 404, headers: NO_STORE },
    );
  }

  try {
    const response = await getPollResponse(poll.id, participantId);

    return Response.json(
      { optionIds: response?.optionIds ?? [] },
      { headers: NO_STORE },
    );
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "A valid participant identifier is required.",
      },
      { status: 400, headers: NO_STORE },
    );
  }
}

export async function PUT(
  request: Request,
  ctx: RouteContext<"/api/polls/[id]/response">,
) {
  const { id } = await ctx.params;
  const poll = await getPoll(id);
  const session = poll ? await getSession(poll.sessionCode) : null;

  if (!poll || !session) {
    return Response.json({ error: "Poll not found." }, { status: 404 });
  }

  const cookieStore = await cookies();

  if (
    cookieStore.get(studentConsentCookieName(poll.sessionCode))?.value !==
    "accepted"
  ) {
    return Response.json(
      { error: "Please join the session before answering." },
      { status: 403 },
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    optionIds?: unknown[];
    participantId?: string;
  };

  try {
    const capacityResponse = await requireParticipantAdmission(
      session,
      String(body.participantId ?? ""),
    );
    if (capacityResponse) return capacityResponse;

    const response = await savePollResponse(
      poll.id,
      String(body.participantId ?? ""),
      Array.isArray(body.optionIds) ? body.optionIds.map(String) : [],
    );

    if (!response) {
      return Response.json({ error: "Poll not found." }, { status: 404 });
    }

    return Response.json({ response });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Could not save answer." },
      { status: 400 },
    );
  }
}
