import assert from "node:assert/strict";
import { test } from "node:test";
import { OK_KEYWORD, probeOnce, readConfig, run, summary } from "./probe.mjs";

const env = {
  SITE_URL: "https://site.example",
  HEALTH_URL: "https://site.example/api/health",
  HEALTH_TOKEN: "test-token-value-0123456789-abcdefghij",
  REPORT_URL: "https://report.example/ok",
  REPORT_FAIL_URL: "https://report.example/ok/fail",
};
const SECRETS = Object.values(env);
const json = (status, body) => new Response(JSON.stringify(body), { status });
const healthy = { status: OK_KEYWORD, database: "ok", bot: "ok", jobs: "ok" };

/** A fake internet: site, health check and report endpoint, recording what was reported. */
function fake({ site = 200, health = () => json(200, healthy), report = 200 } = {}) {
  const reports = [];
  const fetchImpl = async (url, init = {}) => {
    if (url === env.SITE_URL) {
      if (site instanceof Error) throw site;
      return new Response("home", { status: site });
    }
    if (url === env.HEALTH_URL) {
      if (init.headers?.authorization !== `Bearer ${env.HEALTH_TOKEN}`) return new Response("Unauthorised", { status: 401 });
      return health();
    }
    reports.push({ url, body: init.body });
    if (report instanceof Error) throw report;
    return new Response("OK", { status: report });
  };
  return { fetchImpl, reports };
}
const quiet = { sleep: async () => {}, log: () => {} };

test("everything working: reports success", async () => {
  const f = fake();
  const r = await run(env, { ...quiet, fetchImpl: f.fetchImpl });
  assert.deepEqual(r, { reported: true, healthy: true });
  assert.equal(f.reports.length, 1);
  assert.equal(f.reports[0].url, env.REPORT_URL);
});

test("website down: reports failure after one re-check", async () => {
  const f = fake({ site: 503 });
  let checks = 0;
  const r = await run(env, { ...quiet, sleep: async () => void checks++, fetchImpl: f.fetchImpl });
  assert.equal(r.healthy, false);
  assert.equal(checks, 1);
  assert.equal(f.reports[0].url, env.REPORT_FAIL_URL);
  assert.match(f.reports[0].body, /website: down/);
});

test("WF Bot down (health check 503): reports which part", async () => {
  const f = fake({ health: () => json(503, { ...healthy, status: "WF_HEALTH_DOWN", bot: "down" }) });
  await run(env, { ...quiet, fetchImpl: f.fetchImpl });
  assert.equal(f.reports[0].url, env.REPORT_FAIL_URL);
  assert.match(f.reports[0].body, /WF Bot: down/);
});

test("a one-off blip that recovers on re-check is not reported as an outage", async () => {
  let n = 0;
  const f = fake({ health: () => (n++ === 0 ? json(503, { status: "WF_HEALTH_DOWN" }) : json(200, healthy)) });
  const r = await run(env, { ...quiet, fetchImpl: f.fetchImpl });
  assert.equal(r.healthy, true);
  assert.equal(f.reports[0].url, env.REPORT_URL);
});

test("wrong token: reported as a failure, saying the token was refused", async () => {
  const f = fake();
  await run({ ...env, HEALTH_TOKEN: "another-token-value-0123456789-abcdefgh" }, { ...quiet, fetchImpl: f.fetchImpl });
  assert.equal(f.reports[0].url, env.REPORT_FAIL_URL);
  assert.match(f.reports[0].body, /token refused/);
});

test("no answer or no connection: described without the address or error text", async () => {
  const err = Object.assign(new Error(`getaddrinfo ENOTFOUND ${env.SITE_URL}`), { name: "TypeError" });
  const f = fake({ site: err, health: () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); } });
  await run(env, { ...quiet, fetchImpl: f.fetchImpl });
  assert.match(f.reports[0].body, /website: could not connect/);
  assert.match(f.reports[0].body, /health check: no answer within 10 s/);
});

test("the report can't be sent: tries twice, then exits as failed (the missed report is detected)", async () => {
  const f = fake({ report: 500 });
  const r = await run(env, { ...quiet, fetchImpl: f.fetchImpl });
  assert.deepEqual(r, { reported: false, healthy: true });
  assert.equal(f.reports.length, 2);
});

test("nothing printed or reported ever contains an address or secret", async () => {
  const printed = [];
  const err = new Error(`connect ECONNREFUSED ${env.SITE_URL} ${env.HEALTH_TOKEN}`);
  const f = fake({ site: err, health: () => json(503, { status: "WF_HEALTH_DOWN", detail: env.HEALTH_TOKEN }) });
  await run(env, { sleep: async () => {}, log: (t) => printed.push(t), fetchImpl: f.fetchImpl });
  const everything = printed.join("\n") + f.reports.map((r) => r.body).join("\n");
  for (const s of SECRETS) assert.equal(everything.includes(s), false, "a secret or address appeared");
});

test("configuration: names missing or non-https settings, never their values", () => {
  assert.throws(() => readConfig({ ...env, HEALTH_TOKEN: "" }), /Missing settings: HEALTH_TOKEN/);
  assert.throws(() => readConfig({ ...env, SITE_URL: "http://site.example" }), (e) => /SITE_URL/.test(e.message) && !e.message.includes("site.example"));
});

test("unknown values from the health check are shown as unknown", async () => {
  const f = fake({ health: () => json(200, { status: OK_KEYWORD, database: "<script>", bot: "ok", jobs: "ok" }) });
  const r = await probeOnce(readConfig(env), f.fetchImpl);
  assert.equal(r.database, "unknown");
  assert.equal(r.healthy, false);
  assert.match(summary(r), /database: unknown/);
});

test("the public log says only ok or problem; the detail goes only to the private report", async () => {
  const printed = [];
  const f = fake({ health: () => json(200, { status: "WF_HEALTH_DOWN", database: "down", bot: "ok", jobs: "ok" }) });
  await run(env, { sleep: async () => {}, log: (t) => printed.push(t), fetchImpl: f.fetchImpl });
  assert.equal(printed[0], "problem");
  assert.equal(printed.join("\n").includes("database"), false);
  assert.ok(f.reports.at(-1).body.includes("database: down"));
});
