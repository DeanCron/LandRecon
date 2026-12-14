# Land Recon

A web app for exploring U.S. land data and map layers by street address.

## Getting Started

```bash
npm install
npm run dev
```

## Tech Stack

- **React 19** with TypeScript
- **Vite** for dev server and bundling
- **Leaflet** for interactive maps, with **Google Maps Tiles** (street + satellite basemaps) and **PMTiles** for offline-friendly airport-noise contours
- **React Router** for client-side routing
- **TomTom** Search API for geocoding, address autocomplete, and live traffic-flow tiles (US-only — `countrySet=US` is enforced on typeahead, forward geocode, and reverse geocode)
- **Google Places API** for transit stops, hospital/ER, and Costco lookups
- **EPA ArcGIS** services for Superfund site boundaries
- **nginx + Node sidecar (`sharp`)** for per-address Open Graph cards rendered at request time
- **GitHub Actions → Azure Container Apps** for deploy; **Azure Blob Storage** for nightly Overpass snapshot blobs (cameras, crowd, transit) crawled via a 3-endpoint rotation

## Project Structure

```
src/
  App.tsx          # Route definitions
  main.tsx         # App entry point
  index.css        # Global styles / CSS variables
  pages/
    HomePage.tsx   # Address search with autocomplete + "Use my location"
    MapPage.tsx    # Map view with geocoded marker, layers, and Recon Report
server/
  og.mjs                # OG sidecar (127.0.0.1:3002): /og.png + /share with LRU caches
  render-og-image.mjs   # Shared SVG-to-PNG renderer used at build and request time
  dev-todos.mjs         # Dev todo list sidecar
scripts/
  generate-og-image.mjs # Build-time brand-level og-image.png
smoke-test.mjs        # 100-address production smoke test (see below)
smoke-addresses.json  # Curated address fixtures (urban / suburban / rural)
lib/conus-crawl.mjs   # Overpass crawler with 3-endpoint rotation
nginx.conf              # UA-fork: crawlers on /map get sidecar HTML with per-URL OG tags
Dockerfile              # Multi-stage; runtime installs sharp + DejaVu fonts on Alpine
entrypoint.sh           # Launches og.mjs + dev-todos.mjs, execs nginx as PID 1
```

## Recon Report Evidence

After an address or location is matched, the report opens with the matched
location, check progress, and findings before the grade. Choose **View map**
to see the map, then **Report** to return to the findings.

For typed addresses, the report checks that the provider matched the street
address and the supplied locality or ZIP before analyzing the point. If the
match cannot be confirmed, edit the address or choose a search suggestion.
The report displays the matched address, including ZIP when supplied by the
provider. A matched address is not a verified property boundary.

Each factor in the Recon Report carries **explainability evidence** alongside its
A–F grade. The grade math is unchanged — evidence is purely additive and never
alters scores. For every factor the report shows:

- **State** — `Verified` (a definitive provider result), `Caution: limited data`
  (a usable-but-limited result, e.g. moderate wildfire hazard or `served`-only
  broadband), or `Data unavailable` (the lookup failed or is still loading).
  State is conveyed with text and `aria-label`, not colour alone.
- **Source and rule** — which provider answered and how the point was evaluated.
- **Freshness** — the data vintage where the provider exposes one.
- **Why it matters** — a short note on the factor's real-world impact.

The report shows progress while checks run, then puts the location score and
any missing-data note near the matched address. Findings appear beneath it.
Open **Why this score?** for the biggest deductions and the detailed rules,
or **Checks without data** for any missing results and retry options.
**No flags** lists checks that ran without flagging a finding.
For an optional drive estimate, choose **More → Check commute**.
**Run all checks again** clears the current results until new ones arrive and
moves keyboard focus to the report's progress.
Opening **Export & share** or **More** scrolls the report as needed to reveal
the actions without moving keyboard focus.
If airport noise data fails to load, choose **Reload page** to retry it.
A proximity finding is not a measurement of exposure or local impact. Saving is gated until every
analysis check completes, so each saved snapshot's grade, breakdown, and evidence
are trustworthy. Saved evidence persists with the analysis; legacy records saved
before this feature show "Evidence details unavailable for this saved analysis.
Re-analyze to refresh." and are refreshed on re-analysis.

The report puts **Save report**, **Export & share**, and **More** in a compact
toolbar below the findings. Only one action group opens at a time. **More**
includes an optional three-step tour. While scrolling, the compact sticky
header keeps **View map** available without covering the report.
On mobile, the map starts centered on the property at neighborhood scale;
highlighted findings remain on the map even when they are outside the initial view.
Choose **Layers** directly on the map to turn overlays such as flood zones on or off.
Address suggestions on home and map prioritize exact street-type matches
and display city, state, and ZIP on their own line when available.

## Downloadable PDF Report

The Recon Report panel has a **Download PDF** action that generates a
self-contained PDF of the current address — the overall grade, the data-quality
summary, every factor with its evidence (source, rule, why-it-matters,
freshness), a prominent "Incomplete data" callout for any checks that couldn't
complete, and a static map snapshot of the location. The PDF library is
lazy-loaded on first use, so it never affects initial page load. If the map
snapshot can't be fetched the report still downloads without it; scores in the
PDF always match the on-screen report.

## Score My Location

The location button on home and map runs a one-shot, high-accuracy browser
location request. Permission is requested only when you tap **Score my location**;
LandRecon does not continuously track your device. You can enter an address
instead, or retry after a permission, connection, or timeout error.

