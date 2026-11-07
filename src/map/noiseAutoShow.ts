export interface NoiseAutoShowState {
  /** The geocode for `locationKey` has finished, so the analysis state is for it. */
  reportReady: boolean
  noiseError: boolean
  noiseLevel: number | null
  locationKey: string
  /** Location this was last decided for, whether the layer was switched on or not. */
  handledLocationKey: string | null
}

/**
 * Whether the report has just found this address inside an airport noise
 * contour and the map should now show those contours.
 *
 * Fires as soon as the contour level is known, without waiting for the rest of
 * the noise result (airport name) to finish loading.
 *
 * Once per location: after it fires, the caller records `locationKey` as
 * handled, so switching the layer off again sticks until a different address.
 */
export function shouldAutoShowNoise(state: NoiseAutoShowState): boolean {
  if (!state.reportReady || state.noiseError) return false
  // The report card treats any level as "inside a mapped contour".
  if (!state.noiseLevel) return false
  return state.handledLocationKey !== state.locationKey
}
