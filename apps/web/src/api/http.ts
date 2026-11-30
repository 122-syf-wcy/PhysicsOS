import { PRODUCT_PROTOCOL_VERSION } from '@physicsos/product-contracts'

export class ProductHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = 'ProductHttpError' }
}

export type Fetcher = typeof fetch

/** Cookie credentials stay browser-owned. API errors never become successful empty values. */
export async function request<T>(path: string, init: RequestInit = {}, fetcher: Fetcher = fetch): Promise<T> {
  const response = await fetcher(path, {
    ...init, credentials: 'same-origin', cache: 'no-store',
    headers: { 'x-physicsos-protocol-version': String(PRODUCT_PROTOCOL_VERSION), ...(init.body instanceof FormData ? {} : { 'content-type': 'application/json' }), ...init.headers },
  })
  if (response.status === 204 && response.ok) return undefined as T
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const envelope = isRecord(body) && isRecord(body.error) ? body.error : isRecord(body) ? body : {}
    throw new ProductHttpError(response.status, typeof envelope.code === 'string' ? envelope.code : `HTTP_${response.status}`,
      typeof envelope.message === 'string' ? envelope.message : `请求失败（${response.status}）`)
  }
  if (body === undefined) throw new ProductHttpError(502, 'INVALID_RESPONSE', '服务器没有返回有效数据。')
  return body as T
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
