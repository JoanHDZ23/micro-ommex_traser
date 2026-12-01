/**
 * backend-failover — Render principal + Render alternativo.
 *
 * Regla: SIEMPRE se usa el backend principal. Solo cuando el principal no
 * responde (fallo de conexión, timeout, o una respuesta de la plataforma Render
 * que no viene de nuestra app, p. ej. 503 "servicio suspendido") se marca como
 * caído y las peticiones van al alternativo. Mientras está caído, una sonda en
 * segundo plano consulta `<principal>/health` cada minuto; en cuanto responde,
 * se vuelve al principal. Así ninguna petición espera al principal caído.
 *
 * El estado se guarda en localStorage para que todas las pestañas lo compartan
 * y no "redescubran" la caída una por una.
 *
 * Código al día: el principal solo se usa si su /health trae `apiLevel` >=
 * MIN_API_LEVEL. Un principal que responde pero corre código viejo cuenta como
 * caído (la sonda lo vuelve a usar en cuanto se actualice).
 *
 * Seguridad ante duplicados: una petición que NO es GET solo se reenvía al
 * alternativo cuando sabemos que el principal no la procesó (error de conexión
 * o respuesta HTML de la plataforma). Un timeout de una mutación NO se reenvía
 * aquí (pudo haberse procesado); quien llama decide (cola de sync, etc.).
 */

const DEFAULT_PRIMARY = 'https://ommex-backend.onrender.com'
const DEFAULT_FALLBACK = 'https://ommex-backend-2ea0.onrender.com'

function originOf(value: string | undefined, def: string): string {
  const raw = (value ?? '').trim() || def
  try { return new URL(raw).origin } catch { return '' }
}

// Vite sustituye import.meta.env en el build; el `?? {}` permite cargar el
// módulo fuera de Vite (scripts/tests con node).
const ENV: Record<string, string | undefined> = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}

export const PRIMARY_ORIGIN = originOf(ENV.VITE_BACKEND_PRIMARY_ORIGIN, DEFAULT_PRIMARY)
export const FALLBACK_ORIGIN = originOf(ENV.VITE_BACKEND_FALLBACK_ORIGIN, DEFAULT_FALLBACK)

const DOWN_KEY = 'ommex_backend_primary_down_until'
/** Cuánto se considera caído el principal sin confirmación (la sonda lo renueva o lo limpia). */
const DOWN_MS = 5 * 60_000
const PROBE_EVERY_MS = 60_000
const PROBE_TIMEOUT_MS = 8_000
/**
 * Nivel mínimo de API (campo `apiLevel` de /health) que necesita este frontend.
 * Un servidor que responde pero con código VIEJO (sin `apiLevel` o menor) se
 * trata como caído: atiende rutas que ya no coinciden ("Ruta no encontrada",
 * marcas que se pierden). Debe ir a la par de API_LEVEL en backend/src/app.ts.
 */
export const MIN_API_LEVEL = 2
/** Espera máxima a la primera comprobación antes de mandar la petición al alternativo. */
const FIRST_CHECK_WAIT_MS = 3_000

/** true si /health dice que el servidor tiene el nivel de API necesario. */
export function isCompatibleHealth(body: unknown, min = MIN_API_LEVEL): boolean {
  const level = Number((body as { apiLevel?: unknown } | null)?.apiLevel)
  return Number.isFinite(level) && level >= min
}

/** Consulta /health del principal: true = responde y su código está al día. */
async function primaryHealthy(): Promise<boolean> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS) : null
  try {
    const res = await fetch(`${PRIMARY_ORIGIN}/health`, { cache: 'no-store', signal: controller?.signal })
    if (!res.ok || !isAppResponse(res)) return false
    const compatible = isCompatibleHealth(await res.json().catch(() => null))
    if (!compatible) console.warn('[backend] el principal responde pero su código está desactualizado; se usa el alternativo')
    return compatible
  } catch {
    return false
  } finally {
    if (timer) clearTimeout(timer)
  }
}

let probeTimer: ReturnType<typeof setTimeout> | null = null
let memDownUntil = 0

function readDownUntil(): number {
  try {
    const v = Number(localStorage.getItem(DOWN_KEY) || 0)
    return Number.isFinite(v) ? v : 0
  } catch { return memDownUntil }
}
function writeDownUntil(v: number): void {
  memDownUntil = v
  try {
    if (v > 0) localStorage.setItem(DOWN_KEY, String(v))
    else localStorage.removeItem(DOWN_KEY)
  } catch { /* storage bloqueado (iframe/privado): queda en memoria */ }
}

function enabled(): boolean {
  return !!PRIMARY_ORIGIN && !!FALLBACK_ORIGIN && PRIMARY_ORIGIN !== FALLBACK_ORIGIN
}

export function isPrimaryDown(): boolean {
  return enabled() && Date.now() < readDownUntil()
}

/** Origen que se usa ahora mismo (para mostrarlo o para URLs absolutas). */
export function activeOrigin(): string {
  return isPrimaryDown() ? FALLBACK_ORIGIN : PRIMARY_ORIGIN
}

function notify(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('ommex:backend-changed', { detail: { usingFallback: isPrimaryDown() } }))
}

