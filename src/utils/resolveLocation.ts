import { confirmUsGpsTarget } from './currentLocation'
import type { GpsTarget } from './locationTarget'
import { addressMatch, type MatchedAddress } from './addressSuggestions'

export class UnconfirmedAddressError extends Error {}

export async function resolveLocation(address: string, gps: GpsTarget | null, apiKey: string, signal: AbortSignal, selected?: MatchedAddress | null): Promise<MatchedAddress> {
  if (gps) {
    const confirmed = await confirmUsGpsTarget(gps, apiKey, signal)
    return { address, lat: confirmed.lat, lng: confirmed.lng }
  }
  signal.throwIfAborted()
  if (selected?.address === address) return selected
  const response = await fetch(
    `https://api.tomtom.com/search/2/geocode/${encodeURIComponent(address)}.json?key=${encodeURIComponent(apiKey)}&countrySet=US&limit=1`,
    { signal },
  )
  if (!response.ok) throw new Error('Address lookup failed. Check your connection and try again.')
  const data = await response.json()
  signal.throwIfAborted()
  const match = addressMatch(data?.results?.[0], address)
  if (!match) throw new UnconfirmedAddressError('We could not confirm this address. Choose a search suggestion or enter a street address with city and state or ZIP code.')
  return match
}
