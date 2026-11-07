import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
// protomaps-leaflet reads Leaflet's global `L`, which the app gets from MapPage.
import 'leaflet'
import { EtagMismatch, type RangeResponse, type Source } from 'pmtiles'
import type { View } from 'protomaps-leaflet'
import { createNoiseLayer } from './airportNoise'
import { createResilientPMTiles, RequestTimeoutError, RetryingSource } from './resilientPmtiles'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const ok = (): RangeResponse => ({ data: new ArrayBuffer(4) })
const mockGetBytes = () => vi.fn<Source['getBytes']>()
const sourceOf = (getBytes: Source['getBytes']): Source => ({
  getKey: () => 'test.pmtiles',
  getBytes,
})
const noWait = { baseDelayMs: 0 }

describe('RetryingSource', () => {
  it('retries a dropped request and returns the retry', async () => {
    const resp = ok()
    const getBytes = mockGetBytes().mockRejectedValueOnce(new TypeError('Load failed')).mockResolvedValueOnce(resp)
    const onError = vi.fn()
    const src = new RetryingSource(sourceOf(getBytes), { ...noWait, onError })

    await expect(src.getBytes(0, 16384)).resolves.toBe(resp)
    expect(getBytes).toHaveBeenCalledTimes(2)
    expect(onError).not.toHaveBeenCalled()
  })

  it('gives up after the configured attempts and reports once', async () => {
    const err = new TypeError('Load failed')
    const getBytes = mockGetBytes().mockRejectedValue(err)
    const onError = vi.fn()
    const src = new RetryingSource(sourceOf(getBytes), { ...noWait, attempts: 3, onError })

    await expect(src.getBytes(0, 16384)).rejects.toBe(err)
    expect(getBytes).toHaveBeenCalledTimes(3)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(err)
  })

  it.each(['408', '429', '500', '503'])('retries HTTP %s', async (status) => {
    const getBytes = mockGetBytes()
      .mockRejectedValueOnce(new Error(`Bad response code: ${status}`))
      .mockResolvedValueOnce(ok())
    const src = new RetryingSource(sourceOf(getBytes), noWait)

    await src.getBytes(0, 1)
    expect(getBytes).toHaveBeenCalledTimes(2)
  })

  it.each(['403', '404'])('does not retry HTTP %s, but still reports it', async (status) => {
    const getBytes = mockGetBytes().mockRejectedValue(new Error(`Bad response code: ${status}`))
    const onError = vi.fn()
    const src = new RetryingSource(sourceOf(getBytes), { ...noWait, onError })

    await expect(src.getBytes(0, 1)).rejects.toThrow(status)
    expect(getBytes).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('reports an outage once and again after a success in between', async () => {
    const getBytes = mockGetBytes()
    const onError = vi.fn()
    const src = new RetryingSource(sourceOf(getBytes), { ...noWait, attempts: 1, onError })

    getBytes.mockRejectedValue(new TypeError('down'))
    await expect(src.getBytes(0, 1)).rejects.toThrow()
    await expect(src.getBytes(0, 1)).rejects.toThrow()
    expect(onError).toHaveBeenCalledTimes(1)

    getBytes.mockResolvedValue(ok())
    await src.getBytes(0, 1)
    getBytes.mockRejectedValue(new TypeError('down again'))
    await expect(src.getBytes(0, 1)).rejects.toThrow()
    expect(onError).toHaveBeenCalledTimes(2)
  })

  it('neither retries nor reports a request that was already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const getBytes = mockGetBytes().mockRejectedValue(new DOMException('aborted', 'AbortError'))
    const onError = vi.fn()
    const src = new RetryingSource(sourceOf(getBytes), { ...noWait, onError })

    await expect(src.getBytes(0, 1, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(getBytes).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('reports an abort, not the network error, when both happen at once', async () => {
    const controller = new AbortController()
    const getBytes = mockGetBytes().mockImplementation(async () => {
      controller.abort()
      throw new TypeError('Load failed')
    })
    const onError = vi.fn()
    const src = new RetryingSource(sourceOf(getBytes), { ...noWait, onError })

    await expect(src.getBytes(0, 1, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(getBytes).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('stops waiting to retry once the caller aborts', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const getBytes = mockGetBytes().mockRejectedValue(new TypeError('Load failed'))
    const onError = vi.fn()
    const src = new RetryingSource(sourceOf(getBytes), { baseDelayMs: 60_000, onError })

    const outcome = expect(src.getBytes(0, 1, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0) // the first try has failed; the retry is now waiting
    expect(getBytes).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)
    controller.abort()

    await outcome
    expect(getBytes).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(onError).not.toHaveBeenCalled()
  })

  it('leaves an ETag mismatch for pmtiles to handle', async () => {
    const mismatch = new EtagMismatch('etag changed')
    const getBytes = mockGetBytes().mockRejectedValue(mismatch)
    const onError = vi.fn()
    const src = new RetryingSource(sourceOf(getBytes), { ...noWait, onError })

    await expect(src.getBytes(0, 1)).rejects.toBe(mismatch)
    expect(getBytes).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  describe('with a stalled connection', () => {
    const stalled: Source['getBytes'] = (_offset, _length, signal) =>
      new Promise<RangeResponse>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })

    it('abandons a request that takes too long and retries it', async () => {
      vi.useFakeTimers()
      const resp = ok()
      const getBytes = mockGetBytes().mockImplementationOnce(stalled).mockResolvedValueOnce(resp)
      const src = new RetryingSource(sourceOf(getBytes), { timeoutMs: 1000, baseDelayMs: 10 })

      const pending = src.getBytes(0, 1)
      await vi.advanceTimersByTimeAsync(1000)
      await vi.advanceTimersByTimeAsync(10)

      await expect(pending).resolves.toBe(resp)
      expect(getBytes).toHaveBeenCalledTimes(2)
    })

    it('reports a timeout when every try stalls', async () => {
      vi.useFakeTimers()
      const getBytes = mockGetBytes().mockImplementation(stalled)
      const onError = vi.fn()
      const src = new RetryingSource(sourceOf(getBytes), { attempts: 2, timeoutMs: 1000, baseDelayMs: 10, onError })

      const outcome = expect(src.getBytes(0, 1)).rejects.toBeInstanceOf(RequestTimeoutError)
      await vi.advanceTimersByTimeAsync(1000 + 10 + 1000)

      await outcome
      expect(getBytes).toHaveBeenCalledTimes(2)
      expect(onError).toHaveBeenCalledTimes(1)
    })
  })
})

// A tiny uncompressed PMTiles v3 archive holding a single z0 tile: a vector tile
// with one polygon in a layer called "x". 127-byte header, a root directory
// pointing at one leaf directory, the leaf directory, then the tile data. Every
// size stays under 128 so each varint is a single byte.
const POLYGON = [
  0x18, 0x03, // type: polygon
  0x22, 0x09, 9, 0, 0, 18, 20, 0, 0, 20, 15, // geometry: move to (0,0), line to (10,0) and (10,10), close
]
const LAYER = [
  0x0a, 0x01, 0x78, // name: "x"
  0x12, POLYGON.length, ...POLYGON, // feature
  0x78, 0x02, // version 2
]
const TILE = Uint8Array.of(0x1a, LAYER.length, ...LAYER)
function buildArchive(): Uint8Array {
  const HEADER = 127
  const root = Uint8Array.of(1, 0, 0, 5, 1) // 1 entry: tile 0, run 0 = leaf pointer, 5 bytes, offset 0
  const leaf = Uint8Array.of(1, 0, 1, TILE.length, 1) // 1 entry: tile 0, run 1, the tile's bytes, offset 0
  const bytes = new Uint8Array(HEADER + root.length + leaf.length + TILE.length)
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('PMTiles'))
  view.setUint8(7, 3)
  view.setBigUint64(8, BigInt(HEADER), true) // root directory offset
  view.setBigUint64(16, BigInt(root.length), true)
  view.setBigUint64(40, BigInt(HEADER + root.length), true) // leaf directories offset
  view.setBigUint64(48, BigInt(leaf.length), true)
  view.setBigUint64(56, BigInt(HEADER + root.length + leaf.length), true) // tile data offset
  view.setBigUint64(64, BigInt(TILE.length), true)
  view.setUint8(96, 1) // clustered
  view.setUint8(97, 1) // internal compression: none
  view.setUint8(98, 1) // tile compression: none
  view.setUint8(99, 1) // tile type: mvt
  bytes.set(root, HEADER)
  bytes.set(leaf, HEADER + root.length)
  bytes.set(TILE, HEADER + root.length + leaf.length)
  return bytes
}

// Serves the archive over range requests. `failOn` lists the (1-based) requests
// that drop, the way a flaky mobile connection does: 1 = header, 2 = leaf directory.
function stubArchiveFetch(failOn: number[] = []) {
  const archive = buildArchive()
  let count = 0
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    count++
    if (failOn.includes(count)) throw new TypeError('Load failed')
    const range = new Headers(init?.headers).get('range') ?? ''
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(range) ?? []
    return new Response(archive.slice(Number(start), Number(end) + 1), { status: 206 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const ARCHIVE_URL = 'https://example.test/airport-noise.pmtiles'

describe('createResilientPMTiles', () => {
  it('reads a tile from the archive', async () => {
    stubArchiveFetch()
    const tile = await createResilientPMTiles(ARCHIVE_URL).getZxy(0, 0, 0)
    expect(new Uint8Array(tile!.data)).toEqual(TILE)
  })

  it('rides out one dropped request within a single read', async () => {
    const fetchMock = stubArchiveFetch([1])
    const tile = await createResilientPMTiles(ARCHIVE_URL, noWait).getZxy(0, 0, 0)

    expect(new Uint8Array(tile!.data)).toEqual(TILE)
    expect(fetchMock).toHaveBeenCalledTimes(4) // dropped header, header, leaf directory, tile
  })

  // The failure seen on phones: one failed header request used to poison the
  // archive, so the overlay stayed blank until the page was reloaded.
  it('is not left broken after the header request fails for good', async () => {
    stubArchiveFetch([1])
    const pmtiles = createResilientPMTiles(ARCHIVE_URL, { attempts: 1 })

    await expect(pmtiles.getZxy(0, 0, 0)).rejects.toThrow('Load failed')
    const tile = await pmtiles.getZxy(0, 0, 0)
    expect(new Uint8Array(tile!.data)).toEqual(TILE)
  })

  it('is not left broken after a directory request fails for good', async () => {
    stubArchiveFetch([2])
    const pmtiles = createResilientPMTiles(ARCHIVE_URL, { attempts: 1 })

    await expect(pmtiles.getZxy(0, 0, 0)).rejects.toThrow('Load failed')
    const tile = await pmtiles.getZxy(0, 0, 0)
    expect(new Uint8Array(tile!.data)).toEqual(TILE)
  })

  it('fails concurrent reads together, then recovers on the next one', async () => {
    const fetchMock = stubArchiveFetch([1])
    const pmtiles = createResilientPMTiles(ARCHIVE_URL, { attempts: 1 })

    const results = await Promise.allSettled([pmtiles.getZxy(0, 0, 0), pmtiles.getZxy(0, 0, 0)])
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected'])
    expect(fetchMock).toHaveBeenCalledTimes(1) // both waited on the same header request

    const tile = await pmtiles.getZxy(0, 0, 0)
    expect(new Uint8Array(tile!.data)).toEqual(TILE)
  })

  it('tells the caller when the archive stays unreachable', async () => {
    stubArchiveFetch([1, 2, 3])
    const onError = vi.fn()
    const pmtiles = createResilientPMTiles(ARCHIVE_URL, { ...noWait, onError })

    await expect(pmtiles.getZxy(0, 0, 0)).rejects.toThrow('Load failed')
    expect(onError).toHaveBeenCalledTimes(1)
  })
})

// Through the real protomaps-leaflet tile source, the way the map asks for every
// tile. This also covers handing it our PMTiles in place of its own.
describe('createNoiseLayer tile source', () => {
  // The layer builds a scratch canvas; jsdom has no canvas and warns about it.
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
  beforeAll(() => {
    getContext.mockReturnValue(null)
  })
  afterAll(() => {
    getContext.mockRestore()
  })

  function tileSource(onLoadError?: () => void) {
    const layer = createNoiseLayer(ARCHIVE_URL, { onLoadError }) as unknown as {
      views: Map<string, View>
    }
    const [view] = [...layer.views.values()]
    return view.tileCache.source
  }
  const z0 = { z: 0, x: 0, y: 0 }
  const polygons = (tile: Map<string, unknown[]>) => tile.get('x')

  it('loads a tile from the archive', async () => {
    stubArchiveFetch()
    expect(polygons(await tileSource().get(z0, 256))).toHaveLength(1)
  })

  it('rides out a dropped request', async () => {
    vi.useFakeTimers()
    const fetchMock = stubArchiveFetch([1])

    const tile = tileSource().get(z0, 256)
    await vi.advanceTimersByTimeAsync(500) // the first retry's backoff

    expect(polygons(await tile)).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(4) // dropped header, header, leaf directory, tile
  })

  it('reports an unreachable archive once, then loads tiles again when it returns', async () => {
    vi.useFakeTimers()
    stubArchiveFetch([1, 2, 3])
    const onLoadError = vi.fn()
    const source = tileSource(onLoadError)

    const failed = expect(source.get(z0, 256)).rejects.toThrow('Load failed')
    await vi.advanceTimersByTimeAsync(500 + 1000) // both retry backoffs
    await failed
    expect(onLoadError).toHaveBeenCalledTimes(1)

    expect(polygons(await source.get(z0, 256))).toHaveLength(1)
  })
})
