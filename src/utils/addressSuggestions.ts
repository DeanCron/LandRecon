export interface TomTomSuggestion {
  id: string
  type: string
  address: {
    streetNumber?: string
    streetName?: string
    municipality?: string
    municipalitySubdivision?: string
    localName?: string
    countrySubdivision?: string
    countrySubdivisionName?: string
    countryCode?: string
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

export type MatchedAddress = { address: string; lat: number; lng: number }

const DIRECTIONS: Readonly<Record<string, string>> = { north: 'n', south: 's', east: 'e', west: 'w' }

function propertyTokens(value: string): string[] {
  return value.normalize('NFKD').toLowerCase().replace(/[\p{M}.'\u2019]/gu, '')
    .match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? []
}

function normalizedStreet(value: string): string[] {
  return propertyTokens(value).map((token) => streetType(DIRECTIONS[token] ?? token))
}

export function addressMatch(result: TomTomSuggestion | undefined, query?: string): MatchedAddress | null {
  if (!result || (result.type !== 'Point Address' && result.type !== 'Address Range')) return null
  const { address, position } = result
  if (!address || typeof address.streetNumber !== 'string' || !address.streetNumber.trim()
    || typeof address.streetName !== 'string' || !address.streetName.trim()
    || (address.countryCode && address.countryCode !== 'US')
    || !position || !Number.isFinite(position.lat) || Math.abs(position.lat) > 90
    || !Number.isFinite(position.lon) || Math.abs(position.lon) > 180) return null

  const places = [address.municipality, address.municipalitySubdivision, address.localName]
    .filter((name): name is string => typeof name === 'string' && Boolean(name.trim()))
  const regions = [address.countrySubdivision, address.countrySubdivisionName]
    .filter((name): name is string => typeof name === 'string' && Boolean(name.trim()))
  const zip = typeof address.postalCode === 'string' ? address.postalCode.match(/^\d{5}(?=$|-\d{4}$)/)?.[0] : undefined
  if (!places.length || !regions.length) return null

  if (query !== undefined) {
    const text = query.replace(/\s+(?:#\s*|(?:apt|apartment|ste|suite|unit)\.?\s+)[\w-]+(?=[,\s]|$)/i, '')
      .replace(/[,\s]+(?:usa?|united states(?: of america)?)\s*$/i, '')
    const street = normalizedStreet(`${address.streetNumber} ${address.streetName}`)
    const terms = propertyTokens(text)
    const enteredStreet = normalizedStreet(terms.slice(0, street.length).join(' '))
    if (!street.every((token, i) => token === enteredStreet[i])) return null

    const rest = terms.slice(street.length)
    const postal = rest.at(-1)?.match(/^(\d{5})(?:-\d{4})?$/)?.[1]
    if (postal && postal !== zip) return null
    if (postal) rest.pop()
    const region = regions.map(propertyTokens)
      .find((tokens) => tokens.length && tokens.join(' ') === rest.slice(-tokens.length).join(' '))
    if (region) rest.splice(-region.length)
    const place = places.some((name) => propertyTokens(name).join(' ') === rest.join(' '))
    if ((rest.length > 0 && !place) || (!postal && !(region && place))) return null
  }

  const label = `${address.streetNumber} ${address.streetName}, ${places[0]}, ${regions[0]}${zip ? ` ${zip}` : ''}`
  return { address: label, lat: position.lat, lng: position.lon }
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
