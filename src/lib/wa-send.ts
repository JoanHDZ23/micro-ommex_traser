/**
 * Envío por WhatsApp desde la app (todas las pantallas lo usan):
 *  1. Verifica que el WhatsApp del usuario esté vinculado y conectado; si no,
 *     intenta reconectar y, si hace falta, muestra "Vincula tu WhatsApp".
 *  2. Crea el envío como trabajo en el servidor y espera el resultado con
 *     consultas cortas. Si el teléfono pierde la señal, el envío NO se corta.
 */
import { apiRequest, NetworkError } from './api'
import { getCompanyId, getOperatorName } from './context'
import { ensureReady, looksDisconnected, runWaJob, WaSendError, type JobView, type WaStatus } from './wa-job'

export { WaSendError }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

const query = () => `companyId=${encodeURIComponent(getCompanyId() || 'demo')}&userId=${encodeURIComponent(getOperatorName() || '')}`

// ── Aviso para vincular (lo muestra <WhatsAppLinkGate/>) ──────────────────
type LinkRequest = { resolve: (ok: boolean) => void }
let linkRequest: LinkRequest | null = null
const listeners = new Set<() => void>()

export function subscribeLinkRequest(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export function isLinkRequested(): boolean { return linkRequest !== null }
export function resolveLinkRequest(ok: boolean): void {
  const r = linkRequest
  linkRequest = null
  listeners.forEach((l) => l())
  if (ok) lastReadyAt = Date.now()
  r?.resolve(ok)
}
function requestLink(): Promise<boolean> {
  // Sin el aviso montado no hay forma de vincular aquí.
  if (listeners.size === 0) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    linkRequest = { resolve }
    listeners.forEach((l) => l())
  })
}

// ── Verificación previa ───────────────────────────────────────────────────
const READY_TTL_MS = 60_000
let lastReadyAt = 0
let readyCheck: Promise<boolean> | null = null

/** Olvida la última verificación (p. ej. el servidor dijo "no conectado"). */
export function invalidateWhatsAppReady(): void { lastReadyAt = 0 }

/**
 * true si el WhatsApp del usuario está conectado (o quedó conectado tras
 * vincularlo). Varias llamadas a la vez comparten la misma verificación.
 */
export function ensureWhatsAppReady(): Promise<boolean> {
  if (Date.now() - lastReadyAt < READY_TTL_MS) return Promise.resolve(true)
  if (readyCheck) return readyCheck
  readyCheck = ensureReady({
    status: async () => (await apiRequest<{ status: WaStatus }>(`/whatsapp-web/status?${query()}`, { timeoutMs: 15_000 })).status,
    start: async () => { await apiRequest('/whatsapp-web/start', { method: 'POST', body: { companyId: getCompanyId(), userId: getOperatorName(), resumeOnly: true }, timeoutMs: 20_000, retryDelays: [] }) },
    sleep,
    requestLink,
  }).then((ok) => {
    if (ok) lastReadyAt = Date.now()
    return ok
  }).finally(() => { readyCheck = null })
  return readyCheck
}

/**
 * Envía por WhatsApp (`endpoint` = /whatsapp-web/send-…) y devuelve la
 * respuesta final del servidor.
 */
export async function waSend<T = unknown>(endpoint: string, body: Record<string, unknown>): Promise<T> {
  try {
    const ready = await ensureWhatsAppReady()
    if (!ready) throw new WaSendError('Envío cancelado: tu WhatsApp no está vinculado.')
    return await runWaJob<T>({
      // Crear el trabajo es rápido: se reintenta si la red parpadea (el
      // servidor no duplica un envío igual que ya esté en curso).
      post: () => apiRequest<JobView>(endpoint, { method: 'POST', body: { ...body, async: true }, timeoutMs: 30_000, retryDelays: [1500, 4000] }),
      poll: (id) => apiRequest<JobView>(`/whatsapp-web/jobs/${encodeURIComponent(id)}`, { timeoutMs: 15_000 }),
      sleep,
      now: () => Date.now(),
      isNetworkError: (e) => e instanceof NetworkError,
      isNotFound: (e) => (e as { status?: number } | null)?.status === 404,
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : ''
    if (err instanceof WaSendError && /Envío cancelado/.test(msg)) throw err
    if (looksDisconnected(msg)) {
      invalidateWhatsAppReady()
      throw new WaSendError('Tu WhatsApp se desconectó. Vuelve a enviar para vincularlo de nuevo.', (err as WaSendError).httpStatus, (err as WaSendError).result)
    }
    if (err instanceof NetworkError) {
      throw new WaSendError('Sin señal al iniciar el envío. Revisa tu conexión e intenta de nuevo.')
    }
    throw err
  }
}
