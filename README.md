# wf-monitor

An external availability probe for WF's public website, run by GitHub Actions on a schedule,
independently of the infrastructure it watches.

Every 5 minutes it checks that the website answers and that its protected health check reports
the service as working, then sends a short "ok" or "problem" report to a heartbeat monitoring
service. The monitoring service sends the alerts: when a report says there is a problem, and
when reports stop arriving (for example if this probe stops running).

- `probe.mjs`: the probe (no dependencies). `node --test` runs its tests.
- Settings are GitHub repository secrets: `SITE_URL`, `HEALTH_URL`, `HEALTH_TOKEN`,
  `REPORT_URL`, `REPORT_FAIL_URL`. Nothing sensitive is stored in this repository or printed in
  its logs, which anyone can read: they only say "ok" or "problem". The detail (which part
  is down) goes only to the private monitoring service.
- See `MAINTENANCE.md` for the monthly check.
