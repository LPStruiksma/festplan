# FestPlan production parity monitor (R-LIVE #1)

This proposal extends the merged read-only observer from [#2](https://github.com/LPStruiksma/festplan/pull/2). The workflow's privileged installation and credentials require Lukas's approval and merge; **the presence of these files does not establish that the monitor is installed, that an Actions run succeeded, or that production matches main.**

## Operation

The existing observer compares the full current main commit SHA with the SHA on Vercel's READY deployment resolved by the configured production host's Vercel alias lookup. The alias lookup is filtered by `VERCEL_PROJECT_ID`, and the returned alias and exact deployment must independently identify that same project; mismatched or missing project identity is UNKNOWN with its specific error rather than trusted parity. MATCH, DIFFERENT and UNKNOWN remain distinct. The runner persists the newest observation in an issue comment beginning with `<!-- festplan-production-parity-ledger -->`. The checkpoint contains last evidenced READY progress and preserves that field across UNKNOWN observations.

Confirmed >2 h divergence adds `priority:max` and `next:strategy` to [the unit](https://github.com/LPStruiksma/festplan/issues/1) and posts an owner-named issue comment, which triggers normal GitHub notifications to subscribers. Subsequent observations of the same (main SHA, production SHA, READY timestamp) do not repeat the message once the ledger commits. A new divergence is another episode. UNKNOWN does not clear an outstanding alarm. The schedule runs every two hours; thus notification happens only after an observing run sees evidence (not exactly at the two-hour threshold). GitHub Actions schedule jitter and outages can further delay it; use workflow status as the delivery signal.

The schedule uses the existing Actions service, not a second scheduler. No deployment mutation occurs. The workflow requests read-only content and issue write permissions. Its GitHub issue write scope, protected `.github/**` path and any additional Vercel credentials are owner gates. Before enabling, verify that existing Vercel read-only access may be used, `VERCEL_TOKEN` is stored only as an Actions secret, and `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID`, `FESTPLAN_PRODUCTION_HOST` are correctly bound via Actions variables. Never copy secrets to comments.

## Live verification after owner installation

1. Confirm this workflow exists on deployed `main`, runs from a production-capable authorized installation and its most recent dispatch is not skipped.
2. Trigger `workflow_dispatch` once; inspect its run log and the persisted GitHub issue ledger, and compare the reported production full SHA and READY deployment to the actual host's current Vercel production alias and configured project.
3. Prove a matching production SHA returns MATCH, a provably different SHA >2 h old triggers a named issue notification and `next:strategy`, and unavailable/invalid evidence returns UNKNOWN with its specific failure reason. Do not induce a production rollback to manufacture a test; use fixtures for adverse paths.
4. Save the exact run URL and observed production artifact in the issue; only then claim runtime monitoring is active. Record the observed live progress separately from CI passing.

Caveat: a new main push need not make production lag immediately. The current detector measures elapsed time since last evidenced production READY promotion, with full SHA difference and valid chronology. A GitHub issue comment is an audit/notification mechanism, not guaranteed external pager delivery. Failed issue delivery must retain the raw runner exception and workflow URL; retry on the next run.

## Production host lookup after first live failure

The first installed run (2026-12-11, [run 48678085553](https://github.com/LPStruiksma/festplan/actions/runs/48678085553)) reported UNKNOWN because the v6 deployment list did not yield an alias match. The observer now looks up `GET /v4/aliases/{host}?projectId=...` (plus team ID, when configured) to identify the precise deployment ID and reads that deployment using v13. The returned alias and deployment project identities must both match `VERCEL_PROJECT_ID`; a foreign or unverified project is never treated as trustworthy MATCH/DIFFERENT. This avoids dependence on `alias` arrays in v6 deployment-list summaries. Missing aliases, malformed alias records, project/ID mismatches and deployments not READY remain distinct UNKNOWN errors, not guessed MATCH or DIFFERENT. Re-enable the paused workflow after merge and dispatch it once; verify the ledger and host before closing #1. The pending live check is not proved by these source changes or CI alone.
