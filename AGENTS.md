<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Ed.ie (repo: teaching-comments)

A live classroom engagement app. Teachers run sessions inside hosted spaces. Students join anonymously and answer with text (Markdown + LaTeX), drawings, GIFs or images. Sessions also have polls, group questions, timers and results charts. Deployed on Vercel (`syd1`), styled with Tailwind CSS v4.

## Verify every change

```bash
npm run lint && npm run build && npm test
```

- `npm test` runs `vitest run src`. Tests sit next to their source as `*.test.ts(x)`.
- `workers/image-storage/` is a **separate npm project** (Cloudflare Worker + private R2) with its own `package.json`, tests and typecheck. Root commands do not cover it. Read its README before touching it: R2 stays fully private, lifecycle rules apply only to `pending/`, and secrets fail closed below 32 chars.

## Naming trap: route params

The folder names are left over from older naming and don't match what they hold:

| Path | `[sessionCode]` is | `[roomCode]` is |
|---|---|---|
| `src/app/host/[sessionCode]/…` | **space** code | session code |
| `src/app/spaces/[sessionCode]/…` | **space** code | session code |
| `src/app/api/sessions/[sessionCode]/…` | session **id** (UUID, `edie_sessions.id`) | – |

Pages destructure these as `const { sessionCode: spaceCode, roomCode } = await params`. Keep doing that. Session codes are unique only within a space, so look sessions up with `getSessionInSpace(spaceCode, code)`. `getSession(id)` takes the UUID.

## Routes (src/app/)

- `/join`: student entry. `/spaces/<space>[/<session>]`: student response page.
- `/host`: the teacher's spaces. `/host/<space>[/<session>]`: live dashboard. Sub-pages `poll`, `qr`, `results` and `submissions` are popout/display views.
- `/host/<space>/settings`: owner-only member and invitation management.
- `/host/organization`: plan, quota and seat management. `/host/profile`: username and profile. `/host/invitations`: pending space invites.
- `/admin/spaces`: gated by the `ADMIN_EMAILS` allow-list (verified emails).
- `/auth/login`: OAuth sign-in. `/help[/<slug>]`: help centre rendered from `content/help/*.md` (gray-matter frontmatter, via `src/lib/help-content.ts`). `/privacy`.
- `/api/maintenance/purge-deleted-spaces`: daily Vercel cron (`vercel.json`), needs `Authorization: Bearer $CRON_SECRET`. It hard-deletes spaces that were soft-deleted more than 30 days ago.

## Auth and access model

- Teachers sign in with Better Auth using Google, GitHub or Microsoft OAuth only. There are no passwords. A provider is enabled when both its client ID and secret are set.
- `getAuth()` in `src/lib/auth.ts` is lazy. Never construct the auth instance at module scope, or builds fail when secrets are missing.
- Teachers must choose a **username** (Better Auth `username` plugin) before they get any space access. `getSpaceRoleForUser` returns `null` without one, and `UsernameSetupGate` enforces it in the UI. Onboarding also creates a personal **organization**.
- Space membership lives in `edie_space_members`, keyed by **`user_id`** (not email), with roles `owner` (manages members) and `editor` (runs sessions). Invites are sent by email and stored in `edie_space_invitations` until accepted.
- Every space belongs to an organization (`edie_organizations`, `edie_organization_members`, `edie_subscriptions`).
- Students stay anonymous. Names, consent and presence are tracked in cookies (`student-*-cookie.ts`) and through Redis.
- Gates:
  - Pages use `resolveSpaceAccess(spaceCode)`, which returns `ok | unauthenticated | forbidden`. Redirect to `loginRedirectPath(...)` on unauthenticated and show `NoAccess` on forbidden.
  - Teacher API routes use `getAuthorizedTeacherSession(sessionId)`, which returns `{ response } | { session }`. If `response` is set, return it.
  - Both live in `src/lib/teacher-session-auth.ts`.
- Teacher/admin layouts set `export const dynamic = "force-dynamic"` because they read cookies.

## Entitlements (Community vs Cloud)

- `EDIE_DEPLOYMENT_MODE=community|cloud` (`src/lib/entitlements.ts`). Production must set it explicitly.
- Community has no app-level quotas. Cloud enforces per-plan (`free`/`pro`) limits on owned spaces, teacher seats and concurrent participants, configured by `EDIE_CLOUD_*_LIMIT` env vars.
- Store methods that grow usage take a limit argument (e.g. `createTeacherSpaceForOwner(..., ownedSpacesLimit)`). Exceeding it throws `EntitlementLimitError`.
- Concurrent participant admission (`participant-admission.ts`) uses a Redis Lua script.
- Design notes are in `docs/` (gitignored, local only).

## Storage

