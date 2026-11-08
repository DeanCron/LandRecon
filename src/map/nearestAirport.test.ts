import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  NEAREST_AIRPORT_RADIUS_MI,
  NEAREST_AIRPORT_TIMEOUT_MS,
  fetchNearestAirport,
  nearestAirportFromElements,
} from './nearestAirport'
import type { OverpassElement } from './overpass'
import * as overpass from './overpass'

// Charlotte, NC — close to CLT, with a smaller field further out.
const center = { lat: 35.2, lng: -80.9 }

describe('nearestAirportFromElements', () => {
  it('returns null when there are no elements', () => {
    expect(nearestAirportFromElements(center, [])).toBeNull()
  })

  it('returns null when no element has usable coordinates', () => {
    const els: OverpassElement[] = [
      { type: 'node', id: 1, tags: { name: 'No Coords Field' } },
      { type: 'way', id: 2, tags: { name: 'No Center Field' } },
    ]
    expect(nearestAirportFromElements(center, els)).toBeNull()
  })

  it('picks the closest aerodrome regardless of order or element type', () => {
    const els: OverpassElement[] = [
      { type: 'node', id: 1, lat: 35.5, lon: -80.5, tags: { name: 'Far Field' } },
      { type: 'way', id: 2, center: { lat: 35.21, lon: -80.91 }, tags: { name: 'Near Airport', iata: 'NEA' } },
      { type: 'relation', id: 3, center: { lat: 35.3, lon: -80.8 }, tags: { name: 'Middle Field' } },
    ]
    expect(nearestAirportFromElements(center, els)).toEqual({ name: 'Near Airport', code: 'NEA' })

    expect(nearestAirportFromElements(center, [...els].reverse())).toEqual({ name: 'Near Airport', code: 'NEA' })
  })

  it('reads node coordinates from lat/lon and way/relation coordinates from center', () => {
    const node: OverpassElement[] = [{ type: 'node', id: 1, lat: 35.2, lon: -80.9, tags: { name: 'Node Field' } }]
    const way: OverpassElement[] = [{ type: 'way', id: 2, center: { lat: 35.2, lon: -80.9 }, tags: { name: 'Way Field' } }]
    expect(nearestAirportFromElements(center, node)?.name).toBe('Node Field')
    expect(nearestAirportFromElements(center, way)?.name).toBe('Way Field')
  })

  it('skips coordinate-less elements and still finds a usable one', () => {
    const els: OverpassElement[] = [
      { type: 'way', id: 1, tags: { name: 'Broken' } },
      { type: 'node', id: 2, lat: 35.4, lon: -80.7, tags: { name: 'Usable' } },
    ]
    expect(nearestAirportFromElements(center, els)?.name).toBe('Usable')
  })

  it('falls back from name to official_name to "Unknown Airport"', () => {
    const at = { lat: 35.2, lon: -80.9 }
    expect(nearestAirportFromElements(center, [
      { type: 'node', id: 1, ...at, tags: { name: 'Named', official_name: 'Official' } },
    ])?.name).toBe('Named')
    expect(nearestAirportFromElements(center, [
      { type: 'node', id: 1, ...at, tags: { official_name: 'Official' } },
    ])?.name).toBe('Official')
    expect(nearestAirportFromElements(center, [
      { type: 'node', id: 1, ...at, tags: { aeroway: 'aerodrome' } },
    ])?.name).toBe('Unknown Airport')
    expect(nearestAirportFromElements(center, [
      { type: 'node', id: 1, ...at },
    ])?.name).toBe('Unknown Airport')
  })

  it('falls back from iata to iata:code to ref to null for the code', () => {
    const at = { lat: 35.2, lon: -80.9 }
    expect(nearestAirportFromElements(center, [
      { type: 'node', id: 1, ...at, tags: { iata: 'CLT', 'iata:code': 'XXX', ref: 'YYY' } },
    ])?.code).toBe('CLT')
    expect(nearestAirportFromElements(center, [
      { type: 'node', id: 1, ...at, tags: { 'iata:code': 'CLT', ref: 'YYY' } },
    ])?.code).toBe('CLT')
    expect(nearestAirportFromElements(center, [
      { type: 'node', id: 1, ...at, tags: { ref: 'KCLT' } },
    ])?.code).toBe('KCLT')
    expect(nearestAirportFromElements(center, [
      { type: 'node', id: 1, ...at, tags: { name: 'No Code Field' } },
    ])?.code).toBeNull()
  })
})

