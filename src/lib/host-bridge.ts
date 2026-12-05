/**
 * Puente con el portal que embebe Tracer (Klock) vía postMessage.
 *
 * - El token de Klock (JWT de turnos) se pide al padre con `tracer:need-token`
 *   y llega como `{ type: 'tracer:token', token }`. Solo se aceptan mensajes del
 *   window padre y de un origen de la lista permitida.
 * - Los mensajes de control (p. ej. `trazabilidad:refresh`) también se filtran
 *   por origen con `isAllowedHostOrigin`.
 *
 * Orígenes permitidos: Klock en producción y sus despliegues de Vercel,
 * localhost (desarrollo) y los que se añadan en VITE_HOST_ORIGINS (coma).
 */

const DEFAULT_HOST_ORIGINS = ['https://asignacion-register.vercel.app']
const KLOCK_PREVIEW = /^https:\/\/asignacion-register(-[a-z0-9-]+)?\.vercel\.app$/
const LOCALHOST = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/

function configuredOrigins(): string[] {
  let raw = ''
  try {
    raw = String((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_HOST_ORIGINS ?? '')
  } catch { /* fuera de Vite (tests) */ }
  return raw.split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean)
}

/** ¿El origen es un portal autorizado para hablar con Tracer? */
export function isAllowedHostOrigin(origin: string, extra: string[] = configuredOrigins()): boolean {
  if (!origin || origin === 'null') return false
  if (DEFAULT_HOST_ORIGINS.includes(origin) || extra.includes(origin)) return true
  return KLOCK_PREVIEW.test(origin) || LOCALHOST.test(origin)
}

let lastHostToken: string | null = null
let listening = false
const waiters = new Set<(token: string) => void>()

function isEmbedded(): boolean {
  try { return typeof window !== 'undefined' && window.parent !== window } catch { return true }
}

function ensureListener(): void {
  if (listening || typeof window === 'undefined') return
  listening = true
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window.parent) return
    if (!isAllowedHostOrigin(event.origin)) return
    const data = event.data as { type?: unknown; token?: unknown } | null
    if (!data || data.type !== 'tracer:token' || typeof data.token !== 'string' || !data.token) return
    lastHostToken = data.token
    for (const resolve of waiters) resolve(data.token)
    waiters.clear()
  })
}

/** Empieza a escuchar el token del portal lo antes posible (llamar al arrancar). */
export function listenForHostToken(): void {
  if (isEmbedded()) ensureListener()
}

/**
 * Pide al portal su JWT de turnos. Devuelve null si Tracer no está embebido o el
 * portal no responde a tiempo (entonces se usa el inicio de sesión antiguo).
 */
export function requestHostToken(timeoutMs = 3000): Promise<string | null> {
  if (!isEmbedded()) return Promise.resolve(null)
  ensureListener()
  return new Promise((resolve) => {
    let done = false
    const finish = (token: string | null) => {
      if (done) return
      done = true
      waiters.delete(onToken)
      clearTimeout(timer)
      resolve(token)
    }
    const onToken = (token: string) => finish(token)
    waiters.add(onToken)
    const timer = setTimeout(() => finish(lastHostToken), timeoutMs)
    try {
      // El pedido no lleva datos sensibles; la respuesta sí se valida por origen.
      window.parent.postMessage({ type: 'tracer:need-token' }, '*')
    } catch {
      finish(lastHostToken)
    }
  })
}
