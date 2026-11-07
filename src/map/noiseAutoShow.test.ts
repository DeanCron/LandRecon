import { describe, expect, it } from 'vitest'
import { shouldAutoShowNoise, type NoiseAutoShowState } from './noiseAutoShow'

const ready: NoiseAutoShowState = {
  reportReady: true,
  noiseError: false,
  noiseLevel: 60,
  locationKey: '2111 Little Rock Rd',
  handledLocationKey: null,
}

describe('shouldAutoShowNoise', () => {
  it('fires once the report finds the address inside a contour', () => {
    expect(shouldAutoShowNoise(ready)).toBe(true)
  })

  it('waits until the address is geocoded so a previous address cannot trigger it', () => {
    expect(shouldAutoShowNoise({ ...ready, reportReady: false })).toBe(false)
  })

  it('does not fire when the noise data failed to load', () => {
    expect(shouldAutoShowNoise({ ...ready, noiseError: true })).toBe(false)
  })

  it('does not fire for an address outside every contour', () => {
    expect(shouldAutoShowNoise({ ...ready, noiseLevel: null })).toBe(false)
  })

  it('does not fire again for a location it already handled', () => {
    const handled = { ...ready, handledLocationKey: ready.locationKey }
    expect(shouldAutoShowNoise(handled)).toBe(false)
  })

  it('fires again for a different location', () => {
    const other = { ...ready, handledLocationKey: '1 Other St', locationKey: ready.locationKey }
    expect(shouldAutoShowNoise(other)).toBe(true)
  })
})
