// Pure JSON/binary response parsing helpers for Feishu/Lark Open API transport.
import {
  readFetchResponseBytesWithinLimit,
  readFetchResponseTextWithinLimit
} from '../../shared/network/fetch-response-body'

const ERROR_BODY_LIMIT = 64 * 1024

export type LarkRawRecord = Record<string, unknown>

export type LarkApiErrorRecord = {
  at: number
  path: string
  httpStatus: number
  code: number | null
}

export class LarkApiError extends Error {
  readonly httpStatus: number
  readonly code: number | null
  readonly apiMessage: string
  readonly path: string
  readonly retryAfterSec: number | null

  constructor(options: {
    httpStatus: number
    code: number | null
    apiMessage: string
    path: string
    retryAfterSec?: number | null
  }) {
    super(
      `Lark API error on ${options.path} (HTTP ${options.httpStatus}, code ${options.code ?? 'none'}): ${options.apiMessage}`
    )
    this.name = 'LarkApiError'
    this.httpStatus = options.httpStatus
    this.code = options.code
    this.apiMessage = options.apiMessage
    this.path = options.path
    this.retryAfterSec = options.retryAfterSec ?? null
  }
}

export function asLarkRecord(value: unknown): LarkRawRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed to non-null plain object above.
      (value as LarkRawRecord)
    : null
}

export const asLarkString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

export const asLarkNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

export function parseResetSeconds(headers: Headers): number | null {
  const raw = headers.get('x-ogw-ratelimit-reset') ?? headers.get('retry-after')
  const parsed = raw ? Number(raw) : Number.NaN
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

export function tryParseRecord(text: string): LarkRawRecord | null {
  try {
    return asLarkRecord(JSON.parse(text))
  } catch {
    return null
  }
}

export async function readLarkBinaryResponse(
  response: Response,
  maxBytes: number
): Promise<
  { ok: true; bytes: Buffer; contentType?: string } | { ok: false; error: LarkRawRecord | null }
> {
  if (!response.ok) {
    const body = await readFetchResponseTextWithinLimit(response, ERROR_BODY_LIMIT).catch(() => '')
    return { ok: false, error: tryParseRecord(body) }
  }
  const contentType = response.headers.get('content-type') ?? undefined
  const data = await readFetchResponseBytesWithinLimit(response, maxBytes)
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  // Lark's resource endpoint can return HTTP 200 with a JSON error envelope instead of bytes.
  if (
    contentType?.includes('application/json') &&
    !response.headers.has('content-disposition') &&
    bytes.length <= ERROR_BODY_LIMIT
  ) {
    const parsed = tryParseRecord(bytes.toString('utf-8'))
    if (asLarkNumber(parsed?.code) && asLarkString(parsed?.msg)) {
      return { ok: false, error: parsed }
    }
  }
  return { ok: true, bytes, contentType }
}

/** Waits `ms` ms, rejecting promptly when `signal` aborts (and clearing the default timer). */
export function sleepWithAbort(
  ms: number,
  signal?: AbortSignal,
  customSleep?: (ms: number) => Promise<void>
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new Error('aborted'))
  }
  if (customSleep) {
    if (!signal) {
      return customSleep(ms)
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new Error('aborted'))
      signal.addEventListener('abort', onAbort, { once: true })
      customSleep(ms)
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', onAbort))
    })
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Races `work` against `remainingMs`, resolving `fallback` if out of time or rejected. */
export async function raceWithBudget<T>(
  work: Promise<T>,
  remainingMs: number,
  fallback: T
): Promise<T> {
  work.catch(() => undefined)
  if (remainingMs <= 0) {
    return fallback
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), remainingMs)
    timer.unref?.()
  })
  try {
    return await Promise.race([work, timeout])
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}