- `src/lib/edie-store.ts` exports thin wrappers that dispatch through `getStore()` to the local JSON store (`edie-local-store.ts`) or the Postgres store (`edie-neon-store.ts`). Backend selection (`edie-storage-backend.ts`): `EDIE_STORAGE_BACKEND=local|neon` if set, otherwise neon when `DATABASE_URL` is set, otherwise local.
- Adding a store method means updating three places: the `EdieStore` type in `edie-store-model.ts`, **both** backends, and the wrapper in `edie-store.ts`.
- Domain types, validators and size limits all live in `edie-store-model.ts`. Route handlers call these and must not re-validate. Examples: submissions ≤2000 chars, drawings ≤120 strokes, polls 2–8 options.
- Never send `SubmissionImageData` to client components. Map it to `SubmissionDto` instead.
- Local dev data is in `.data/edie-store.json` (gitignored). Delete it to reset. `STORE_DELAY_MS=1500 npm run dev` adds latency to every store call so you can test loading states.
- Auth tables are in Postgres at `AUTH_DATABASE_URL`, falling back to `DATABASE_URL`. For local dev, run `docker compose up -d` and then apply `database/auth-schema.sql`, which is generated by `tools/generate-auth-schema.mjs`.

## Database (database/)

- `schema.sql` is the full fresh-install schema. All tables are prefixed `edie_`. `db-app-role.sql` creates the least-privilege `edie_app` role.
- `add-*`, `prepare-*`, `finish-*`, `drop-*`, `remove-*`, `require-*` and `migrate-*` files are incremental migrations for existing installs. A schema change needs **both** an update to `schema.sql` and a new migration file. Apply grants for any new table.
- Maintenance CLIs: `npm run reconcile-images` (compares R2 objects with DB references) and `npm run migrate-organizations`.

## Realtime

`REDIS_URL` (ioredis, listed in `serverExternalPackages`) powers live submission-view updates over SSE (`submission-view/events` route) and participant presence/admission. Redis carries only invalidations and presence; Postgres is the source of truth.

- Community: Redis is optional. Without it, dashboards poll every three seconds, so features must still work without Redis.
- Cloud: `REDIS_URL` is required for atomic participant admission. If Redis fails at runtime, admission fails open so a class isn't interrupted.

## Testing patterns

- Server-only modules need `vi.mock("server-only", () => ({}))`.
- Neon store tests use a hoisted query mock that pattern-matches SQL statement prefixes (e.g. `SELECT`, `INSERT INTO edie_submissions`). Follow this idiom.
- Route handlers use `ctx: RouteContext<"/api/...">` and `await ctx.params`.

## Environment variables

`.env.example` is the authoritative list. Key rules:

- Production requires `BETTER_AUTH_SECRET` (≥32 chars), `BETTER_AUTH_URL`, `DATABASE_URL`, `EDIE_DEPLOYMENT_MODE` and at least one complete OAuth pair. `CRON_SECRET` (≥16 chars) is needed for the purge cron.
- `DATABASE_URL` and every secret are server-only. Never give them a `NEXT_PUBLIC_` prefix. `NEXT_PUBLIC_GIPHY_API_KEY` is browser-exposed by design.
- Image uploads fail closed unless all of `IMAGE_UPLOADS_ENABLED=true`, `IMAGE_WORKER_URL`, `IMAGE_WORKER_SERVICE_TOKEN` and `IMAGE_TICKET_SECRET` are set (secrets ≥32 chars).

## UI conventions (host/admin pages)

Copy existing patterns before inventing new ones. Reference implementations:

- `src/app/host/page.tsx` (host root)
- `src/app/host/TeacherSpaceDashboard.tsx` (hosted space)
- `src/app/host/[sessionCode]/settings/page.tsx` (manage access)
- `src/app/host/[sessionCode]/TeacherDashboard.tsx` (session dashboard header)
- `src/app/admin/spaces/page.tsx` (admin)

Rules:

- **Shell:** `min-h-screen bg-slate-100 px-5 py-8` with `mx-auto max-w-5xl`. Use `max-w-7xl` only for dense live dashboards. No gradients, coloured top strips or hero treatments.
- **Breadcrumb:** every authenticated page starts with one: `mb-4 flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-500`.
  - Root pages show a single label (`Your spaces` or `Admin`).
  - Nested pages link each parent with the existing chevron SVG.
  - The current item uses `text-slate-700`.
  - Avoid overlapping the fixed account portrait on mobile.
- **Header card:** `rounded-md border border-slate-200 bg-white p-6 shadow-sm`.
  - Kicker: `text-sm font-medium uppercase tracking-[0.18em] text-teal-700`.
  - Title: `mt-3 text-4xl font-semibold tracking-normal text-slate-950`.
  - Supporting text: `mt-2 text-sm leading-6 text-slate-600`.
  - Actions are grouped on the right. Sign-out lives only in `AccountMenu`.
- **Sections:** `mt-4 rounded-md border border-slate-200 bg-white p-5 shadow-sm`. Nested cards also use `rounded-md`, never another radius.
- **Controls:**
  - Primary buttons use the existing slate style. Secondary buttons are bordered white with teal hover.
  - Switches use the established label-plus-slider.
  - Session access appears as `Accepting responses` in the header action group.
  - Use `QR popout` only. Don't add an inline QR panel.
- Interactive components need `"use client"`. Several presentational components in `src/components/` are server-safe and don't have it, so don't add it to them unnecessarily.
- **Language:** the product is always `Ed.ie`, never `Ed`. Say "hosted space", not "teaching space". Show OAuth portraits with an initials fallback. Students get no account UI.
- **Visual QA:** check desktop, 390px mobile and at least one dark theme (`ThemeSelector`). For substantial visual changes, take Playwright screenshots (Playwright is a devDependency).
- If you change user-facing behaviour, update the matching article in `content/help/`.
