#!/usr/bin/env node
/**
 * Simulates N students polling a live session, to measure what student
 * live updates cost before and after the stage 1 split
 * (docs/student-polling-cost-plan.md).
 *
 * RUN THIS AGAINST A PREVIEW DEPLOYMENT, NEVER PRODUCTION. It generates real
 * traffic, real Redis presence and (with --submissions) real submissions.
 *
 *   npm run load-test-students -- --base-url https://<preview>.vercel.app \
 *     --session <session-uuid> [--students 100] [--duration 5m] \
 *     [--bypass-token <token>] [--submissions 2] [--legacy]
 *
 * Options:
 *   --base-url      Deployment origin.                       (required)
 *   --session       Session UUID (edie_sessions.id), not the short session code. (required)
 *   --students      Simulated students.                      (default 100)
 *   --duration      Run time: 90, 90s, 5m or 1h.             (default 2m)
 *   --bypass-token  Vercel "Protection Bypass for Automation" secret, sent as
 *                   x-vercel-protection-bypass. Also read from VERCEL_AUTOMATION_BYPASS_SECRET.
 *   --submissions   Text submissions each student sends at random times. (default 0)
 *   --legacy        Drive the old GET /student?participantId=…&presence=1 pattern
 *                   instead of /student/state + /student/presence, for the "before" run.
 *
 * The session must be open, and in Cloud mode its participant limit must
 * allow --students, or most students will sit on "full".
 *
 * Measuring cost: run once with --legacy and once without, with the same
 * students and duration, and note the times. Then compare, for each window,
 * Vercel's usage dashboard (function invocations, active CPU, edge requests)
 * and Neon's compute hours. The x-vercel-cache hit share below shows how much
 * of the state traffic the CDN absorbed.
 */
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

const STATE_MIN_MS = 2_500;
const STATE_JITTER_MS = 1_000;
const PRESENCE_INTERVAL_MS = 15_000;
const LEGACY_PRESENCE_INTERVAL_MS = 10_000;

function usage(message) {
  if (message) console.error(`Error: ${message}\n`);
  console.error(
    "Usage: npm run load-test-students -- --base-url <url> --session <uuid> " +
      "[--students 100] [--duration 2m] [--bypass-token <token>] [--submissions 0] [--legacy]",
  );
  process.exit(1);
}

export function parseDuration(value) {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(String(value).trim());
  if (!match) throw new Error(`Invalid duration "${value}".`);
  const factor = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }[match[2] ?? "s"];
  return Math.round(Number(match[1]) * factor);
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

/** Same format as getOrCreatePollParticipantId in the browser. */
const participantId = () => randomUUID();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jitter = () => STATE_MIN_MS + Math.floor(Math.random() * STATE_JITTER_MS);

function createStats() {
  return { total: 0, byRoute: new Map(), statuses: new Map(), latencies: [], cache: new Map(), errors: 0 };
}

function record(stats, route, status, ms, cache) {
  stats.total += 1;
  stats.byRoute.set(route, (stats.byRoute.get(route) ?? 0) + 1);
  stats.statuses.set(status, (stats.statuses.get(status) ?? 0) + 1);
  stats.latencies.push(ms);
  if (route === "state" || route === "legacy") {
    const key = cache ?? "(none)";
    stats.cache.set(key, (stats.cache.get(key) ?? 0) + 1);
  }
}