describe('fetchNearestAirport', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('queries aerodromes in a box around the address, labelled for telemetry', async () => {
    const spy = vi.spyOn(overpass, 'fetchOverpass').mockResolvedValue({ elements: [] })
    await fetchNearestAirport(center)

    expect(spy).toHaveBeenCalledTimes(1)
    const [query, opts] = spy.mock.calls[0]
    for (const type of ['node', 'way', 'relation']) {
      expect(query).toContain(`${type}["aeroway"="aerodrome"]`)
    }
    expect(query).toContain('out body center')
    expect(opts).toMatchObject({ label: 'nearest-airport', timeoutMs: NEAREST_AIRPORT_TIMEOUT_MS })

    // The bbox is `south,west,north,east`, centred on the address and sized
    // from the search radius (wider in longitude to cover the same distance).
    const bbox = /\(([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\)/.exec(query)
    expect(bbox).not.toBeNull()
    const [south, west, north, east] = bbox!.slice(1).map(Number)
    const radiusDeg = (NEAREST_AIRPORT_RADIUS_MI * 1609.34) / 111320
    expect(north - south).toBeCloseTo(2 * radiusDeg, 6)
    expect(east - west).toBeCloseTo(2 * radiusDeg * 1.5, 6)
    expect((north + south) / 2).toBeCloseTo(center.lat, 6)
    expect((east + west) / 2).toBeCloseTo(center.lng, 6)
  })

  it('resolves the nearest airport from the Overpass response', async () => {
    vi.spyOn(overpass, 'fetchOverpass').mockResolvedValue({
      elements: [
        { type: 'node', id: 1, lat: 35.5, lon: -80.5, tags: { name: 'Far Field' } },
        { type: 'way', id: 2, center: { lat: 35.21, lon: -80.91 }, tags: { name: 'Charlotte Douglas International Airport', iata: 'CLT' } },
      ],
    })
    await expect(fetchNearestAirport(center)).resolves.toEqual({
      name: 'Charlotte Douglas International Airport',
      code: 'CLT',
    })
  })

  it('resolves null for an empty or element-less response', async () => {
    const spy = vi.spyOn(overpass, 'fetchOverpass')
    spy.mockResolvedValueOnce({ elements: [] })
    await expect(fetchNearestAirport(center)).resolves.toBeNull()
    spy.mockResolvedValueOnce({})
    await expect(fetchNearestAirport(center)).resolves.toBeNull()
  })

  it('resolves null (never rejects) when the Overpass query fails', async () => {
    vi.spyOn(overpass, 'fetchOverpass').mockResolvedValue(null)
    await expect(fetchNearestAirport(center)).resolves.toBeNull()
  })

  it('resolves null (never rejects) when the Overpass call throws', async () => {
    vi.spyOn(overpass, 'fetchOverpass').mockRejectedValue(new Error('network down'))
    await expect(fetchNearestAirport(center)).resolves.toBeNull()
  })

  it('cancels the Overpass request when the caller aborts', async () => {
    const spy = vi.spyOn(overpass, 'fetchOverpass').mockResolvedValue({ elements: [] })
    const controller = new AbortController()
    await fetchNearestAirport(center, controller.signal)

    const passed = spy.mock.calls[0][1]?.signal
    expect(passed).toBeDefined()
    expect(passed!.aborted).toBe(false)
    controller.abort()
    expect(passed!.aborted).toBe(true)
  })

  it('caps the whole lookup at its timeout, in addition to the caller signal', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    vi.spyOn(overpass, 'fetchOverpass').mockResolvedValue({ elements: [] })
    await fetchNearestAirport(center, new AbortController().signal)
    expect(timeoutSpy).toHaveBeenCalledWith(NEAREST_AIRPORT_TIMEOUT_MS)
  })
})
