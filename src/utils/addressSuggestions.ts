export interface TomTomSuggestion {
  id: string
  type: string
  address: {
    streetNumber?: string
    streetName?: string
    municipality?: string
    countrySubdivision?: string
    postalCode?: string
    freeformAddress?: string
  }
  position?: { lat: number; lon: number }
}

export function addressSuggestionLines({ address }: TomTomSuggestion) {
  if (!address) return { primary: '', secondary: '' }
  const street = [address.streetNumber, address.streetName].filter(Boolean).join(' ')
  const locality = [address.municipality, [address.countrySubdivision, address.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ')
  return street
    ? { primary: street, secondary: locality }
    : { primary: address.freeformAddress || locality, secondary: '' }
}

export function formatTomTomAddress(suggestion: TomTomSuggestion): string {
  const { primary, secondary } = addressSuggestionLines(suggestion)
  return [primary, secondary].filter(Boolean).join(', ')
}

const STREET_TYPES: Readonly<Record<string, string>> = {
  avenue: 'ave', boulevard: 'blvd', circle: 'cir', court: 'ct',
  drive: 'dr', highway: 'hwy', lane: 'ln', parkway: 'pkwy',
  place: 'pl', road: 'rd', street: 'st', terrace: 'ter', trail: 'trl',
}
const STREET_SUFFIXES = new Set(Object.values(STREET_TYPES))

function streetType(token: string): string {
  return STREET_TYPES[token] ?? token
}

function streetTokens(value: string): string[] {
  return value.toLowerCase().replace(/\./g, '').match(/[a-z0-9-]+/g) ?? []
}

export function rankAddressSuggestions(query: string, suggestions: TomTomSuggestion[]): TomTomSuggestion[] {
  const queryTokens = streetTokens(query.split(',')[0])
  const matches: TomTomSuggestion[] = []
  const others: TomTomSuggestion[] = []
  for (const suggestion of suggestions) {
    if (!suggestion.address) continue
    const { streetNumber, streetName } = suggestion.address
    const street = streetTokens(`${streetNumber ?? ''} ${streetName ?? ''}`)
    const last = street.length - 1
    const exact = streetNumber && streetName && STREET_SUFFIXES.has(streetType(street[last]))
      && queryTokens.length >= street.length
      && street.every((token, i) => i === last
        ? streetType(token) === streetType(queryTokens[i])
        : token === queryTokens[i])
    if (exact) matches.push(suggestion)
    else others.push(suggestion)
  }
  return [...matches, ...others]
}
