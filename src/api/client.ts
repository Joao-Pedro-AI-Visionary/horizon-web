import { getDeviceId } from '../lib/device'
import type {
  AdminAlerts,
  CollectReport,
  Digest,
  FeedPage,
  FeedParams,
  FeedTimeline,
  ItemDetail,
  Metrics,
  NewsletterResult,
  PublicStats,
  Settings,
  Source,
  SourceInput,
  TimelineParams,
  VoteResult,
} from './types'

/** ApiError carries the HTTP status and the API's {"error": "..."} message. */
export class ApiError extends Error {
  readonly status: number
  readonly body: unknown
  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

// Origin of the horizon-go API (e.g. https://api.example.com). Empty (default)
// keeps relative /api and /healthz URLs, served by the Vite dev/preview proxy
// (HORIZON_API_URL in vite.config.ts). See .env.example.
const BASE = String(import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '')

// Session token of the logged-in admin (POST /api/auth/login), sent with
// every write call and admin read. It comes from the login form, never from the build.
let adminToken = ''
let onUnauthorized: (() => void) | null = null

/** setAdminToken sets the bearer session token sent with writes and admin reads. */
export function setAdminToken(token: string) {
  adminToken = token.trim()
}

/** setUnauthorizedHandler is called when an authenticated call answers 401. */
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn
}

const isWrite = (method: string) => method !== 'GET' && method !== 'HEAD'

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  withAuth = false,
  withDevice = false,
): Promise<T> {
  let res: Response
  const token = adminToken
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if ((isWrite(method) || withAuth) && token) headers.Authorization = `Bearer ${token}`
  if (withDevice) headers['X-Device-Id'] = getDeviceId()
  try {
    res = await fetch(BASE + path, {
      method,
      signal,
      headers,
      ...(withDevice ? { credentials: 'include' as const } : {}),
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
    throw new ApiError(0, 'API indisponível — verifique se o backend (horizon-go, cmd/api) está rodando.')
  }
  if (res.status === 204) return undefined as T
  const text = await res.text()
  let data: unknown = undefined
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }
  if (!res.ok) {
    if (res.status === 401 && token && token === adminToken && (isWrite(method) || withAuth)) onUnauthorized?.()
    const apiMsg = data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : ''
    throw new ApiError(res.status, apiMsg || `HTTP ${res.status}`, data)
  }
  return data as T
}

function query(params: object): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export const api = {
  feed: (p: FeedParams, signal?: AbortSignal) => request<FeedPage>('GET', `/api/feed${query(p)}`, undefined, signal, false, true),
  feedTimeline: (p: TimelineParams, signal?: AbortSignal) =>
    request<FeedTimeline>('GET', `/api/feed/timeline${query(p)}`, undefined, signal),
  item: (id: number, signal?: AbortSignal) => request<ItemDetail>('GET', `/api/items/${id}`, undefined, signal, false, true),
  voteItem: (id: number, vote: -1 | 0 | 1, dwell_ms: number) =>
    request<VoteResult>('POST', `/api/items/${id}/vote`, { vote, dwell_ms }, undefined, false, true),
  subscribeNewsletter: (email: string) =>
    request<NewsletterResult>('POST', '/api/newsletter/subscribe', { email }),
  confirmNewsletter: (token: string) =>
    request<NewsletterResult>('POST', '/api/newsletter/confirm', { token }),
  unsubscribeNewsletter: (token: string) =>
    request<NewsletterResult>('POST', '/api/newsletter/unsubscribe', { token }),
  digests: () => request<{ digests: Digest[] | null }>('GET', '/api/digests'),
  digest: (date: string) => request<Digest>('GET', `/api/digests/${encodeURIComponent(date)}`),
  digestHtmlUrl: (date: string) => `${BASE}/api/digests/${encodeURIComponent(date)}?format=html`,
  digestMarkdownUrl: (date: string) => `${BASE}/api/digests/${encodeURIComponent(date)}?format=md`,
  generateDigest: (date?: string) => request<Digest>('POST', '/api/digests/generate', date ? { date } : undefined),
  stats: () => request<PublicStats>('GET', '/api/stats'),
  sources: () => request<{ sources: Source[] | null }>('GET', '/api/sources', undefined, undefined, true),
  createSource: (in_: SourceInput) => request<Source>('POST', '/api/sources', in_),
  updateSource: (id: number, in_: SourceInput) => request<Source>('PATCH', `/api/sources/${id}`, in_),
  deleteSource: (id: number) => request<void>('DELETE', `/api/sources/${id}`),
  fetchSource: (id: number) => request<CollectReport>('POST', `/api/sources/${id}/fetch`),
  runPipeline: () => request<CollectReport>('POST', '/api/pipeline/run'),
  settings: () => request<Settings>('GET', '/api/settings', undefined, undefined, true),
  saveSettings: (s: Settings) => request<Settings>('PUT', '/api/settings', s),
  metrics: (days: number) => request<Metrics>('GET', `/api/metrics${query({ days })}`, undefined, undefined, true),
  health: () => request<Record<string, string>>('GET', '/healthz'),
  /** authStatus (public): how writes work on this API. */
  authStatus: () => request<{ mode: 'open' | 'login' | 'token' | 'disabled' }>('GET', '/api/auth'),
  login: (username: string, password: string) =>
    request<{ token: string; username: string; expires_at: string }>('POST', '/api/auth/login', { username, password }),
  me: () => request<{ username: string; expires_at?: string }>('GET', '/api/auth/me', undefined, undefined, true),
  logout: () => request<void>('POST', '/api/auth/logout'),
  /** forgot always answers the same generic message. */
  forgot: () => request<{ ok: boolean; message: string }>('POST', '/api/auth/forgot', {}),
  resetPassword: (token: string, newPassword: string) =>
    request<{ ok: boolean }>('POST', '/api/auth/reset', { token, new_password: newPassword }),
  /** adminAlerts (admin only): open failures of the last 48 h. */
  adminAlerts: (signal?: AbortSignal) => request<AdminAlerts>('GET', '/api/admin/alerts', undefined, signal, true),
}

/** errorMessage turns any thrown value into a user-facing message. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409) return 'Já existe uma coleta em andamento. Aguarde terminar.'
    if (err.status === 401) return 'Sua sessão expirou. Entre de novo para editar.'
    if (err.status === 503 && /writes disabled/.test(err.message)) return 'Edição indisponível no momento.'
    if (err.status === 429) return /voto/i.test(err.message) ? err.message : 'Uma coleta acabou de rodar. Tente de novo em alguns minutos.'
    if (err.status === 404) return 'Não encontrado.'
    return err.message
  }
  if (err instanceof Error) return err.message
  return String(err)
}
