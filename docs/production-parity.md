# Production parity evidence (R-LIVE)

The read-only observer `scripts/check-production-parity.mjs` compares the current GitHub `main` commit SHA with the SHA on Vercel's READY **production** deployment that explicitly aliases `FESTPLAN_PRODUCTION_HOST`. It never promotes or installs anything.

Runtime settings are `VERCEL_TOKEN` (read-only deployment permission), `VERCEL_PROJECT_ID`, `FESTPLAN_PRODUCTION_HOST` and optional `VERCEL_TEAM_ID`, `GITHUB_TOKEN`. Do not commit credentials. New secrets or workflow permissions are owner-gated; the observer is **not installed or scheduled by this PR**.

Output is a JSON record named `festplan-production-parity`. `MATCH` requires both full SHAs and equality; `DIFFERENT` requires both full SHAs; unavailable API, absent alias, invalid SHA or missing configuration gives `UNKNOWN` and the specific reason. `lastLiveProgressAt` comes from the live deployment's ready timestamp, not CI success. A different SHA raises `lagAlert` after two hours only if current main commit time is known and the observed production deployment predates that commit. Exit codes: 0 observation, 2 unknown, 3 confirmed lag. An unknown must not be reported as a successful deployment.

The host integration is still needed: a scheduled, authorized monitor must call the script, persist the latest live progress record, consume exit status 3, open/route a named `next:strategy` owner item with `priority:max`, and notify Lukas without introducing credentials to logs. On errors it must preserve the raw diagnostic in an authorized private record. Do not equate this local fixture with a working alert. A post-merge check must compare the exact live deployment and runtime response; green CI alone is insufficient.

The parent rule proposal [autodev#2216](https://github.com/LPStruiksma/autodev/pull/2216) is not in force until Lukas merges it. The separate failure-mode register change in `autodev/docs/agents/failure-modes.md` also remains outstanding and should link this PR and installed monitor evidence.
