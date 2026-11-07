type AirportNoiseModule = typeof import('./airportNoise')

let airportNoiseModulePromise: Promise<AirportNoiseModule> | null = null

export function loadAirportNoiseModule(): Promise<AirportNoiseModule> {
  if (!airportNoiseModulePromise) {
    const pending = import('./airportNoise')
    airportNoiseModulePromise = pending
    // Don't remember a failure. Browsers may still replay it for the same URL:
    // Chromium until the page is reloaded, WebKit even across reloads of the
    // same tab (a new tab recovers). So this only helps where imports retry.
    pending.catch(() => {
      if (airportNoiseModulePromise === pending) airportNoiseModulePromise = null
    })
  }
  return airportNoiseModulePromise
}
