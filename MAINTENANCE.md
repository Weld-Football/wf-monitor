# Monthly maintenance

GitHub switches off scheduled workflows in a public repository after 60 days with no activity.
Once a month the owner (or a maintainer) does a real review, recorded below as a commit:

1. The probe ran recently (Actions tab) and the monitoring service shows recent reports.
2. Merge or close any Dependabot pull request after reading it.
3. The secrets are still correct (no change needed if reports arrive).
4. Add a line below.

If the schedule was switched off anyway, the monitoring service alerts on the missing reports;
re-enable it from the Actions tab ("Enable workflow").

| Date | By | Result |
| --- | --- | --- |
