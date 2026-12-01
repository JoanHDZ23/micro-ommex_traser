/**
 * Reintentos de subida de fotos con señal débil (lógica pura, sin red).
 *
 * Dos tipos de fallo:
 *  - PASAJERO: sin señal, señal débil, tiempo agotado o el servidor ocupado
 *    (408/425/429/5xx). NO cuenta para el tope de reintentos: la foto se sigue
 *    intentando sola (cada vez con más espera, máx. 1 min) hasta que suba.
 *  - RECHAZO del servidor (4xx): cuenta para el tope; al llegar, la foto queda
 *    "sin enviar" hasta que el usuario toque Reintentar (no se borra nunca).
 */

/** Tope de rechazos del servidor antes de pedir el reintento manual. */
export const MAX_REJECTIONS = 6

const TRANSIENT_STATUS = new Set([0, 408, 425, 429, 500, 502, 503, 504, 522, 524])

/** true si el error es de red/tiempo o un fallo pasajero del servidor. */
export function isTransientError(err: unknown, online = typeof navigator === 'undefined' ? true : navigator.onLine): boolean {
  if (!online) return true
  const e = err as { name?: string; status?: unknown } | null
  if (!e) return false
  if (e.name === 'NetworkError' || e.name === 'TimeoutError' || e.name === 'AbortError') return true
  if (err instanceof TypeError) return true // fetch sin conexión
  const status = Number(e.status)
  return Number.isFinite(status) && TRANSIENT_STATUS.has(status)
}

/** Espera tras fallos de RED: 5 s, 15 s, 30 s y luego cada 60 s. */
export function networkBackoffMs(netFailures: number): number {
  const steps = [0, 5_000, 15_000, 30_000, 60_000]
  return steps[Math.min(Math.max(0, netFailures), steps.length - 1)]
}

/** Espera tras RECHAZOS del servidor: 0 s, 5 s, 15 s, 1 min, 5 min… */
export function rejectionBackoffMs(rejections: number): number {
  const steps = [0, 5_000, 15_000, 60_000, 300_000]
  return steps[Math.min(Math.max(0, rejections), steps.length - 1)]
}

export interface RetryState {
  /** Rechazos del servidor (cuentan para el tope). */
  uploadAttempts?: number
  /** Fallos pasajeros (sin señal, tiempo agotado): no cuentan para el tope. */
  netFailures?: number
  lastAttemptAt?: number
}

/** true si la foto puede intentarse ahora (respeta esperas y el tope de rechazos). */
export function isReadyToUpload(p: RetryState, now: number): boolean {
  const rejections = p.uploadAttempts ?? 0
  if (rejections >= MAX_REJECTIONS) return false
  const wait = Math.max(rejectionBackoffMs(rejections), networkBackoffMs(p.netFailures ?? 0))
  return now - (p.lastAttemptAt ?? 0) >= wait
}

/** Nuevo estado tras un fallo. */
export function afterFailure(p: RetryState, transient: boolean, now: number): Required<RetryState> {
  return {
    uploadAttempts: (p.uploadAttempts ?? 0) + (transient ? 0 : 1),
    netFailures: transient ? (p.netFailures ?? 0) + 1 : (p.netFailures ?? 0),
    lastAttemptAt: now,
  }
}

// ── Calidad de la señal ─────────────────────────────────────────────────────
export interface ConnectionInfo { effectiveType?: string; saveData?: boolean; downlink?: number }

/** Señal débil según el navegador: 2G/3G, ahorro de datos o < 1 Mbps. */
export function isWeakConnection(c: ConnectionInfo | null | undefined): boolean {
  if (!c) return false
  if (c.saveData) return true
  if (c.effectiveType && ['slow-2g', '2g', '3g'].includes(c.effectiveType)) return true
  return typeof c.downlink === 'number' && c.downlink > 0 && c.downlink < 1
}

/** Ventana en la que un fallo de red reciente hace subir de 1 en 1. */
const WEAK_WINDOW_MS = 10 * 60_000
let lastNetworkFailureAt = 0

export function noteNetworkFailure(now = Date.now()): void { lastNetworkFailureAt = now }
export function noteUploadSuccess(): void { lastNetworkFailureAt = 0 }

function connectionNow(): ConnectionInfo | null {
  if (typeof navigator === 'undefined') return null
  return (navigator as unknown as { connection?: ConnectionInfo }).connection ?? null
}

/**
 * Fotos por petición: con señal buena `normal`; con señal débil (o un fallo de
 * red en los últimos 10 min) de 1 en 1, así cada petición es pequeña y termina.
 */
export function photosPerRequest(normal: number, now = Date.now(), conn: ConnectionInfo | null = connectionNow()): number {
  const recentFailure = lastNetworkFailureAt > 0 && now - lastNetworkFailureAt < WEAK_WINDOW_MS
  return recentFailure || isWeakConnection(conn) ? 1 : Math.max(1, normal)
}
