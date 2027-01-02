# Operations

Procedures that people carry out: local development, recovery, deployment, ChatGPT and Claude plugin publishing, and release measurements. Schedules, retention, and limits are defined in the code; see [Architecture](architecture.md#where-things-are-defined).

## Maintain the mountain master

Submit corrections to [MountainSet JP](https://github.com/codemountains/mountainset-jp/issues). Builds, tests and the Worker use the checked-in [master](../data/mountains/master.csv) without contacting GitHub. Run the [import tool](../scripts/mountains/cli.ts) from the repository root.

1. Review the [release](https://github.com/codemountains/mountainset-jp/releases), including `metadata.json`, `LICENSE` and `SHA256SUMS`. Update the tag, schema version and reviewed SHA-256 of `mountains.csv` in [source-versions.json](../data/mountains/source-versions.json).
2. Run `npm run mountains -- update` to download and verify the pinned CSV and metadata. After a successful run, compare the result with `diff -u data/mountains/master.csv .tmp/mountains/master.csv`. Check changes to IDs, names, coordinates, prefectures, point types and elevation sources.
3. Set `master_sha256` to the reviewed preview's digest from `shasum -a 256 .tmp/mountains/master.csv`. Run `npm run mountains -- update --write` to fetch and verify the release again and replace the master. Update the [credits](../data/mountains/LICENSE) to match the release.
4. Run `npm run mountains -- validate` offline, then `npm run check` and `npm test`. Commit the master, release pin and credits together.

## Review ski resort locations

Run the [maintenance tool](../scripts/ski-resorts/cli.ts) from the repository root. Both workflows use the [resort catalog](../data/ski-resorts) and run independently of the Workers. Keep snapshots, generated pages and answer files outside Git.

### Build the resort master

Keep operating status in [resorts.csv](../data/ski-resorts/resorts.csv). Review suspended facilities on the same geographic criteria as active ones. Only retired facilities are excluded on operating status alone.

Keep search windows in the catalog even when the detailed map shows no ropeway. Check the [snapshot metadata](../data/ski-resorts/source-versions.json) for facilities omitted from the master and review pages. A new survey checks those windows again. If a previously reviewed facility disappears, inspect the map and the master diff before committing.

1. Reuse a saved run or download a new snapshot with `npm run ski -- download --run winter --national`. Run `npm run ski -- master --run winter` to preview the [representative points](../scripts/ski-resorts/master.ts) in `.tmp/ski-resorts/winter/master.csv`.
2. Open `.tmp/ski-resorts/winter/boundaries.html`. Start with unresolved areas or switch the filter to inspect automatic estimates and committed locations. Compare the official trail map with the terrain and optional aerial photos. Check which ropeways serve the ski area. Select an upper location and a base location inside it, cite the source and export the answer CSV. Check the two elevations before saving. The map can snap to nearby terminals. Turn snapping off to mark a point directly. Leave uncertain cases on hold.
3. Preview a batch with `npm run ski -- master --run winter --answers /path/to/answers.csv` using the same snapshot and catalog. Inspect the temporary CSV. This preview keeps the original review page intact.
4. Repeat the command with `--write` to update `master.csv` and `source-versions.json` in the catalog and rebuild the review page. Omit `--answers` if there are no new decisions. Run `npm run ski -- validate`, inspect the diff and stage both files with `git add data/ski-resorts/master.csv data/ski-resorts/source-versions.json` before committing.
5. After committing, rerun `npm run ski -- master --run winter` and reload the page. The committed filter compares each resort with the master in Git HEAD at page generation time. A committed location can also be an automatic estimate. Empty rows stay out of the committed filter.

To correct a saved location, select it on the latest page, adjust the points and choose a decision. Export and import the changes as above. Reopen the regenerated page before editing the same resort again. The tool rejects conflicting answers from older copies. Use `--all` to open `all-boundaries.html` with every resort initially visible.

### Review lift terminals

Use this separate workflow to maintain [published lift locations](../data/ski-resorts/published/ski-resorts.csv).

1. Add the operator or municipality URL and the date you checked it to [sources.csv](../data/ski-resorts/sources.csv). Assign permanent IDs in [resorts.csv](../data/ski-resorts/resorts.csv) and optionally [areas.csv](../data/ski-resorts/areas.csv). Keep the same IDs after renames. Use the main municipality for cross-border resorts and draw a search window wide enough to include both ends of every lift. Use decimal degrees, longitude first. Keep uncertain facilities pending.
2. Choose an unused run name. Run `npm run ski -- update --run winter` to download the [GSI inputs](data-sources.md#ski-resort-locations) and generate review files under `.tmp/ski-resorts/winter/`. Add `--national` to scan Japan for coarse candidates. Detail and elevation requests always use the catalog windows, including those with no coarse result. Keep the run's tiles and snapshot together outside Git for replay. Use a new run after changing windows.
3. Run `npm run ski -- review --run winter` and open `.tmp/ski-resorts/winter/review.html` in a browser. Compare the suggested terminals and lift count with official trail maps. Check for missing routes and sightseeing lifts. Select a decision for each resort you review, then save the answer CSV before closing the page. Use `npm run ski -- review --run winter --answers /path/to/answers.csv` against the same checkout and snapshot to [check the returned IDs and decisions](../scripts/ski-resorts/review.ts) before making edits. Keep the generated page and responses outside Git.
4. Import only reviewed features from the staged GeoJSON into [lifts.geojson](../data/ski-resorts/lifts.geojson). Observation IDs describe one geometry. Refer to permanent lift IDs in [resort-lifts.csv](../data/ski-resorts/resort-lifts.csv). Reserve accepted IDs forever, including retired records. For a realignment, retain the ID only after confirming continuity of service. For a split or merger, retire the original IDs and record their successors. Keep missing lifts and their last geometry until resolved.
5. Classify lifts by use. Include surface tows and conveyors serving general skiing. A seasonal official descent qualifies. Exclude access-only, transfer-only, sightseeing and sledding facilities. For a first inventory, choose `automatic` only after checking that the window contains ski lifts exclusively and recording both reference heights. Otherwise use `manual` and assign the routes explicitly. Record shared routes for each facility. Check the [selection rules](../scripts/ski-resorts/generate.ts) before setting a resort active.
6. Record exceptions in [overrides.csv](../data/ski-resorts/overrides.csv) with evidence and a reason. Leave the area blank for the resort pair. In `lift` mode, name the lift and supply the reviewed terminal coordinates as an anchor. In `fixed` mode, leave the lift blank and enter the verified point, for example a liftless slope boundary. Supply an elevation to lock it or leave it blank for terrain sampling. Never infer a slope from a parking lot.
7. Replay with `npm run ski -- diff --run winter`. Inspect diagnostics, changed coordinates, heights and selected lifts. Resolve errors. A review flag keeps the previous pair in the proposal. Check omissions and closures explicitly. Copy approved rows from the proposed CSV, the corresponding lift records, assignments and source versions into the catalog in the same PR. Preserve the [credits](../data/ski-resorts/LICENSE). Run `npm run ski -- validate` and `npm test` offline before review.

## Maintain the live camera master

1. Update the [survey](../scripts/live-cameras/survey.ts) in the [camera catalog](../data/live-cameras). Check the operator's page, camera identifiers and direction before grouping URLs. Keep different views from the same summit separate.
2. Edit [views](../data/live-cameras/views.csv), [source decisions](../data/live-cameras/sources.csv) and [gauge evidence](../data/live-cameras/gauges.csv) together. Reuse the existing ID when a URL changes. For a new view use a unique draft ID such as `new-summit-west` across the files. Retire obsolete IDs. Leave an unresolved source unassigned with a reason. Check the [schema](../scripts/live-cameras/catalog.ts) before changing a view's status.
3. Run `npm run cameras -- build` and inspect the preview in `.tmp/live-cameras/master.json`. Use `index.csv` alongside it to check shared pages, nearby roads, and any gauge confirmed only by a thumbnail. A verified view can have a stale or unavailable feed. Check `unassigned-resorts.csv` for surveyed resorts still missing a view.
4. Run `npm run cameras -- build --write` to save the [master](../data/live-cameras/master.json) and replace draft IDs in the review files. Run `npm run cameras -- validate` and review the changes together.

## Local development

Install, migrate, and start the Worker as in [Run locally](../README.md#run-locally). `db:local` and `dev` use the staging configuration with local D1, R2 and KV, and `dev` also runs the heartbeat Worker that the main Worker calls.

Before starting, `dev` runs `npm run types`, which regenerates `worker-configuration.d.ts` from both Wrangler configurations, so the heartbeat binding gets the heartbeat Worker's RPC types. Commit the regenerated file with the change that caused it.

To ingest the previous hour of real JMA data (hourly CSV files and AMeDAS 1-hour snowfall), trigger the scheduled handler through Wrangler's test URL:

```sh
node --input-type=module <<'JS'
const hour = (Math.floor(Date.now() / 3_600_000) - 1) * 3_600_000;
for (const [cron, minute] of [["0,5,10,53,55 * * * *", 53], ["7,20,27,30,40,47,50,54 * * * *", 54]]) {
  const query = new URLSearchParams({ cron, time: String(hour + minute * 60_000) });
  const response = await fetch("http://localhost:8787/cdn-cgi/local/scheduled?" + query);
  console.log(response.status, await response.text());
  if (!response.ok) process.exitCode = 1;
}
JS
```

### Tests

| Command | What it checks |
| --- | --- |
| `npm run check` | Type check |
| `npm run lint` | Formatting and lint rules from `biome.jsonc`. `npm run format` applies formatting, import sorting, and safe fixes. |
| `npm test` | Ingestion, queries, and delivery |
| `npm run build` | Wrangler dry runs of the main and heartbeat Workers with the staging configuration (required before `test:e2e`) |
| `npm run test:e2e` | Runs the build output on an isolated local Worker. Fixtures are shifted to the current time and pushed through Cron, D1, R2, the web pages in both languages, and an MCP client, checking that all report the same numbers. Never writes to the development database. |
| `npm run test:browser` | Builds the search index and drives an installed Google Chrome through station suggestions, keyboard use, no-JavaScript fallbacks, screen reader content, and first-render layout |
| `npm run test:replay -- /path/to/csv` | Scale test with real data (see [below](#local-scale-test)) |

### Nix development shell

On Apple silicon Macs and Linux, the [flake](../flake.nix) provides Node.js, npm, and most of the command line tools that these procedures use. npm still installs the project's dependencies, such as Wrangler and Biome. On NixOS, the prebuilt `workerd` binary that npm installs also needs [nix-ld](https://github.com/nix-community/nix-ld).

With [direnv](https://direnv.net/), run `direnv allow` once. The shell then loads whenever you enter the repository and reloads when the flake changes. With [nix-direnv](https://github.com/nix-community/nix-direnv) installed, direnv caches the shell instead of evaluating the flake on every entry. The `.envrc` file is tracked, so put local secrets such as Cloudflare tokens in `.envrc.local`, which Git ignores and direnv loads. Without direnv, run `nix develop`. If flakes are not enabled in your Nix configuration, add `--extra-experimental-features 'nix-command flakes'` to each `nix` command.

For Terraform in `infra/`, run `nix develop .#infra`. It provides HashiCorp's release binary at the version pinned in the flake. To change the version, update it together with the checksums from that release's `SHA256SUMS` file. The browser tests need an installed Google Chrome, which the shell does not provide.

The workflows run their steps in the same shells: Node.js jobs in the default shell and Terraform jobs in the infra shell, so CI uses the versions from `flake.lock` and the flake. Dependabot proposes `flake.lock` updates, and the [Nix workflow](../.github/workflows/nix.yml) checks the flake and runs the tests on the other systems. To update manually, run `nix flake update`, then run `nix flake check` and the tests in the new shell.

## Publish weather map grids

1. Run [Update weather map grids](../.github/workflows/weather-map.yml) on main with staging selected. The [publisher](../scripts/weather-map/publish.mjs) uses the existing Cloudflare credentials for that environment. The public weather inputs require no additional secrets.
2. Inspect the update log for new frames, transfer size and missing models. Open `/forecast/map` and switch models at a common forecast hour. Verify the change of units at the last JMA analysis, the wind direction and the pressure level. Compare with `show_weather_map` in a connected client. An embedded map needs public read access to `/weather-map/*`, the shared MapLibre assets under `/viirs/*`, `/api/weather-map` and `/api/weather-map/*`.
3. If a forecast is missing, compare the run and valid times in `/api/weather-map` with the [upstream inventories](data-sources.md#weather-map). Check the workflow for failed range requests and R2 writes. Rerun it for the affected environment after recovery. For missing analysis tiles check JMA’s current publication times. Disable the workflow in Actions to pause scheduled grid updates independently of Worker ingestion.

## Publish satellite snow cover

1. Use an [Earthdata Login](https://urs.earthdata.nasa.gov/) with access to NASA NSIDC DAAC Earthdata Cloud. Authorize the application by opening a [VJ110A1F file](https://nsidc.org/data/vj110a1f/versions/2) while signed in.
2. In the target GitHub environment, set `EARTHDATA_TOKEN` and rotate it [before expiration](https://urs.earthdata.nasa.gov/documentation/for_users/user_token). Alternatively configure `EARTHDATA_USERNAME` and `EARTHDATA_PASSWORD` for automatic token acquisition. A configured token takes precedence. The [publisher](../scripts/viirs/publish.mjs) uses the same Cloudflare environment secrets and [remote bindings](../scripts/backfill/platform.mjs) as the JMA backfill.
3. Run [Update VIIRS snow cover](../.github/workflows/viirs.yml) on main with staging selected. Check the returned dates at `/api/snow-cover`, open `/snow-cover`, select a point and switch days. Compare the same coordinates and date with `show_snow_cover` in a connected ChatGPT client. Verify the map and the observation date. Use the production environment for scheduled updates.

   The ChatGPT iframe cannot use a staging Access session. For a staging map test, in addition to the [public MCP path](#first-time-setup), it needs anonymous GET access to `/viirs/*`, `/api/snow-cover` and `/api/snow-cover/*`. Keep the rest of staging protected. If those paths must remain private, verify the text and structured results on staging and test the embedded map on the public deployment.
4. If the freshness check fails after publication, check the latest date at `/api/snow-cover` and compare it with the complete days in the Earthdata catalog. The map already serves the latest verified set. For failures before publication, check Earthdata credentials, CMR availability, and R2 permissions, then rerun the workflow. To pause satellite writes, disable this workflow in Actions separately from Worker ingestion.

For local conversion, set the Earthdata variables in your shell or use existing granules with `--input`. The output directory mirrors the R2 keys. Use Python 3.13 and keep downloaded files and credentials out of version control.

```sh
python3.13 -m venv .tmp/viirs-venv
.tmp/viirs-venv/bin/python -m pip install -r scripts/viirs/requirements.txt
.tmp/viirs-venv/bin/python -B -m unittest discover -s scripts/viirs
.tmp/viirs-venv/bin/python -B scripts/viirs/update.py --output .tmp/viirs-local
VIIRS_LOCAL_ROOT=.tmp/viirs-local npm run test:browser
```

## Recovery and data controls

Normal collection, retries, and gap filling are automatic. Step in only in these cases:

- **Gaps older than the automatic window.** Use the [manual backfill](#backfill-from-github-actions).
- **Daily forecast allowance.** When the alert fires, check the [traffic dashboard](../infra/grafana/dashboards/traffic.json.tftpl) from midnight UTC. Match `forecast.request` entries with positive `reservedCalls` to the `request` log by `trace_id` to identify the client and route. The `surface` field separates web pages from MCP. The alert reports the higher of total usage and the web share, so MCP can still have calls left. Use the [D1 query](../infra/grafana/queries/forecast-budget.sql) with the [environment's daily limits](../apps/worker/src/forecast/limits.json) to verify usage. A canceled request can reserve calls without writing a completion log.
- **Forecast failures.** Check the forecast panels in the [traffic dashboard](../infra/grafana/dashboards/traffic.json.tftpl). Compare upstream errors with per-client and [shared budget](../apps/worker/src/forecast/budget.ts) refusals. Reservations are conservative upper bounds, including failed calls. For the `error` outcome, `stage` and `error` in the `forecast.request` log name the step that failed. Check `forecast.metadata_unavailable` and KV errors before attributing a drop in hits to demand.
- **JMA station data warnings.** Check the environment’s `jma_station_issue` logs and [D1 issue records](../migrations/0026_jma_issues.sql). Match `dataset` and `target` with the source report. Inspect `details` for the station, field and original input. A range or quality warning alone needs no backfill. For an unresolved partial publication, check the source for a correction before rerunning the [backfill](#backfill-from-github-actions). Use `amedas` for `weather` or `snow1h`, otherwise select the reported dataset. Verify the station reading and check that the record has a `resolved_at` timestamp. The [alert window](../infra/grafana/queries/jma-issues.sql) can expire before a correction arrives.
- **Stalled or failing D1 replica.** Search the Worker logs for `query.primary_fallback` and group the lines by Cloudflare location. A cluster in one region points to its replica. A line with `error` names the failure, and one without it is a read that waited too long. [Reads fall back to the primary](../packages/snow-data/src/query/query.ts) by themselves, so step in only if requests still fail.
- **Missing sounding.** Check the [collector](../apps/worker/src/ingest/upper-air/schedule.ts) logs for the reference time. Compare `upper_air.list` and `upper_air.coverage` with `upper_air.cache`, `upper_air.object` and `upper_air.list_rejected`. Investigate `upper_air.no_reports` and every unsupported format. If both listings failed, check connectivity and the [Core prefixes](../apps/worker/src/ingest/upper-air/cache.ts). If a listing succeeded, check individual download and decode errors before attributing a gap to the provider. The hourly ingestion heartbeat only monitors surface data.
- **Quarantined sounding.** Look up the object ID in `upper_air_ingests` and inspect its failure reason, key and SHA-256. Compare the heading, update number and selected levels with a trusted decoder. Keep the last validated report in service while investigating a conflict. Test new formats against the raw bytes before retrying.
- **R2 budget.** When monthly R2 usage approaches the budget, stop any replay testing first. If normal collection alone would exceed it, set `RAW_WRITES_ENABLED` to the string `false` for that environment in the [Wrangler configuration](../wrangler.jsonc) and deploy. R2 reads and writes stop and the affected hours are recorded as failures in D1. After re-enabling, check automatic gap filling for hourly observations. For soundings, check both caches before the [retention window](data-sources.md#radiosondes) closes and use R2 for files already stored.

Cite the Powdercrawl station page and the observation time or reporting date. For upper-air observations, credit JMA via WIS 2.0 Core and include the sounding reference time and pressure level. Links to JMA surface files and WIS 2.0 bulletins expire.

### Station master updates

The workflow opens its pull request with a GitHub App token, because GitHub does not run CI without approval on pull requests opened with `GITHUB_TOKEN`. To set up the app once:

1. Create a GitHub App owned by the repository owner, with webhooks turned off and the repository permissions **Contents: Read and write** and **Pull requests: Read and write**.
2. Install it on this repository only.
3. Save its client ID as the Actions variable `STATION_MASTER_APP_CLIENT_ID` and a generated private key as the Actions secret `STATION_MASTER_APP_PRIVATE_KEY`.

Review the migration proposed by the [station master workflow](../.github/workflows/propose-station-master-update.yml), especially newly active or retired stations. After merging, use the [normal deployment procedure](#deploying) to apply the migration to D1 and publish the search index built from the same station data.

If the migration succeeds but the Worker deployment fails, the previous Worker can still serve cached copies of the unfiltered `/stations` and `/regions` directories for the rest of their 30-minute lifetime. Re-run the failed deployment job. The new Worker uses its build ID in the [cache key](../apps/worker/src/web/cache.ts), so the first request for each directory representation rebuilds it from the updated master.

To run a check on demand, open the workflow in **Actions** and select **Run workflow** on `main`. The repository must allow GitHub Actions to create pull requests under **Settings → Actions → General → Workflow permissions**.

## Backfill from GitHub Actions

Run **Actions → Backfill JMA data → Run workflow** on `main`. Choose the `environment` and the `dataset` from the options in [the workflow](../.github/workflows/backfill.yml). The runner connects to that environment's D1 and R2 through remote bindings, using the environment's Cloudflare secrets.

Use `daily` to recover snow maxima and `predaily` for daily precipitation totals. The hourly backfill repairs precipitation and weather extremes from the published raw CSVs and fetches missing AMeDAS weather maps for hours after the corresponding series began. If JMA has already removed the map, the run reports the failed hour. The `amedas` backfill fetches only the AMeDAS map for each missing or partially published hour, including hours before scheduled weather collection began. Its window is shorter because of the [map retention](data-sources.md#upstream-behavior).

Use `upper-air-wis2` to fetch missing upper-air bulletins from the WIS 2.0 Global Caches, including files waiting for the scheduled collector. Select only the rounds you need. Check the published station count in the run summary. A successful run can still have missing stations or pressure levels. If a round has no matching files, check the observation time and cache availability. Rerun after new arrivals or a temporary failure. Files that have left both caches can only be recovered if already saved in R2.

Use `upper-air` to recover lost ledger entries or to retry quarantined files after a decoder fix. The [restore job](../apps/worker/src/ingest/upper-air/restore.ts) reads only the selected R2 prefixes. It checks stored SHA-256 digests and uses the same revision rules as the scheduled job. An empty prefix or an unreadable object fails the round. Check the station count and pressure levels afterward. The job cannot replace a file that never reached R2.

Give both `start` and `end` in JST, inclusive. Use `YYYY-MM-DDTHH:00` for `hourly`, `amedas`, `upper-air` and `upper-air-wis2` (09:00 or 21:00 JST for soundings), and `YYYY-MM-DD` for the other datasets. For a single point, use the same value for both. A range outside the [backfill window](../scripts/backfill/range.ts) fails and reports the supported range. Use the latest accumulation end date for a season repair. Older dates cannot replace it.

When a migration clears the stored weather digests, for example because the map gained elements, run `amedas` over its whole window after deploying so the stored hours are fetched again. If Grafana reports **Stale AMeDAS weather**, check the environment's `hourly_snowfall` events in the Worker logs, then run `amedas` for the missing hours.

```sh
gh workflow run backfill.yml --ref main -f environment=staging \
  -f dataset=amedas -f start=2026-12-02T10:00 -f end=2026-12-09T09:00
```

The run **Summary** lists, for each point, the rows fetched, seasonal suspensions, points skipped because they were already stored, and failure reasons. A single failure fails the job, but successful points are kept. Re-running the same range skips stored points.

## Deploy

Wrangler deploys to staging by default. For production, the workflow sets `CLOUDFLARE_ENV=production`. The [Wrangler configuration](../wrangler.jsonc) defines each environment's resources and Cron schedules.

### JAN avalanche display

1. Prepare marked examples with synthetic data using `AVALANCHE_PREVIEW=1 node --import tsx --test tests/scenarios/avalanche-browser.ts`. Review the screenshots in `.tmp/`. Give JAN the service description, bulletin regions, resort list and actual Web and MCP Apps views. Include a sample reply for clients without MCP Apps showing the region, issue and expiry times in JST and a direct link to the Web card. Describe the [temporary storage and expiry rules](../apps/heartbeat/src/avalanche.ts) for the private Worker’s dedicated KV namespace.
2. Before enabling MCP Apps, show JAN the [tool responses](../apps/worker/src/mcp/avalanche.ts). Region codes, names and links can appear in the conversation. The host receives the rendered ratings in `_meta.html`, the expiry, server time and view request ID. A UI declaration and request ID do not authenticate the host. Confirm with JAN that the intended hosts, free access, data transfer and retention practices are permitted. Verify how hosts handle logs, caches and conversation history so they cannot retain or replay expired ratings. Keep MCP Apps disabled if these conditions are unconfirmed.
3. Obtain [JAN approval](https://nadare.jp/snow/avalanche_information.html#api) before using the API, publishing a view or changing the scope or presentation. Set the GitHub Actions repository variables `JAN_RATINGS_URL` and `JAN_AREAS_URL` to the respective GET endpoints supplied by JAN. Keep the addresses out of source, issues, change descriptions and logs. The [release workflow](../.github/workflows/deploy.yml) passes them to the [private Worker deployment](../.github/workflows/deploy-workers.yml). GitHub variables are readable by repository workflows. Never put credentials in them.
4. In the [target environment](../wrangler.jsonc), list only approved region codes and ski resort IDs, separated by commas, in `AVALANCHE_REGION_CODES` and `AVALANCHE_RESORT_IDS`. In GitHub **Settings → Environments**, set the environment variable `AVALANCHE_WEB_ENABLED` to `true` for the Web display and `AVALANCHE_APP_ENABLED` to `true` for the additional chat view, then run the release workflow. Both are off when unset. The Web page also serves clients without the chat view. Leave the namespace IDs unset in the [private Worker configuration](../apps/heartbeat/wrangler.jsonc) so Wrangler provisions separate staging and production namespaces at deployment.
5. Before deployment and after a scope change, check that every configured code appears in both the JAN ratings response and the area GeoJSON. Compare codes in memory without logging the endpoints or saving the responses. A missing code in the ratings response makes the entire selection unavailable. Check each resort's upper and base points separately against the [region boundaries](../apps/worker/src/avalanche/geometry.ts). A resort may have only one point inside a region.
6. If JAN asks to stop, immediately disable both switches in the affected Workers and delete both GitHub environment variables so later deployments keep them off. Verify that the Web page is unavailable and that the tools and UI resource are absent.

### First-time setup

1. In the target Cloudflare account (`powdercrawl-dev` for staging), register a `workers.dev` subdomain. Create the D1 database and a private R2 Standard bucket named in [the Wrangler configuration](../wrangler.jsonc) for that environment. Turn on read replication for the database with `cf d1 edit <DATABASE_ID> --read-replication-mode auto`. The Worker reads through D1 sessions, so it also runs while replication is off. Staging can start with an empty database and bucket. Create the log and trace destinations that the configuration names, as in [Log and trace export](#log-and-trace-export).
2. Expire raw files after 14 days (staging shown; use `powdercrawl-production-raw` for production):

   ```sh
   npx wrangler r2 bucket lifecycle add powdercrawl-staging-raw expire-raw raw/ --expire-days 14
   npx wrangler r2 bucket lifecycle list powdercrawl-staging-raw
   ```

3. Check that the `namespace_id` of each rate limit binding in `wrangler.jsonc` is not used by anything else in the account. Bindings that share a namespace share counters. See [Worker budgets](#worker-budgets).
4. In GitHub **Settings → Environments**, create `staging` and `production`, each limited to the `main` branch, and add these **Environment secrets**:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | ID of the Cloudflare account that holds the D1 database and R2 bucket |
| `CLOUDFLARE_API_TOKEN` | Token for that account that can deploy Workers, edit D1, provision Workers KV namespaces, and read R2 buckets. The first deploy also needs permission to create Workers. See [Cloudflare's GitHub Actions guide](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/). |
| `CLOUDFLARE_CUSTOM_DOMAIN` (production only, optional) | Hostname only, with no scheme, path, or wildcard |
| `STAGING_HOSTNAME` (staging only) | Full `powdercrawl-staging.<registered-subdomain>.workers.dev` hostname from **Workers & Pages → Settings → Domains & Routes** |
| `STAGING_ACCESS_CLIENT_ID`, `STAGING_ACCESS_CLIENT_SECRET` (staging only) | Access service token for release verification and backfills on the staging Worker |
| `OPENAI_APPS_CHALLENGE` (optional) | ChatGPT domain verification token ([steps](#chatgpt-domain-verification)) |
| `INGEST_HEARTBEAT_URL` (optional) | Secret URL of the environment's hourly Worker ingestion monitor, uploaded only to the heartbeat Worker ([steps](#ingestion-heartbeat)) |

Protect the staging hostname with Cloudflare Access in `powdercrawl-dev` and add a **Service Auth** policy for the staging token before the first deploy. For a public ChatGPT connection, configure an exact public path exception for `/mcp`. On the staging application, leave **401 Response for Service Auth policies** off and check that anonymous HTML requests to the homepage and release marker redirect to the Access login page. [Cloudflare Access for Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#protect-a-specific-hostname-custom-domain-or-path) · [Access application settings](https://developers.cloudflare.com/learning-paths/clientless-access/access-application/create-access-app/)

When rotating the account's `workers.dev` subdomain, update the Access policy and the `STAGING_HOSTNAME` secret before running a staging deploy or backfill, then update the staging clients with the new URL.

To publish an agent link, open **Settings → Environments** in GitHub, select `staging` or `production`, and add its HTTPS URL under **Environment variables**.

- `CHATGPT_URL` points to the Powdercrawl plugin listing. `CLAUDE_URL` points to the Powdercrawl connector listing. Both apply to the Japanese and English pages.
- `MUSE_URL_JA` and `MUSE_URL_EN` each take a complete Muse URL, including the encoded prompt in the corresponding language. You can configure either language independently.

Run the release workflow to apply changes. To remove a link, delete its variable and redeploy.

### Cron trigger limit

The number of Cron Triggers per Cloudflare account depends on the account's [plan](../infra/cloudflare-plans.json). Before adding a trigger to the [Wrangler configuration](../wrangler.jsonc), count the triggers of every environment in that account against the [account limit](https://developers.cloudflare.com/workers/platform/limits/#account-plan-limits).

### Deploying

Deploy only when asked, from `main` after merging. In the [Deploy workflow](../.github/workflows/deploy.yml), leave `environment` set to `staging` (the default) to run CI, deploy to staging, and stop after verification. The equivalent CLI command is:

```sh
gh workflow run deploy.yml --ref main
```

To release to production, select `production` or run:

```sh
gh workflow run deploy.yml --ref main -f environment=production
```

This starts a new run on the current `main`. It repeats CI, staging deployment, and verification before deploying the same commit to production. Check migration compatibility with the previous Worker during review because D1 migrations take effect before traffic switches to the new Worker.

Open the run summary for the Worker version IDs reported by Wrangler and the version observed on staging. The production smoke check measures public availability only. Once the homepage and MCP ping pass, the run reconciles Grafana. If a job fails, correct the cause and select **Re-run failed jobs**. A failed production smoke check can be repeated against the public endpoints. If Grafana fails, production is already deployed. If `main` has advanced, start a new release to deploy or apply configuration. Use the [ingestion heartbeat](#ingestion-heartbeat) and [Grafana monitoring](#grafana-monitoring) to check scheduled collection after release.

### Verify a staging release

The [Deploy Workers workflow](../.github/workflows/deploy-workers.yml) verifies staging after Wrangler deploys. Open the run summary for the verdict and download its staging verification artifact for the assertions, HTTP status and Ray IDs, observation times, and available browser failure screenshots. Use the Worker version ID in the report to identify the deployment.

To repeat the check against the same deployment, check out its full Git SHA, install Google Chrome, run `npm ci` and `npm run build:assets`, and load the staging Access service token into `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`. Export the same optional agent link variables used by that deployment. Use the expected Worker version from the deploy job or its run summary.

```sh
export STAGING_HOSTNAME='powdercrawl-staging.<registered-subdomain>.workers.dev'
export POWDERCRAWL_URL="https://$STAGING_HOSTNAME"
export EXPECTED_RELEASE_SHA='<deployed Git SHA>'
export EXPECTED_WORKER_VERSION='<deployed Worker version ID>'
npm run verify:release
```

Open the printed `summary.md` in `.tmp/release-verification/` and the adjacent `report.json`. [`verification.mjs`](../scripts/release/verification.mjs) decides PASS, FAIL, and BLOCKED from the [required cases](../scripts/release/verify-release.mjs). For FAIL, inspect the run error or the case's expected and actual values. For BLOCKED, check the reported reason and the case's `executed` flag, then resolve the missing prerequisite or wait for recovery before rerunning the command. A newer deployment needs its own checkout and expected version. To resume promotion, repeat the failed verification job in Actions.

After the first deploy to an empty D1 database, observation checks may fail until the scheduled jobs collect hourly and daily data. Wait for collection or use the [staging backfill](#backfill-from-github-actions), then repeat the check against the same version.

### Worker budgets

[`rate-limit.ts`](../apps/worker/src/rate-limit.ts) gives each client a request budget (`REQUEST_LIMIT`) and a D1 read budget (`READ_LIMIT`). In the [Wrangler configuration](../wrangler.jsonc), `ratelimits` sets their sizes, and `READ_LIMIT_MODE` decides what happens when the read budget runs out. `shadow` serves the request and only logs it. `enforce` refuses it like the request budget.

For missing map data, check **Requests over a budget by client**. Look for `tiles` (`SNOW_TILE_LIMIT`) for satellite tiles or `weather-map` (`WEATHER_MAP_LIMIT`) for weather map playback. The maps have separate budgets so that scrubbing through an animation cannot exhaust the satellite tile allowance. Point queries and date lookups still use the site request budget.

Start a new or smaller read budget in `shadow`:

1. Deploy, and [apply the Grafana configuration](#grafana-monitoring) if the dashboards changed. Wait at least a week, so the logs cover a weekend.
2. In the environment's [traffic dashboard](../infra/grafana/dashboards/traffic.json.tftpl), open **Requests over a budget by client**. Bars labeled `reads-shadow` are requests that `enforce` would refuse. Compare them with each client family's requests and D1 reads. If browsers, search engines or AI clients would be refused, raise the read budget and wait another week.
3. The [end-to-end test](../tests/scenarios/e2e.mjs) and the [release probe](../scripts/release/probe.mjs) each read from a single address. Before enforcing, make them fit one client's read budget.
4. When only abusive traffic would be refused, set `READ_LIMIT_MODE` to `enforce` for that environment in a pull request and deploy. Watch the panel, D1 rows read and MCP success for a day.

To stop refusing, set `READ_LIMIT_MODE` back to `shadow` and deploy.

### Zone WAF

Edit the [WAF rules](../infra/cloudflare/waf.tf) in a pull request. The [WAF workflow](../.github/workflows/waf.yml) previews the proposed rules with a mock provider. The WAF verification host belongs to the production zone and uses the same Terraform state as the production host.

#### WAF verification access

1. In the account that owns the production zone, protect the verification hostname and all its paths (including `/mcp`) with a [self-hosted Access application](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#protect-a-specific-hostname-custom-domain-or-path). Add a **Service Auth** policy for a dedicated [WAF service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/). Enable **401 Response for Service Auth policies** so anonymous probes receive a deterministic denial.
2. Keep the bare hostname in the GitHub Actions repository secret `WAF_VERIFY_HOSTNAME`. Create a GitHub environment named `waf-verify`, restrict it to `main`, and set its secrets `WAF_VERIFY_ACCESS_CLIENT_ID` and `WAF_VERIFY_ACCESS_CLIENT_SECRET` from the WAF token. Reuse the hostname, Access policy and credentials between WAF changes. If the hostname changes, review the host expressions in `plan` and run `apply` before verifying the new host.

#### WAF state and credentials

1. Create a private R2 bucket for Terraform state. Keep it outside the raw data expiry policy. Create R2 S3 credentials with **Object Read & Write** access limited to this bucket. Create a separate Cloudflare API token with **Zone WAF Write** limited to the production zone. See [Cloudflare's R2 backend guide](https://developers.cloudflare.com/terraform/advanced-topics/remote-backend/).
2. In the GitHub `production` environment, set variables `WAF_STATE_BUCKET` and `CLOUDFLARE_ZONE_ID`. Set secrets `R2_STATE_ACCESS_KEY_ID`, `R2_STATE_SECRET_ACCESS_KEY`, and `CLOUDFLARE_WAF_API_TOKEN`. The workflow also uses the existing `CLOUDFLARE_ACCOUNT_ID` secret.
3. Inspect the two zone [phase entry points](https://developers.cloudflare.com/ruleset-engine/basic-operations/view-rulesets/). Include any existing rules in the corresponding Terraform resource and import each existing entry point before the first apply. An empty entry point may exist even if the dashboard shows zero rules. The hostname filter skips the entire rate limiting phase on matching paths. If another rule already limits those paths on production, resolve that overlap before installing the filter.

For local planning or import, work in `infra/cloudflare`. Set `TF_VAR_cloudflare_zone_id` to the zone ID, `TF_VAR_waf_verify_hostname` to the verification host, `CLOUDFLARE_API_TOKEN` to the WAF token, and `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` to the bucket credentials. The commands below also use `CLOUDFLARE_ACCOUNT_ID`, `WAF_STATE_BUCKET`, and the entry point IDs from step 3 as `RATE_LIMIT_RULESET_ID` (`http_ratelimit` phase) and `CUSTOM_RULESET_ID` (`http_request_firewall_custom` phase).

```sh
export AWS_ENDPOINT_URL_S3="https://${CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com"
terraform init -lockfile=readonly -backend-config="bucket=${WAF_STATE_BUCKET}"
# Run the matching import only if the entry point exists and is not yet in state.
terraform import cloudflare_ruleset.rate_limit "zones/${TF_VAR_cloudflare_zone_id}/${RATE_LIMIT_RULESET_ID}"
terraform import cloudflare_ruleset.custom "zones/${TF_VAR_cloudflare_zone_id}/${CUSTOM_RULESET_ID}"
terraform plan
```

#### First-time zone setup

Before the zone rate limit is first enabled, run `plan` and confirm the intended hosts in the filter expression. Use `prepare-host-filter` to install the custom rules. In [Cloudflare Rules simulator](https://developers.cloudflare.com/rules/simulator/), verify that a protected path on each participating host does not match the skip rule. Then run `apply` from the same revision.

#### Verify a WAF change

1. Create a temporary Worker in the account that owns the `powdercrawl.com` zone. Serve a homepage with `X-Robots-Tag: noindex`, a successful MCP ping, and HTTP 406 for the unsupported JSON format on both `/observations/search` and `/forecast` used by the [verification probes](../scripts/release/verify-waf.mjs). Leave D1, R2 and Cron unconfigured and disable the Worker's `workers.dev` route and preview URLs.
2. Under **Settings → Domains & Routes**, attach the hostname in `WAF_VERIFY_HOSTNAME` as a Custom Domain. Once the domain is active and the WAF change has been applied, run **Actions → WAF → Run workflow → verify-zone** on `main`.
3. At the end of the check, including a failed or cancelled run, detach the Custom Domain and delete the temporary Worker. Keep the [verification access settings](#waf-verification-access) and zone rules for the next change.

#### Production rollout and recovery

- For an already active zone rate limit, run `plan` after merge. A hostname-only rollout should update the existing skip expression in place. Compare the threshold with normal MCP sessions and release probes, including clients sharing an outbound IP. Run `apply` to start enforcement on the added host. To roll back production independently, remove its hostname, update the test, then plan and apply the reviewed change.
- For the bot challenge on a host, request a data page such as `/stations` and the home page with a user agent containing `bot`. The data page returns HTTP 403 with `cf-mitigated: challenge`, the home page succeeds, and the data page succeeds without that user agent. Check in Security Events which clients the rule matches. To roll back production independently, remove its hostname from `bot_challenge_hosts`, update the test, then plan and apply the reviewed change.
- For the browser challenge on point forecasts, open a forecast page in a browser and confirm that it loads, after a challenge if one appears. Location search and `.md` pages must load without one. Then compare web misses in `forecast.request` with the day before. To roll it back, remove `forecast_page_view` from the challenge rule, update the test, then plan and apply the reviewed change.
- For the forecast block, check Security Events for verified crawlers matching the [forecast rule](../infra/cloudflare/waf.tf). Confirm that user-directed AI fetches reach the Worker. To roll back the block on production alone, remove its hostname from `forecast_hosts`, update the test, then plan and apply the reviewed change.
- After applying a WAF change, [verify it with a temporary Worker](#verify-a-waf-change). For a production Worker release, run the [release probe](../scripts/release/probe.mjs) against the production origin after deployment and check the next scheduled observation.
- The two hosts share the zone plan's single rate limiting rule (see [`infra/cloudflare-plans.json`](../infra/cloudflare-plans.json)) and a counter for each source IP at a Cloudflare location. Use the Terraform plan to review proposed rule changes. Live verification exercises the active rule. To test a different threshold before it applies to production, use a separate Cloudflare zone.
- During rollout, compare Security Events for the rule with Worker invocations, D1 rows read, and MCP success. If legitimate traffic is blocked, raise the threshold or disable the rate limit and apply the change.
- During an incident, narrow the affected host's emergency rule to the necessary paths, enable it, and apply. Disable it after recovery, then verify public reads and the latest observation time.

### Zone HSTS

The production zone sends `Strict-Transport-Security` from its edge settings, not from the Worker. Use a max-age of 12 months and include subdomains, without preload.

- Most visitors come back once a season, 8 to 10 months apart. A shorter max-age expires between seasons, so the first request of the season can go out over plain HTTP, often from public Wi-Fi at a resort.
- With `includeSubDomains`, browsers also refuse plain HTTP for names that do not exist, so a hostile network cannot show a page under an invented `powdercrawl.com` subdomain. Every subdomain added later must serve HTTPS from the start, including one that points to a third-party service with a CNAME.
- Browsers keep the policy for the whole max-age and show no way past a certificate error, and only an HTTPS response can shorten it. Preload is left off because removal from the browser lists takes months.

To change the setting:

1. Under **DNS → Records** in the `powdercrawl.com` zone, confirm that every hostname serves HTTPS with a valid certificate. If a CAA record exists, confirm it allows the certificate authorities that Cloudflare uses.
2. Under **SSL/TLS → Edge Certificates**, confirm that **Always Use HTTPS** is on.
3. Under **HTTP Strict Transport Security (HSTS)**, open **Change HSTS Settings**. Set **Max Age Header** to 12 months, turn on **Apply HSTS policy to subdomains**, leave **Preload** off, and keep **No-Sniff Header** as it is. Save.
4. Check the response header:

   ```sh
   curl -sI https://powdercrawl.com/ | grep -i strict-transport-security
   ```

   It returns `max-age=31536000; includeSubDomains`.

### Grafana monitoring

Use a private Grafana Cloud stack for the operator. The [Grafana workflow](../.github/workflows/grafana.yml) provisions the [Cloudflare data sources](../infra/grafana/terraform.tf), dashboards and email alerts, optionally also sent to Slack, for production and staging. The traffic dashboards and log alerts read the stack's own Loki and Tempo data sources, which receive the [log and trace export](#log-and-trace-export).

1. Create a Grafana service account in the stack with permissions to manage data sources, folders, dashboards, alert rules and contact points. Issue a token for Terraform. Infinity is [preinstalled on Grafana Cloud](https://grafana.com/docs/plugins/yesoreyeram-infinity-datasource/latest/installation/).
2. Create a dedicated Grafana read token for each Cloudflare account. Scope each token to its account with **Account Analytics Read** and **D1 Read**. Store the Terraform state in a private R2 bucket in the production account with locking and access limited to the operator and workflow. The state and saved plans contain the data source credentials.
3. Configure the following settings in the GitHub `production` environment, which runs the Grafana workflow.
   - Set `GRAFANA_URL` and `GRAFANA_STATE_BUCKET`, and the secrets `GRAFANA_SERVICE_ACCOUNT_TOKEN` and `GRAFANA_ALERT_EMAIL`. The R2 backend uses the production account ID and bucket credentials from [WAF state and credentials](#waf-state-and-credentials).
   - Keep the production account ID in `CLOUDFLARE_ACCOUNT_ID` and its Grafana token in `GRAFANA_CLOUDFLARE_READ_TOKEN`. Add the `powdercrawl-dev` account ID and its Grafana token as secrets `GRAFANA_STAGING_CLOUDFLARE_ACCOUNT_ID` and `GRAFANA_STAGING_CLOUDFLARE_READ_TOKEN`.
   - To also send alerts to Slack, create a Slack app with an [incoming webhook](https://api.slack.com/messaging/webhooks) for the alert channel and store its URL as the secret `GRAFANA_SLACK_WEBHOOK_URL`, then apply. To stop, delete the secret and apply. The [contact point](../infra/grafana/alerts.tf) defines when the Slack integration exists.
   - Set the variable `GRAFANA_D1_DATABASE_IDS` to a JSON object mapping `production` and `staging` to their D1 UUIDs.
4. A normal release applies Grafana changes after the production checks. For standalone maintenance, run **Actions → Grafana → Run workflow** on `main` with `plan`, review the plan, then run `apply`. For existing resources outside Terraform state, import them before applying. Rotate API tokens by replacing the GitHub secret, applying, verifying a query, and revoking the old token.
5. Open each dashboard and compare the Worker and D1 panels with the corresponding Cloudflare account over the same period. Confirm the account quota panel and alert evaluation show that account's usage for the same UTC day. Compare the latest observation hour and one station's history with its Powdercrawl page. After the Worker is deployed in that environment, call an MCP tool and check its row in Grafana. Analytics Engine creates the dataset on its first write. Only tool handlers write tool usage ([`server.ts`](../apps/worker/src/mcp/server.ts)).
6. Send a test message from the Grafana contact point and confirm receipt by email and, when configured, in Slack. On staging, compare the alert evaluation with the displayed observation age and check that fresh data clears a stale alert. During the first 72 hours, check D1 reads on the normal collection and recovery paths against the [release budget](#release-measurements). Use the Cloudflare dashboard or D1 query metadata to measure monitoring overhead before increasing refresh frequency.

When upgrading the Grafana provider, run `terraform providers lock -platform=darwin_arm64 -platform=linux_amd64` in `infra/grafana` and commit the lock file so both local development and CI verify the installed package.

### Log and trace export

Workers Logs and Workers Traces keep seven days in Cloudflare, where the [release report](#match-queries-to-worker-traces) reads them. The Worker also exports both to the operator's Grafana Cloud stack through the OpenTelemetry destinations named in the [Wrangler configuration](../wrangler.jsonc). [`observability.ts`](../apps/worker/src/observability.ts) defines the request summary line, the error lines and the trace attributes. Request URLs in both are recorded without query strings because the copies leave Cloudflare.

Create the destinations in each Cloudflare account (`powdercrawl-dev` for staging, and the production account) before deploying a configuration that names them.

1. In Grafana Cloud, open the stack's **OpenTelemetry** tile and create an access policy token limited to `logs:write` and `traces:write`. Note the OTLP endpoint and the `Authorization` header value it shows.
2. In the Cloudflare account, open **Observability → Destinations → Add destination**. Create `powdercrawl-grafana-logs` with type **Logs** and the endpoint followed by `/v1/logs`, and `powdercrawl-grafana-traces` with type **Traces** and the endpoint followed by `/v1/traces`. Add the `Authorization` header to both. See [Cloudflare's Grafana Cloud guide](https://developers.cloudflare.com/observability/export/opentelemetry/grafana-cloud/).
3. Deploy, then open Grafana **Explore**. Check that Loki and Tempo both receive data for the Worker's service name, and that each destination in Cloudflare shows a recent export.

To rotate the token, create a new one, replace the header in all four destinations, confirm that new data arrives, and delete the old token. During the first 72 hours after enabling the export, compare usage in Cloudflare **Billable Usage** and the Grafana Cloud usage dashboard with their allowances. If either grows toward its limit, lower `traces.head_sampling_rate` first.

Each environment's [traffic dashboard](../infra/grafana/dashboards/traffic.json.tftpl) and [CPU dashboard](../infra/grafana/dashboards/cpu.json.tftpl) read these copies. [`alerts.tf`](../infra/grafana/alerts.tf) defines the alerts on them, and each alert's summary says what to check first. The [release verification](#verify-a-staging-release) and the [release probe](../scripts/release/probe.mjs) are logged as the `release-check` client and do not fire **AI clients over a budget**.

### Ingestion heartbeat

An external heartbeat monitor confirms that hourly ingestion keeps succeeding. Only after fetched JMA files pass parsing and their rows are committed to D1, the main Worker asks the [heartbeat Worker](../apps/heartbeat/src/index.ts) to ping it ([`heartbeat.ts`](../apps/worker/src/ingest/shared/heartbeat.ts)). [Architecture](architecture.md#technology-choices) explains why a separate Worker holds the monitor URL. This is separate from data freshness, which the Grafana stale-observation alert checks against D1. Failures send no ping, because retries within the hour are normal. A missing ping raises the incident.

The heartbeat is optional and set per environment. Without the secret, the Worker sends nothing.

1. In Better Stack, create a [heartbeat monitor](https://betterstack.com/docs/uptime/cron-and-heartbeat-monitor/) for each environment you want to watch. Expect a heartbeat every hour, and allow a grace period of about one hour so the incident aligns with the Grafana alert.
2. Store the monitor's secret URL as the `INGEST_HEARTBEAT_URL` environment secret in GitHub, then run the release workflow. The deploy workflow uploads it as a secret of the heartbeat Worker, so GitHub stays the source of truth. A value set directly with `wrangler secret put` is overwritten by the next deploy.
3. After the next hourly publication, confirm that the monitor leaves **Pending**. To stop sending, delete the GitHub secret and redeploy. To rotate a leaked URL, reset it in Better Stack, update the secret and redeploy.

### Staging URL

Copy the `workers.dev` hostname from the staging Worker's **Settings → Domains & Routes** in `powdercrawl-dev`. Use the same hostname as the `STAGING_HOSTNAME` environment secret.

```sh
export POWDERCRAWL_URL='https://<hostname>'
```

## MCP tool changes

1. In the **Check** run summary, read the [tools/list diff](../scripts/pull-requests/compare-mcp-tools.mjs) against the pull request base. Confirm that removals and other breaking changes are intentional. They are allowed before the first stable release.
2. Update `toolsRevision` in [toolUpdate](../apps/worker/src/mcp/tools.ts). Check that the notice covers capabilities a cached connection may lack and that the [onboarding skill](../plugins/chatgpt/skills/powdercrawl/SKILL.md) and the [Claude skill](../plugins/powdercrawl/skills/powdercrawl/SKILL.md) use the current tools and arguments. Explain any unchanged guidance in the pull request.
3. On staging, compare the tools and schemas visible in existing ChatGPT and Claude connections with a fresh `tools/list`. Try a question that depends on the change before refreshing. If the answer is limited, check the update guidance. Refresh or reconnect, start a new chat, inspect the schemas again and repeat the question. Confirm the tool call uses the expected arguments.
4. After production deployment, [package the plugin](#chatgpt-plugin) and submit a new version in ChatGPT when its bundled skill or connection needs updating. For the Claude plugin, [release an update](#update-the-claude-plugin). Once published, repeat the existing and refreshed connection checks on production. Record results in the issue or pull request.

## ChatGPT plugin

### ChatGPT domain verification

1. Add `OPENAI_APPS_CHALLENGE` to the environment's secrets. Any dummy value works for staging. For production, use the token from the OpenAI submission portal, with no spaces or line breaks. The value becomes publicly readable.
2. Run the release workflow. The token is read at build time, so updates also need a redeploy. Deleting the secret and redeploying makes the URL return 404 again.
3. To check the staging build, request `$POWDERCRAWL_URL/.well-known/openai-apps-challenge` with the staging Access token. For submission, open <https://powdercrawl.com/.well-known/openai-apps-challenge> and select **Verify Domain** in the portal. See [OpenAI's domain verification](https://developers.openai.com/plugins/deploy/submission#domain-verification-details).

### Production package

```sh
npm run package:chatgpt
unzip -Z1 'plugins/dist/chatgpt/powdercrawl-<version>.zip'
```

The [plugins README](../plugins/README.md#contents) describes the files in the ZIP.

To test the production package format against staging, run `npm run package:chatgpt -- --staging` with `POWDERCRAWL_URL` set. This writes `plugins/dist/chatgpt/powdercrawl-staging-<version>.zip`.

### Staging personal plugin

Use **Powdercrawl (Staging)** to try the staging tools in ChatGPT.

1. In ChatGPT, open **Plugins → Add → Add custom MCP server**. Name it **Powdercrawl Staging MCP**, enter `$POWDERCRAWL_URL/mcp`, set authentication to **None**, review the risks, and create it as a plugin. For an existing connection, check that its URL points to the new staging host.
2. In Plugin Creator, open the **Powdercrawl Staging MCP** source, get its `.app.json`, and read the connection's `id` under `apps`.
3. Build the personal ZIP. Do not commit the App ID or the ZIP.

   ```sh
   export POWDERCRAWL_APP_ID='<id>'
   node scripts/release/package-chatgpt-plugin.mjs --app-id "$POWDERCRAWL_APP_ID"
   unzip -Z1 'plugins/dist/chatgpt/powdercrawl-staging-personal-<version>.zip'
   ```

4. In Plugin Creator, upload it as the personal plugin **Powdercrawl (Staging)**, or update the existing release.
5. Reload the plugin list, start a new chat, and select **Powdercrawl (Staging)** with `@`.

### Manual check

Ask the questions in the review test cases in `plugins/chatgpt/plugin.json`, in Japanese and in English. For each answer, open the Powdercrawl page it cites. Check that it matches the `url` the tool returned, and that English questions cite pages under `/en/`. If the web page's reference time differs from the MCP observation time, fetch again before comparing.

## Claude plugin

Anthropic's directory reads the plugin from this repository, so there is no package to build. [Submit your plugin](https://claude.com/docs/plugins/submit.md) describes each step of the portal.

### Check the Claude plugin locally

1. Run the checks that Claude Code shares with the directory. The portal runs more checks, and a security scan follows the submission.

   ```sh
   claude plugin validate --strict --profile directory plugins/powdercrawl
   ```

2. Start a session with the plugin, and check that `/mcp` lists the Powdercrawl server as connected.

   ```sh
   claude --plugin-dir plugins/powdercrawl
   ```

3. Ask the questions from the [manual check](#manual-check).

### Submit the Claude plugin

The repository and folder cannot change after submission. The directory reads the icon only on the first submission.

1. Merge the plugin to `main`.
2. Sign in to claude.ai with a paid plan, in the organization that submits the Powdercrawl MCP server. The server is a separate submission, as an **MCP connector**. Submitting both from one organization lets you pair the two listings.
3. Open <https://claude.ai/directory/manage>, select **Submit new**, and choose **Plugin bundle**.
4. Enter `codemountains/powdercrawl` as the repository and `plugins/powdercrawl` as the plugin path. Leave the branch empty to follow the default branch. If the portal asks, connect a GitHub account that can push to this repository.
5. Select **Validate**. Fix any blocking finding on `main`, then validate again.
6. Check the listing details, and answer the data handling questions from the [privacy policy](https://powdercrawl.com/en/privacy). Submit for review.
7. When the version passes, select **Publish** on the plugin's page.

### Update the Claude plugin

1. Raise `version` in both [manifests](../plugins/README.md#contents). Installed copies are updated only when it rises.
2. Repeat the [local check](#check-the-claude-plugin-locally), then merge to `main`.
3. The directory finds and scans the new commit. To start the scan at once, select **Check for new commits** on the plugin's page. Check the result under **Versions**, and publish the version if auto-publish is off.

## Release measurements

The release is approved only when measurements in the environment that `releaseMeasurement` names under `workers` in [`infra/cloudflare-plans.json`](../infra/cloudflare-plans.json) show:

- CPU p95 of 8 ms or less for each kind of execution, with no failures from the CPU limit
- every quota at 80% or less of its daily or monthly allowance in that environment's plan, on both a normal day and a recovery day
- values matching the JMA files, and gaps recovered within 24 hours

Record the date, sample count, median, p95, maximum, failures, other usage in the account, and the assumptions behind 30-day projections. Post the results to the [release issue](https://github.com/codemountains/powdercrawl/issues). Keep working files in `.tmp/`.

### What to measure

1. Note the account's existing Workers, D1, and R2 usage. Collect for 72 hours on staging, and confirm that 3 skipped hours are restored within 24 hours, that jobs resume after a stop following an R2 write, and that re-running an unchanged hour writes nothing.
2. Aggregate CPU time, wall time, outcome, and subrequests per Cron expression and HTTP route. Count MCP initialization and tool listing as requests.
3. Fetch latest, search, history, and rankings through HTML, Markdown, and MCP, separating cache hits from misses. Include 336-hour hourly history, 30-day daily history, and 100-row rankings.
4. For soundings, compare the national page and a station history across both languages, Markdown and MCP. Verify the same reference times, gaps, units and source reports. Replay an interrupted collection and an unchanged listing. Verify recovery without a second download after an R2 write, and zero D1 writes on an unchanged listing with no work due. Include both caches and retries in the transfer and request totals.
5. On day 15 (hourly retention reached) and day 31 (daily retention reached), record D1 size, rows added and deleted, and R2 storage before and after expiry.

### Match queries to Worker traces

After deploying to staging, set `POWDERCRAWL_URL`, `POWDERCRAWL_WORKER=powdercrawl-staging`, `CLOUDFLARE_ACCOUNT_ID`, and a `CLOUDFLARE_API_TOKEN` with **Workers Observability Write** or **Observability Write**. Set `FROM` and `TO` to ISO 8601 times with a time zone that cover the probes and Cron runs. See the [Workers Logs Query API](https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/telemetry/methods/query/).

```sh
mkdir -p .tmp/release
node scripts/release/probe.mjs "$POWDERCRAWL_URL" > .tmp/release/probes.jsonl
node scripts/release/traces.mjs "$POWDERCRAWL_WORKER" "$FROM" "$TO" > .tmp/release/traces.jsonl
node scripts/release/report.mjs .tmp/release/traces.jsonl .tmp/release/probes.jsonl > .tmp/release/report.json
```

- The [probe](../scripts/release/probe.mjs) fetches each web URL in both languages as HTML and Markdown. It repeats cacheable pages to measure cache hits. It lists the MCP tools and calls each tool that reads station or observation data, which excludes `list_regions` and its fixed list of areas. It writes one line per HTTP request and exits with 1 on any failure.
- The report matches probes to traces by Ray ID. In `groups`, `cpuMs` and `wallMs` are Worker time and `probeElapsedMs` is time to response headers. If a `miss` sample is missing, measure again after the next publication.
- For soundings, review `upperAir.cycles`, backlog and failures. Check `cacheLagMs` p95 from the selected cache's LastModified to publication against the initial targets of 10 minutes during peak collection and 35 minutes outside it. Use `detectionLagMs` and `processingLagMs` to locate delays. Review recovery separately. Record upstream delay from the reference time to LastModified separately from Powdercrawl latency.
- Check `coverage` for failures, unmatched probes, and missing CPU data. A group whose `usageSamples` is lower than `samples` is partial.
- For a 15-day run, export logs daily within the retention period and name the files by UTC date. Check the [Workers Logs limits](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#limits) for that environment's plan. Use full UTC days for normal and recovery days, and compare `cronDays` with the dashboard.

### Project the release budget

Copy [`scripts/release/budget.example.json`](../scripts/release/budget.example.json) to `.tmp/release/budget-input.json` and replace the placeholder values with measurements:

| Input | Value |
| --- | --- |
| `queries` | Per operation, the highest D1 rows read on a web miss or bypass and MCP `maxRowsReadPerRequest`. For surface history, use the larger of hourly and daily. Include both `upperAirObservations` and `upperAirHistory` for the separate all-soundings traffic scenario. Include MCP initialization, notifications, listing, and streams in requests per query. |
| `normalDay`, `recoveryDay` | Worker runs, D1 rows read and written, and R2 Class A and B operations, excluding queries. Compare with `cronDays` and the dashboard. |
| `powdercrawlStorage`, `otherAccountUsage` | Peak D1 size in bytes, R2 GB-month, and other usage in the account |
| `recoveryDaysIn30Days`, `measurementNote` | Expected recovery days per 30, the measurement period, data sources, and the basis for MCP connection frequency |

```sh
node scripts/release/budget.mjs .tmp/release/budget-input.json > .tmp/release/budget-report.json
```

The report shows usage for normal and recovery days and the largest daily query count that fits within 80% and 100% of each quota. The script exits with 0 when within budget, 1 above 80%, and 2 for invalid input.

### Local scale test

Collect 24 consecutive hours of real files named `YYYYMMDDHH00-<kind>.csv` in one directory. Include the corresponding `YYYYMMDDHH00-amedas.json` files to check hourly temperature, wind and 1-hour snowfall against the station maps. File names use JST. Then run:

```sh
npm run build
npm run test:replay -- /path/to/csv
```

The test skips 3 hours, recovers them through normal gap filling, and compares every station's values and quality codes with the source files. It then expands the data to 15 days in an isolated D1 database to measure expiry, history boundaries, and maximum-size queries.
