import { combineAbortSignals } from '../utils/abort'
import { fetchOverpass, type OverpassElement } from './overpass'

// ── Nearest airport (Airport Noise card detail) ─────────────────────────
// The noise card can name the airport behind a contour ("Charlotte Douglas
// International (CLT)"). The contour itself comes from the PMTiles lookup,
// which carries no airport names, so the name is resolved separately from OSM
// via Overpass. That goes through a public mirror and can run to its full
// timeout, so it is strictly best-effort: callers must never gate the card, the
// score or the rest of the report on it.
export const NEAREST_AIRPORT_RADIUS_MI = 15
export const NEAREST_AIRPORT_TIMEOUT_MS = 15000
const MILES_TO_METERS = 1609.34
const METERS_PER_DEG_LAT = 111320
const EARTH_RADIUS_M = 6371000

// Great-circle distance with the same math as Leaflet's LatLng.distanceTo, kept
// local so this module doesn't need Leaflet.
function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h))
}

export interface NearestAirport {
  // Display name (name, official name, or "Unknown Airport"). Never empty.
  name: string
  // IATA code, or the aerodrome's ref when it has no IATA code.
  code: string | null
}

// Pure reducer over Overpass aerodrome elements (nodes carry lat/lon, ways and
// relations carry a `center`). Returns the aerodrome closest to `center`, or
// null when none of the elements has usable coordinates. Exported so the
// selection and fallback rules are unit-tested without touching the network.
export function nearestAirportFromElements(
  center: { lat: number; lng: number },
  elements: OverpassElement[],
): NearestAirport | null {
  let best: NearestAirport | null = null
  let minDist = Infinity
  for (const el of elements) {
    const lat = el.lat ?? el.center?.lat
    const lng = el.lon ?? el.center?.lon
    if (lat == null || lng == null) continue
    const dist = haversineMeters(center, { lat, lng })
    if (dist < minDist) {
      minDist = dist
      best = {
        name: el.tags?.name || el.tags?.official_name || 'Unknown Airport',
        code: el.tags?.iata || el.tags?.['iata:code'] || el.tags?.ref || null,
      }
    }
  }
  return best
}

// Look up the nearest aerodrome within NEAREST_AIRPORT_RADIUS_MI. Never
// rejects: a failed, timed-out or aborted lookup resolves null, because the
// airport name is optional and the contour result stands without it. The
// lookup is capped at NEAREST_AIRPORT_TIMEOUT_MS overall (including any time
// spent queued behind other Overpass requests), in addition to `signal`.
export async function fetchNearestAirport(
  center: { lat: number; lng: number },
  signal?: AbortSignal,
): Promise<NearestAirport | null> {
  try {
    const radiusDeg = (NEAREST_AIRPORT_RADIUS_MI * MILES_TO_METERS) / METERS_PER_DEG_LAT
    const bbox = `${center.lat - radiusDeg},${center.lng - radiusDeg * 1.5},${center.lat + radiusDeg},${center.lng + radiusDeg * 1.5}`
    const query = `[out:json][timeout:15];(
      node["aeroway"="aerodrome"](${bbox});
      way["aeroway"="aerodrome"](${bbox});
      relation["aeroway"="aerodrome"](${bbox});
    );out body center;`
    const data = await fetchOverpass(query, {
      timeoutMs: NEAREST_AIRPORT_TIMEOUT_MS,
      signal: combineAbortSignals([signal, AbortSignal.timeout(NEAREST_AIRPORT_TIMEOUT_MS)]),
      label: 'nearest-airport',
    })
    return nearestAirportFromElements(center, data?.elements ?? [])
  } catch {
    return null
  }
}