GPS reports analyze the measured coordinates, not the nearest street address.
The nearby address is context only. An accuracy circle and report text show the
device-reported uncertainty: this is an approximate location, **not a verified
property boundary**. US coverage must be confirmed before analysis; a confirmed
US location without a street address can still be scored.

Explicitly saved reports retain their coordinates, accuracy, and capture time
for reopening, comparison, and re-analysis. PDF and print reports include this
context. Sharing a GPS report reveals its analyzed location and capture
metadata; the share dialog warns before copying or sharing. Location parameters
are removed from the browser URL before analytics starts, and coordinates are
not sent in analytics events. Location/data providers still receive the point
needed to perform your requested lookup. Existing address-only saved reports
continue to work.

The mobile report uses scrollable content, wrapping unavailable-check labels
and actions, 44-pixel touch targets, and bottom safe-area spacing. To exercise
the GPS flow with mocked providers and browser geolocation (no paid API calls),
start the dev server on port 5179 with `VITE_TOMTOM_API_KEY=test-key` and
`VITE_GOOGLE_MAPS_KEY=test-key`, then run:

```bash
node scripts/location-report-check.mjs
npm run test:server
```

`LOCATION_TEST_URL` overrides the dev-server URL. `LOCATION_TEST_ARTIFACTS`
optionally selects a directory for phone/desktop screenshots.

## Share Previews (Open Graph)

Sharing a `/map?address=…&layers=…&base=…` URL on iMessage, Slack, Discord,
Facebook, etc. yields a personalized preview card showing the address, the
active layers, and the basemap.

- nginx detects ~24 crawler user agents and forks `/map` requests to the
  sidecar's `/share` endpoint, which serves `index.html` with the OG/Twitter
  tags rewritten to per-URL values.
- The sidecar's `/og.png` renders the card via an SVG template piped through
  `sharp`. Cards are cached (LRU 200) and the default card is pre-warmed at
  startup. Cold render ≈120 ms, warm cache ≈7 ms.
- iMessage generates the preview on the **sender's device at send-time**, so
  a link shared before the OG pipeline was deployed will preview empty
  forever — append `?v=2` (or any cache-buster) to force a fresh fetch.

## Debugging

Both pages and the OG sidecar are silent by default and can be instrumented
on demand:

- **Browser** — `localStorage.setItem('LR_DEBUG','1'); location.reload()`.
  Logs are tagged: `[LR:geocode]`, `[LR:tiles]`, `[LR:cameras]`, `[LR:er]`,
  `[LR:ems]`, `[LR:costco]`, `[LR:superfund]`, `[LR:crowd]`, `[LR:places-cache]` (cache HIT/MISS), etc.
- **Analytics** — append `?ga_debug` to any URL (or
  `localStorage.setItem('LR_GA_DEBUG','1')`) to verify the GA4 pipeline. This
  overrides the Do-Not-Track opt-out, sets GA4 `debug_mode` so hits appear in
  **GA4 → Admin → DebugView** in real time (instead of the 24–48h report lag),
  and logs every call under `[LR:analytics]`. Append `?ga_debug=0` to clear it.
- **OG sidecar** — set `LR_DEBUG_OG=1` (or `LR_DEBUG=1`) on the container.
  Each request logs `[og] png HIT/MISS addr=… layers=N base=… bytes=… 97ms ua=…`.

## Performance & Cost

The site is tuned for cheap idle and cheap per-visit costs:

- **Azure Container Apps scales to zero** (min 0, max 3, 0.5 vCPU / 1 GiB).
  Idle bill ≈ $1–3/mo. Cold start ≈ 3–5 s, mitigated by the OG sidecar's
  libvips pre-warm.
- **Snapshot blobs are immutable for 24 h**
  (`Cache-Control: public, max-age=86400, immutable`). Repeat visitors hit
  the browser/SW cache; CDN egress only happens once per visitor per day.
- **Google Places responses cached in IndexedDB** (`src/utils/placesCache.ts`).
  Keys are snapped to a ~1.1 km grid with a 7-day TTL, LRU-capped at 500.
  Collapses the ~5–10× duplicate queries fired as a user pans around a
  neighborhood.
- **OG card LRU + pre-warm**: default card seeded at sidecar startup; LRU
  200 entries. Cold render ≈ 120 ms, cache hit ≈ 7 ms.

## Smoke Tests

`scripts/smoke-test.mjs` exercises the live deployment end-to-end with 100
real US addresses curated across urban downtowns, suburban office parks, and
rural towns (`scripts/smoke-addresses.json`). For each address it hits
`/map` (browser UA), `/map` (crawler UA — verifying `og:title`, `og:image`,
`og:image:secure_url`, `og:url` are rewritten and `https://`), and
`/og.png` (verifying image/png with sane byte size). Pre-flight also
probes `/`, `/og-image.png`, and each of the four nightly Azure snapshot
blobs (must be ≤48 h old). With `VITE_TOMTOM_API_KEY` set, it adds a
TomTom forward-geocode check per address.

```bash
npm run smoke                                       # full run against prod
npm run smoke -- --only=rural --limit=5             # quick rural sample
npm run smoke -- --target=http://localhost:8080     # against local container
npm run smoke -- --skip-snapshots --skip-tomtom     # minimal mode
node scripts/smoke-test.mjs --help                  # all flags
```

Exit code is `0` if every check passes, `1` otherwise. A full per-address
report is written to `scripts/smoke-test-results.json`.
