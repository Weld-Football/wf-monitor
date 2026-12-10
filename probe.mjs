// External availability probe. Runs on GitHub's schedule, outside the monitored service's own
// infrastructure, and reports to a heartbeat monitoring service, which alerts when a report says
// "down" or when reports stop arriving.
//
// Everything sensitive comes from environment variables (GitHub secrets) and is never printed:
// addresses, the health-check token and the report addresses. Logs say only "ok" or "down".
// Provider-independent: any service with a success URL and a failure URL works.

export const TIMEOUT_MS = 10_000;
export const RECHECK_DELAY_MS = 20_000;
export const OK_KEYWORD = "WF_HEALTH_OK";

const REQUIRED = ["SITE_URL", "HEALTH_URL", "HEALTH_TOKEN", "REPORT_URL", "REPORT_FAIL_URL"];

/** Reads and checks the configuration; names missing settings, never their values. */
export function readConfig(env) {
  const missing = REQUIRED.filter((k) => !env[k]);
  if (missing.length) throw new Error(`Missing settings: ${missing.join(", ")}`);
  const notHttps = REQUIRED.filter((k) => k.endsWith("_URL") && !String(env[k]).startsWith("https://"));
  if (notHttps.length) throw new Error(`These settings must start with https://: ${notHttps.join(", ")}`);
  return Object.fromEntries(REQUIRED.map((k) => [k, String(env[k])]));
}

async function request(fetchImpl, url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, redirect: "follow" });
  } finally {
    clearTimeout(timer);
  }
}

/** Why a request failed, in words that never include the address or the error text. */
function failure(error) {
  return error?.name === "AbortError" ? "no answer within 10 s" : "could not connect";
}

/** One look at the website and the protected health check. */
export async function probeOnce(config, fetchImpl = fetch) {
  const result = { website: "down", database: "unknown", bot: "unknown", jobs: "unknown", notes: [] };
  try {
    const r = await request(fetchImpl, config.SITE_URL);
    result.website = r.ok ? "ok" : "down";
    if (!r.ok) result.notes.push(`website: HTTP ${r.status}`);
  } catch (e) {
    result.notes.push(`website: ${failure(e)}`);
  }
  try {
    const r = await request(fetchImpl, config.HEALTH_URL, {
      headers: { authorization: `Bearer ${config.HEALTH_TOKEN}` },
    });
    if (r.status === 401) result.notes.push("health check: token refused");
    const body = await r.json().catch(() => null);
    const word = (v) => (v === "ok" || v === "down" ? v : "unknown");
    if (body && typeof body === "object") {
      result.database = word(body.database);
      result.bot = word(body.bot);
      result.jobs = word(body.jobs);
    }
    if (!(r.status === 200 && body?.status === OK_KEYWORD)) result.notes.push(`health check: HTTP ${r.status}`);
  } catch (e) {
    result.notes.push(`health check: ${failure(e)}`);
  }
  result.healthy =
    result.website === "ok" && result.database === "ok" && result.bot === "ok" && result.jobs === "ok";
  return result;
}

/** The short report sent to the monitoring service (and printed): no addresses, no secrets. */
export function summary(result) {
  const lines = [
    `website: ${result.website}`,
    `database: ${result.database}`,
    `WF Bot: ${result.bot}`,
    `scheduled jobs: ${result.jobs}`,
    ...result.notes,
  ];
  return `${result.healthy ? "ALL OK" : "PROBLEM"}\n${lines.join("\n")}`;
}

/** Probe, re-check once after a short wait if anything looks down (avoids one-off false alarms), report. */
export async function run(env, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log } = {}) {
  const config = readConfig(env);
  let result = await probeOnce(config, fetchImpl);
  if (!result.healthy) {
    await sleep(RECHECK_DELAY_MS);
    result = await probeOnce(config, fetchImpl);
  }
  const text = summary(result);
  // Actions logs of a public repository are public: say only whether all is well. The detail goes to the private report.
  log(result.healthy ? "ok" : "problem");
  const target = result.healthy ? config.REPORT_URL : config.REPORT_FAIL_URL;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await request(fetchImpl, target, { method: "POST", body: text });
      if (r.ok) {
        log("reported");
        return { reported: true, healthy: result.healthy };
      }
      log(`report refused (HTTP ${r.status}), attempt ${attempt}`);
    } catch (e) {
      log(`report failed (${failure(e)}), attempt ${attempt}`);
    }
  }
  // The monitoring service alerts on the missing report, so this is still detected.
  return { reported: false, healthy: result.healthy };
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/probe.mjs")) {
  run(process.env)
    .then((r) => process.exit(r.reported ? 0 : 1))
    .catch((e) => {
      // Configuration problems only (their messages name settings, never values).
      console.log(`probe not run: ${e.message}`);
      process.exit(1);
    });
}
