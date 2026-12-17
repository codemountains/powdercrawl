---
name: verify-upper-air-selection
description: Exhaustively check which radiosonde report Powdercrawl publishes for a station and launch round, over every arrival order and every overlap of two ingest invocations, by running the real publish() on Miniflare D1. Use when a change touches apps/worker/src/ingest/upper-air/publish.ts, the upper_air_current or upper_air_ingests SQL, the BUFR fields it reads (release number, launch time, update sequence, GTS heading), or how schedule.ts treats Quarantine.
---

# Verify upper-air report selection

JMA sends several reports for one radiosonde round: an interim profile (IUKC), a completion (IUSC), corrections to either, and, after a failed balloon, a second release. The reports reach Powdercrawl in any order, from two caches, and processing invocations can overlap. `publish()` in `apps/worker/src/ingest/upper-air/publish.ts` decides with `shouldPublish` and switches `upper_air_current` with a compare-and-swap in one D1 batch.

**Property.** Whatever order the reports arrive in, and whether or not two invocations overlap, the published sounding never goes back to a worse report, and once every report has been handled without quarantine, it is the best report delivered. "Best" means a completion is kept until a later release also completes, otherwise the later release wins, and within one bulletin the later revision wins.

**Harm if broken.** The upper-air pages and the `get_upper_air_*` MCP tools would show an interim or superseded sounding, or one from the failed first balloon, with nothing to tell users it is stale.

## Run

```sh
node --import tsx .claude/skills/verify-upper-air-selection/check.ts
```

The run takes about 90 seconds and needs only `npm ci`. Set `MAX_SET=2` for a shorter pass of about 40 seconds while you iterate, and finish with the default of 3. On a pass the exit code is 0 and the output ends with `PASS P1 no rollback, P2 convergence, P3 nothing lost, P4 progress`. On a failure the exit code is 1 and the output gives the shortest counterexample for each failed property, as numbered steps in the code's terms (which report ran, alone or overlapping, and how `upper_air_current` moved).

## What it checks

`check.ts` is a small explicit-state model checker. The code under test is the real one: `publish()`, `shouldPublish`, the BUFR decoder, and the real D1 batch with its SQL. Only the scheduler around them is modeled.

- **Universe.** Shionomisaki, 2026-12-16 00 UTC (fixtures `IUSC68-1`, `IUKC68-2`, `IUSC68-2`), with revisions 0 to 2 of each bulletin: heading `CCA`/`CCB`, BUFR update sequence 1 or 2, and a changed body. That gives 9 reports.
- **Delivered sets.** Every set of 1 to 3 distinct reports, each with and without one report delivered a second time by the other cache.
- **Schedules.** From every reachable state, either one pending job runs alone, or two run overlapped: both read `upper_air_current`, then their batches commit in either order. A `Quarantine` error ends the job, as `schedule.ts` does. A job whose compare-and-swap lost stays pending and runs again.
- **Properties.**
  - P1 no rollback: `upper_air_current` only moves to a report that ranks higher.
  - P2 convergence: when nothing is pending and nothing was quarantined, the current report is the best delivered report.
  - P3 nothing lost: no job is `processed` while its report ranks above the current report.
  - P4 progress: a pending job that runs alone always changes the state.

The ranking (`rank` in `check.ts`) is written from the comments in `publish.ts`. It deliberately does not call `shouldPublish`.

## Reading a failure

- **Real bug.** The counterexample is a plausible JMA sequence, and the step shows `publish()` moving `upper_air_current` the wrong way, or marking a better report `processed`. Report it with the steps. Do not change the property or `rank` to make it pass.
- **Modeling error.** The counterexample needs something JMA cannot send, or `rank` disagrees with an intended rule that `publish.ts` states in a comment. Fix `check.ts` and say why in the pull request.
- **Intended change.** If a change deliberately alters selection (for example, a completion no longer outranks a later interim), change `rank` in the same pull request, and quote the comment in `publish.ts` that now states the rule.
- **Quarantine list.** The output lists every report that was quarantined while some other report was current. Today these are only pairs of a revised interim and a revised completion of the same release, which `shouldPublish` rejects as `conflicting correction across bulletin types`. In those runs the outcome depends on arrival order (the test `a late corrected interim report cannot roll back a completion` shows the same thing), and P2 does not cover them. A new kind of entry in this list is a change to review.

## Not covered

- Amendments (`AAA`, `AAB`), mixed CC and AA series, three or more releases, and three or more overlapping invocations.
- Other stations and rounds. Selection is per `(reference_at, wmo_id)`, so one round is representative only if no code path compares across rounds.
- Downloading, R2 recovery (`load`), the `failed` retry delays, expiry, `restore.ts`, and `backfill.ts`. Every job starts with its raw file already in R2.
- How the query layer reads `upper_air_current`.

## Coverage and sync

| Covered code | What the check relies on |
| --- | --- |
| `apps/worker/src/ingest/upper-air/publish.ts`: `publish`, `shouldPublish`, `revision` | Called directly, unmodified |
| `migrations/0019_upper_air.sql`, `0020_upper_air_ingests.sql`, `0021_upper_air_releases.sql` | Applied by `tests/support/migrations.mjs` |
| `packages/snow-data/src/jma/upper-air.ts`: `decodeUpperAir` | Fixture bytes, edited at offsets 37 (update sequence) and 176 (body), and in the heading |
| `apps/worker/src/ingest/upper-air/schedule.ts`: Quarantine is terminal; a pending job runs again | Modeled in `explore` and `step` |

Last confirmed against commit `09a9a4f`. When any covered file has changed since then (`git diff 09a9a4f -- <files>`), rerun the check, and read the diff for anything the model no longer describes, such as a new D1 read before the batch or a new state in `schedule.ts`. Move this commit forward only after you have confirmed that.

## Proof that it can fail

With each of these scratch changes to `publish.ts`, the check failed, and it passed again once the change was reverted:

- Drop the `current.bulletin !== next.bulletin` line in the different-release branch, so any later release wins. P1, P2, and P3 fail: `IUSC68-1` runs, then `IUKC68-2` replaces it.
- Drop `WHERE upper_air_current.report_id=?` from the compare-and-swap. P2 and P3 fail, and only through overlap: `IUSC68-1 CCA` and `IUSC68-1` read together, and the original commits over the correction.
