// A PMTiles reader that survives a flaky connection.
//
// pmtiles never retries a failed request, and its SharedPromiseCache keeps the
// in-flight header/directory promise even when it rejects. One dropped request
// therefore poisons the whole PMTiles instance: every later read replays the
// same error until the page reloads. protomaps-leaflet swallows that error and
// paints the tile empty, so on a phone the overlay silently stays blank.
//
// RetryingSource retries transient failures; ResilientCache forgets a failed
// header/directory read so the next request starts clean.

import {
  EtagMismatch,
  FetchSource,
  PMTiles,
  SharedPromiseCache,
  type Entry,
  type Header,
  type RangeResponse,
  type Source,
} from 'pmtiles'

export interface RetryingSourceOptions {
  /** Tries per request, including the first. */
  attempts?: number
  /** Wait before the first retry; each later retry waits twice as long. */
  baseDelayMs?: number
  /** A try that takes longer than this is abandoned and counts as a failure. */
  timeoutMs?: number
  /** Called once when requests start failing for good; the next success re-arms it. */
  onError?: (err: unknown) => void
}

export class RequestTimeoutError extends Error {
  constructor() {
    super('Request timed out')
    this.name = 'RequestTimeoutError'
  }
}

function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError'
}

// What fetch() itself rejects with once its signal fires.
function abortError(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')
}

const BAD_STATUS = /^Bad response code: (\d{3})$/

// FetchSource reports a network-level failure (lost connection, DNS, TLS, a
// blocked cross-origin request) as fetch()'s TypeError, and an HTTP error as
// `Bad response code: <status>`. Only the ones a retry can fix are transient.
function isTransient(err: unknown): boolean {
  if (err instanceof TypeError || err instanceof RequestTimeoutError) return true
  const status = BAD_STATUS.exec(err instanceof Error ? err.message : '')
  if (!status) return false
  const code = Number(status[1])
  return code >= 500 || code === 408 || code === 429
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(abortError(signal))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
  })
}

export class RetryingSource implements Source {
  private inner: Source
  private attempts: number
  private baseDelayMs: number
  private timeoutMs: number
  private onError?: (err: unknown) => void
  private failing = false

  constructor(inner: Source, opts: RetryingSourceOptions = {}) {
    this.inner = inner
    this.attempts = opts.attempts ?? 3
    this.baseDelayMs = opts.baseDelayMs ?? 500
    this.timeoutMs = opts.timeoutMs ?? 10_000
    this.onError = opts.onError
  }

  getKey(): string {
    return this.inner.getKey()
  }

  async getBytes(
    offset: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<RangeResponse> {
    for (let attempt = 1; ; attempt++) {
      try {
        const resp = await this.tryOnce(offset, length, signal, etag)
        this.failing = false
        return resp
      } catch (err) {
        // An abort is the caller moving on, and EtagMismatch is pmtiles' own
        // cue to refresh and retry. Neither is a failure to retry or report.
        if (signal?.aborted) throw abortError(signal)
        if (isAbortError(err) || err instanceof EtagMismatch) throw err
        if (attempt >= this.attempts || !isTransient(err)) {
          if (!this.failing) {
            this.failing = true
            this.onError?.(err)
          }
          throw err
        }
        await delay(this.baseDelayMs * 2 ** (attempt - 1), signal)
      }
    }
  }

  private async tryOnce(
    offset: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<RangeResponse> {
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      abort()
    }, this.timeoutMs)
    try {
      return await this.inner.getBytes(offset, length, controller.signal, etag)
    } catch (err) {
      // Also stops a response body that is still downloading.
      abort()
      throw timedOut && !signal?.aborted ? new RequestTimeoutError() : err
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }
}

export class ResilientCache extends SharedPromiseCache {
  getHeader(source: Source): Promise<Header> {
    return this.forgetOnFailure(source.getKey(), super.getHeader(source))
  }

  getDirectory(
    source: Source,
    offset: number,
    length: number,
    header: Header,
  ): Promise<Entry[]> {
    // Same key format as SharedPromiseCache.getDirectory.
    const key = `${source.getKey()}|${header.etag || ''}|${offset}|${length}`
    return this.forgetOnFailure(key, super.getDirectory(source, offset, length, header))
  }

  // The super call has already stored its promise under `key`. Drop it if that
  // promise fails, unless a newer read has replaced it in the meantime.
  private forgetOnFailure<T>(key: string, result: Promise<T>): Promise<T> {
    const entry = this.cache.get(key)
    return result.catch((err) => {
      if (this.cache.get(key) === entry) this.cache.delete(key)
      throw err
    })
  }
}

export function createResilientPMTiles(url: string, opts: RetryingSourceOptions = {}): PMTiles {
  return new PMTiles(new RetryingSource(new FetchSource(url), opts), new ResilientCache())
}
