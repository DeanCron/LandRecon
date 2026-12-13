import { describe, expect, it } from 'vitest'
import { formatTomTomAddress, rankAddressSuggestions, type TomTomSuggestion } from './addressSuggestions'

function suggestion(id: string, streetName: string, postalCode: string): TomTomSuggestion {
  return { id, type: 'Point Address', address: { streetNumber: '350', streetName, municipality: 'New York', countrySubdivision: 'NY', postalCode } }
}

describe('rankAddressSuggestions', () => {
  const results = [
    suggestion('street', '5th Street', '11215'),
    suggestion('avenue-1', '5th Avenue', '10118'),
    suggestion('avenue-2', '5th Avenue', '10001'),
  ]

  it('promotes exact street-type matches without changing provider order within them', () => {
    const ranked = rankAddressSuggestions('350 5th Ave., New York', results)
    expect(ranked.map(({ id }) => id)).toEqual(['avenue-1', 'avenue-2', 'street'])
    expect(formatTomTomAddress(ranked[0])).toBe('350 5th Avenue, New York, NY 10118')
  })

  it('keeps provider order when a query is partial or has no exact match', () => {
    expect(rankAddressSuggestions('350 5th A', results)).toEqual(results)
    expect(rankAddressSuggestions('351 5th Ave', results)).toEqual(results)
  })
})
