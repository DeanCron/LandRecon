import { afterEach, expect, it, vi } from 'vitest'
import { resolveLocation, UnconfirmedAddressError } from './resolveLocation'
const gps = { kind: 'gps' as const, lat: 47.610123, lng: -122.33123, accuracy: 25, capturedAt: 1790680000000 }
const landmark = {
  type: 'Point Address',
  address: { streetNumber: '350', streetName: '5th Avenue', municipality: 'New York', countrySubdivision: 'NY', postalCode: '10118' },
  position: { lat: 40.7484, lon: -73.9857 },
}

function mockGeocode(result: unknown) {
  const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [result] })))
  vi.stubGlobal('fetch', request)
  return request
}

afterEach(() => vi.unstubAllGlobals())

it('analyzes the original GPS point rather than the nearby address', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    addresses: [{ position: '47.9,-122.9', address: { countryCode: 'US', freeformAddress: 'Nearby' } }],
  })))
  vi.stubGlobal('fetch', fetchMock)
  const point = await resolveLocation('Nearby', gps, 'test-key', new AbortController().signal)
  expect(point).toMatchObject({ lat: gps.lat, lng: gps.lng })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock.mock.calls[0][0]).toContain('/reverseGeocode/')
})

it('accepts a matching abbreviated street and returns its canonical label', async () => {
  mockGeocode(landmark)
  expect(await resolveLocation('350 5th Ave Apt 2, New York, NY 10118', null, 'test-key', new AbortController().signal))
    .toEqual({ address: '350 5th Avenue, New York, NY 10118', lat: 40.7484, lng: -73.9857 })
})

it.each([
  ['another street type', { ...landmark, address: { ...landmark.address, streetName: '5th Street' } }],
  ['another ZIP', { ...landmark, address: { ...landmark.address, postalCode: '11215' } }],
  ['a city-level result', { ...landmark, type: 'Geography' }],
])('refuses to score %s even if the coordinates are valid', async (_label, result) => {
  mockGeocode(result)
  await expect(resolveLocation('350 5th Ave, New York, NY 10118', null, 'test-key', new AbortController().signal))
    .rejects.toBeInstanceOf(UnconfirmedAddressError)
})

it('does not guess the locality of a street-only query', async () => {
  mockGeocode(landmark)
  await expect(resolveLocation('350 5th Ave', null, 'test-key', new AbortController().signal))
    .rejects.toBeInstanceOf(UnconfirmedAddressError)
})

it('does not forward geocode a chosen suggestion again', async () => {
  const request = mockGeocode(landmark)
  const selected = { address: '350 5th Avenue, New York, NY 10118', lat: 40.7484, lng: -73.9857 }
  expect(await resolveLocation(selected.address, null, 'test-key', new AbortController().signal, selected)).toEqual(selected)
  expect(request).not.toHaveBeenCalled()
})