async function main() {
  let args;
  try {
    ({ values: args } = parseArgs({
      options: {
        "base-url": { type: "string" },
        session: { type: "string" },
        students: { type: "string", default: "100" },
        duration: { type: "string", default: "2m" },
        "bypass-token": { type: "string" },
        submissions: { type: "string", default: "0" },
        legacy: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    }));
  } catch (error) {
    usage(error.message);
  }
  if (args.help) usage();
  if (!args["base-url"]) usage("--base-url is required.");
  if (!args.session) usage("--session is required.");

  const baseUrl = new URL(args["base-url"]);
  const sessionId = encodeURIComponent(args.session);
  const students = Number.parseInt(args.students, 10);
  const submissionsPerStudent = Number.parseInt(args.submissions, 10);
  const durationMs = parseDuration(args.duration);
  const legacy = args.legacy;
  const bypassToken = args["bypass-token"] ?? process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (!Number.isInteger(students) || students < 1) usage("--students must be a positive integer.");
  if (!Number.isInteger(submissionsPerStudent) || submissionsPerStudent < 0) usage("--submissions must be 0 or more.");

  const baseHeaders = { "user-agent": "edie-load-test" };
  if (bypassToken) baseHeaders["x-vercel-protection-bypass"] = bypassToken;

  const stats = createStats();
  const deadline = Date.now() + durationMs;
  const url = (path) => new URL(path, baseUrl);

  async function timed(route, input, init = {}) {
    const started = performance.now();
    try {
      const response = await fetch(input, {
        ...init,
        headers: { ...baseHeaders, ...init.headers },
        signal: AbortSignal.timeout(15_000),
      });
      const body = await response.text();
      record(stats, route, response.status, performance.now() - started, response.headers.get("x-vercel-cache"));
      return { status: response.status, body };
    } catch {
      stats.errors += 1;
      record(stats, route, "network-error", performance.now() - started, null);
      return null;
    }
  }

  async function student(index) {
    const id = participantId();
    // The consent cookie the join flow sets; submissions are refused without it.
    const cookie = `edie_student_consent_${args.session}=accepted`;
    const submitAt = Array.from({ length: submissionsPerStudent }, () => Date.now() + Math.random() * durationMs).sort();
    let lastPresence = 0;

    // Spread joins over the first refresh interval, like a class arriving.
    await sleep(Math.random() * STATE_MIN_MS);

    while (Date.now() < deadline) {
      const now = Date.now();

      if (legacy) {
        const query = new URLSearchParams({ participantId: id });
        if (now - lastPresence >= LEGACY_PRESENCE_INTERVAL_MS) {
          query.set("presence", "1");
          lastPresence = now;
        }
        await timed("legacy", url(`/api/sessions/${sessionId}/student?${query}`));
      } else {
        const tasks = [timed("state", url(`/api/sessions/${sessionId}/student/state`))];
        if (now - lastPresence >= PRESENCE_INTERVAL_MS) {
          lastPresence = now;
          tasks.push(
            timed("presence", url(`/api/sessions/${sessionId}/student/presence`), {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ participantId: id }),
            }),
          );
        }
        await Promise.all(tasks);
      }

      while (submitAt.length && submitAt[0] <= Date.now()) {
        submitAt.shift();
        await timed("submission", url(`/api/sessions/${sessionId}/submissions`), {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            text: `Load test response from student ${index + 1}`,
            studentName: `Load test ${index + 1}`,
            participantId: id,
            drawingData: null,
            gifData: null,
            website: "",
          }),
        });
      }

      await sleep(jitter());
    }
  }

  console.log(
    `Simulating ${students} students for ${Math.round(durationMs / 1000)} s against ${baseUrl.origin} ` +
      `(${legacy ? "legacy /student" : "/student/state + /student/presence"})…`,
  );
  const progress = setInterval(() => {
    const left = Math.max(0, Math.round((deadline - Date.now()) / 1000));
    console.log(`  ${stats.total} requests so far, ${left} s left`);
  }, 15_000);
  const started = Date.now();
  await Promise.all(Array.from({ length: students }, (_, index) => student(index)));
  clearInterval(progress);
  report(stats, (Date.now() - started) / 1000, students);
}

function report(stats, seconds, students) {
  const sorted = [...stats.latencies].sort((a, b) => a - b);
  const line = (label, value) => console.log(`  ${label.padEnd(22)} ${value}`);
  const ms = (value) => `${value.toFixed(0)} ms`;

  console.log("\nResults");
  line("Duration", `${seconds.toFixed(1)} s`);
  line("Total requests", stats.total);
  line("Requests / s", (stats.total / seconds).toFixed(1));
  line("Per student-hour", Math.round((stats.total / students) * (3600 / seconds)));
  console.log("\nBy route");
  for (const [route, count] of stats.byRoute) line(route, count);
  console.log("\nStatus codes");
  for (const [status, count] of [...stats.statuses].sort()) line(String(status), count);
  console.log("\nLatency (all routes)");
  line("p50", ms(percentile(sorted, 50)));
  line("p95", ms(percentile(sorted, 95)));
  line("p99", ms(percentile(sorted, 99)));
  const cacheTotal = [...stats.cache.values()].reduce((sum, count) => sum + count, 0);
  if (cacheTotal) {
    console.log("\nx-vercel-cache (state requests)");
    for (const [value, count] of stats.cache) line(value, `${count} (${((count / cacheTotal) * 100).toFixed(1)}%)`);
    const hits = (stats.cache.get("HIT") ?? 0) + (stats.cache.get("STALE") ?? 0);
    line("CDN hit share", `${((hits / cacheTotal) * 100).toFixed(1)}% (HIT + STALE)`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
