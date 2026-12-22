# Keep Sunday's performance after a Saturday clash

[Issue #7](https://github.com/LPStruiksma/festplan/issues/7) · [Tested project base](https://github.com/LPStruiksma/festplan/tree/06285deb54adffe7f8f1543ef6173e834d1fdf37) · Research branch `chatgpt/research-benchmark-2026-12-22` · 22 December 2026

The current [selector](../../src/lib/festivals.js) drops both appearances of A after choosing B over A on Saturday. [The example](view-test.mjs) runs that code directly and demonstrates a local alternative that retains Saturday B and Sunday A. All data are synthetic.

## Replay with Node 24

From this directory on the pinned commit, run

```sh
node view-test.mjs ../../src/lib/festivals.js
node planner-test.mjs planner.mjs
```

The baseline retained only B. The [adapter](view.mjs) retained A1 and B0. All ten planner check groups passed. The independent all-pairs check matched 1,672 overlaps across 250 generated schedules. The adapter also checks changed day labels, untimed dates, a dropped winner, stale choices, same-artist clashes, interruption and input isolation.

## Integration points when planning resumes

1. Use [planner.mjs](planner.mjs) and [view.mjs](view.mjs) in isolation first. The adapter accepts the current timetable shape. Bind dayLineup and dayMatched for each date in [SchedulePage](../../src/pages/SchedulePage.jsx). Preserve undated discovery items separately.
2. Update both buttons in [ConflictBanner](../../src/components/schedule/ConflictBanner.jsx) to pass performance IDs. Keep artist labels for display. The [current store](../../src/lib/schedule-store.js) assumes artist pairs. **Do not send the new IDs through that writer.** Stage a versioned choice format. Allow legacy mapping only on a verified unchanged timetable with one unambiguous match. A real date change reusing an edition ID and identical labels still requires invalidation.
3. The local replacement check isolates the previous schedule on failure. The [importer](../../scripts/seed-festival.mjs) still deletes before inserting batches. A persistent fix needs a separately reviewed atomic operation or a staged version switch with rollback. Test a failed batch and reopen after offline recovery.

Keep the planning and publication hold. Coordinate the shared screen with the group-choice work. Check narrow screens, keyboard focus, both themes, long names and error states before release. No UI, storage, database or deployment changes are included.