export function markPrimaryDown(): void {
  if (!enabled()) return
  const wasDown = isPrimaryDown()
  writeDownUntil(Date.now() + DOWN_MS)
  scheduleProbe()
  if (!wasDown) {
    console.warn(`[backend] principal sin respuesta; usando el alternativo ${FALLBACK_ORIGIN}`)
    notify()
  }
}

function markPrimaryUp(): void {
  const wasDown = readDownUntil() > 0
  writeDownUntil(0)
  if (probeTimer) { clearTimeout(probeTimer); probeTimer = null }
  if (wasDown) {
    console.info('[backend] principal disponible de nuevo')
    notify()
  }
}

async function probePrimary(): Promise<void> {
  probeTimer = null
  if (!isPrimaryDown()) { if (readDownUntil() > 0) markPrimaryUp(); return }
  if (await primaryHealthy()) { markPrimaryUp(); return }
  writeDownUntil(Date.now() + DOWN_MS)
  scheduleProbe()
}

/**
 * Comprobación al cargar la app: si el principal no responde a /health (o su
 * código está desactualizado), se pasa al alternativo desde el inicio. Evita
 * que lecturas servidas desde la caché oculten que el principal no sirve.
 */
export async function checkPrimaryNow(): Promise<void> {
  if (!enabled() || offline() || typeof window === 'undefined') return
  if (await primaryHealthy()) { if (readDownUntil() > 0) markPrimaryUp(); return }
  if (!offline()) markPrimaryDown()
}

/** Primera comprobación en curso: las peticiones esperan su resultado (con límite). */
let firstCheck: Promise<void> | null = null

if (typeof window !== 'undefined') {
  // Al arrancar: si quedó marcado caído de otra pestaña/sesión, retoma la sonda;
  // si no, verifica el principal una vez.
  if (isPrimaryDown()) scheduleProbe()
  else if (enabled()) firstCheck = checkPrimaryNow().finally(() => { firstCheck = null })
}

/**
 * Espera la primera comprobación. Si tarda más de FIRST_CHECK_WAIT_MS, la
 * petición va al alternativo (que tiene el código al día): nunca se manda al
 * principal sin saber si su código es compatible.
 */
async function awaitFirstCheck(): Promise<'primary' | 'fallback'> {
  const pending = firstCheck
  if (!pending) return isPrimaryDown() ? 'fallback' : 'primary'
  let timedOut = false
  await Promise.race([
    pending,
    new Promise<void>((r) => setTimeout(() => { timedOut = true; r() }, FIRST_CHECK_WAIT_MS)),
  ])
  if (timedOut && firstCheck) return 'fallback'
  return isPrimaryDown() ? 'fallback' : 'primary'
}

function scheduleProbe(): void {
  if (probeTimer || typeof window === 'undefined') return
  probeTimer = setTimeout(() => { void probePrimary() }, PROBE_EVERY_MS)
}

/** Nuestra app siempre responde JSON (o binarios); la plataforma Render responde HTML. */
function isAppResponse(res: Response): boolean {
  const ct = res.headers.get('content-type') || ''
  return !ct.includes('text/html')
}

/** 502/503/504 en HTML = la plataforma (servicio suspendido, caído, desplegando). */
function isPlatformFailure(res: Response): boolean {
  return (res.status === 502 || res.status === 503 || res.status === 504) && !isAppResponse(res)
}

function isAbort(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'AbortError'
}

function offline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

export interface FailoverOptions {
  /** Nunca reenviar al alternativo (p. ej. envíos de WhatsApp, no idempotentes). */
  noReplay?: boolean
}

/**
 * `fetch` con failover. Solo actúa sobre URLs del backend principal; cualquier
 * otra URL (o si no hay alternativo configurado) pasa directo a `fetch`.
 */
export async function failoverFetch(url: string, init: RequestInit = {}, opts: FailoverOptions = {}): Promise<Response> {
  if (!enabled() || !url.startsWith(PRIMARY_ORIGIN)) return fetch(url, init)
  const altUrl = FALLBACK_ORIGIN + url.slice(PRIMARY_ORIGIN.length)

  if ((await awaitFirstCheck()) === 'fallback') {
    scheduleProbe()
    return fetch(altUrl, init)
  }

  const canReplay = !opts.noReplay

  let res: Response
  try {
    res = await fetch(url, init)
  } catch (err) {
    // Sin internet: el problema no es el principal.
    if (offline()) throw err
    if (isAbort(err)) {
      // Timeout (o cancelación): el principal no respondió a tiempo. Se marca
      // caído para que el SIGUIENTE intento (reintento de quien llama) use el
      // alternativo; no se reenvía aquí porque la señal ya está abortada.
      markPrimaryDown()
      throw err
    }
    // Error de conexión (DNS, rechazo, CORS de una página de error de Render):
    // la petición no llegó a nuestra app → seguro reenviarla.
    markPrimaryDown()
    if (!canReplay) throw err
    return fetch(altUrl, init)
  }

  if (isPlatformFailure(res)) {
    markPrimaryDown()
    if (canReplay) return fetch(altUrl, init)
  }
  return res
}
