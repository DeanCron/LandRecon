import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.doUnmock('./airportNoise')
  vi.resetModules()
})

// A fresh copy of the loader, so nothing is cached from an earlier test.
async function freshLoader() {
  vi.resetModules()
  return (await import('./loadAirportNoise')).loadAirportNoiseModule
}

describe('loadAirportNoiseModule', () => {
  it('shares one load between callers', async () => {
    const factory = vi.fn(() => ({ createNoiseLayer: vi.fn() }))
    vi.doMock('./airportNoise', factory)
    const load = await freshLoader()

    const [a, b] = await Promise.all([load(), load()])

    expect(a).toBe(b)
    expect(factory).toHaveBeenCalledTimes(1)
  })

  it('tries again after a failed load instead of replaying the failure', async () => {
    vi.doMock('./airportNoise', () => {
      throw new Error('Failed to fetch dynamically imported module')
    })
    const load = await freshLoader()
    await expect(load()).rejects.toThrow()

    vi.resetModules()
    vi.doMock('./airportNoise', () => ({ createNoiseLayer: vi.fn() }))
    await expect(load()).resolves.toHaveProperty('createNoiseLayer')
  })
})
