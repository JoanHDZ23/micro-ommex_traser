/**
 * backend-failover — Render principal + Render respaldo, con servidor preferido.
 *
 * Regla: se usa el servidor PREFERIDO (el root lo elige en el panel; por
 * defecto el principal). Solo cuando no responde (fallo de conexión, timeout o
 * una respuesta de la plataforma Render que no viene de nuestra app, p. ej. 503
 * "servicio suspendido" o "hibernate-wake-error") se marca como caído y las
 * peticiones van al otro. Mientras está caído, una sonda consulta su /health
 * cada minuto; en cuanto responde, se vuelve a él.
 *
 * La preferencia llega en `GET /health` → `routing.preferred` ('primary' |
 * 'fallback'), guardada en la base que comparten los dos servidores. Se lee al
 * cargar la app, en cada sonda y cada 15 s (Klock además en cada sondeo de sesión, ≈10 s).
 *
 * El estado se guarda en localStorage para que todas las pestañas lo compartan.
 *
 * Código al día: un servidor solo se usa si su /health trae `apiLevel` >=
 * MIN_API_LEVEL; uno con código viejo cuenta como caído.
 *
 * Solo el panel root (/root-panel o /panel-root) cambia solo al otro servidor si el elegido
 * no responde. El entorno de las compañías (Klock, Tracer, Horarios) trabaja
 * ÚNICAMENTE con el servidor elegido en el panel root (sin reserva automática).
 *
 * Seguridad ante duplicados: una petición que NO es GET solo se reenvía al otro
 * servidor cuando sabemos que el preferido no la procesó (error de conexión o
 * respuesta de la plataforma). Un timeout de una mutación NO se reenvía aquí.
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

export type PreferredServer = 'primary' | 'fallback'

const DOWN_KEY = 'ommex_backend_primary_down_until'
const PREF_KEY = 'ommex_backend_preferred'
/** Cuánto se considera caído el preferido sin confirmación (la sonda lo renueva o lo limpia). */
const DOWN_MS = 5 * 60_000
const PROBE_EVERY_MS = 60_000
const ROUTING_EVERY_MS = 15_000
const PROBE_TIMEOUT_MS = 8_000
/**
 * Nivel mínimo de API (campo `apiLevel` de /health) que necesita este frontend.
 * Debe ir a la par de API_LEVEL en backend/src/app.ts.
 */
export const MIN_API_LEVEL = 2
/** Espera máxima a la primera comprobación antes de mandar la petición al otro servidor. */
const FIRST_CHECK_WAIT_MS = 3_000

/** true si /health dice que el servidor tiene el nivel de API necesario. */
export function isCompatibleHealth(body: unknown, min = MIN_API_LEVEL): boolean {
  const level = Number((body as { apiLevel?: unknown } | null)?.apiLevel)
  return Number.isFinite(level) && level >= min
}

/** Preferencia publicada en /health (`routing.preferred`); null si no viene o no es válida. */
export function routingFromHealth(body: unknown): PreferredServer | null {
  const v = (body as { routing?: { preferred?: unknown } } | null)?.routing?.preferred
  return v === 'primary' || v === 'fallback' ? v : null
}

// ── Estado compartido (localStorage, con respaldo en memoria) ──

const mem: Record<string, string> = {}
function readKey(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return mem[key] ?? null }
}
function writeKey(key: string, value: string | null): void {
  if (value === null) delete mem[key]
  else mem[key] = value
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch { /* storage bloqueado (iframe/privado): queda en memoria */ }
}

export function preferredServer(): PreferredServer {
  return readKey(PREF_KEY) === 'fallback' ? 'fallback' : 'primary'
}
function preferredOrigin(): string {
  return preferredServer() === 'fallback' ? FALLBACK_ORIGIN : PRIMARY_ORIGIN
}
function otherOrigin(): string {
  return preferredServer() === 'fallback' ? PRIMARY_ORIGIN : FALLBACK_ORIGIN
}

function readDownUntil(): number {
  const v = Number(readKey(DOWN_KEY) || 0)
  return Number.isFinite(v) ? v : 0
}
function writeDownUntil(v: number): void {
  writeKey(DOWN_KEY, v > 0 ? String(v) : null)
}

function enabled(): boolean {
  return !!PRIMARY_ORIGIN && !!FALLBACK_ORIGIN && PRIMARY_ORIGIN !== FALLBACK_ORIGIN
}

/** true si el servidor preferido está marcado como caído (se usa el otro). */
export function isPreferredDown(): boolean {
  return enabled() && Date.now() < readDownUntil()
}
/** Compatibilidad con el nombre anterior. */
export const isPrimaryDown = isPreferredDown

/**
 * true solo en el panel root: ahí se usa el servidor que esté en línea. En el
 * entorno de las compañías se usa siempre el elegido por el root.
 */
export function failoverAllowed(pathname: string | undefined = typeof location !== 'undefined' ? location.pathname : undefined): boolean {
  return !!pathname && /^\/(root-panel|panel-root)(\/|$)/.test(pathname)
}

/** Origen que se usa ahora mismo (para mostrarlo o para URLs absolutas). */
export function activeOrigin(): string {
  if (!enabled()) return PRIMARY_ORIGIN
  if (!failoverAllowed()) return preferredOrigin()
  return isPreferredDown() ? otherOrigin() : preferredOrigin()
}

/** Servidor que se usa ahora mismo. */
export function activeServer(): PreferredServer {
  return activeOrigin() === FALLBACK_ORIGIN ? 'fallback' : 'primary'
}

function notify(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('ommex:backend-changed', {
    detail: { active: activeServer(), preferred: preferredServer(), usingFallback: activeServer() === 'fallback' },
  }))
}

/**
 * Aplica una preferencia (la que publica el backend o la que acaba de guardar
 * el root). Si cambia, se olvida la caída del preferido anterior y se
 * comprueba el nuevo.
 */
export function setPreferredServer(next: PreferredServer): void {
  if (!enabled() || next === preferredServer()) return
  writeKey(PREF_KEY, next === 'fallback' ? 'fallback' : null)
  writeDownUntil(0)
  console.info(`[backend] servidor preferido: ${next === 'fallback' ? FALLBACK_ORIGIN : PRIMARY_ORIGIN}`)
  notify()
  if (typeof window !== 'undefined') void checkPreferredNow()
}

/** Lee la preferencia del cuerpo de /health y la aplica si cambió. Devuelve true si cambió. */
function applyRouting(body: unknown): boolean {
  const next = routingFromHealth(body)
  if (!next || next === preferredServer()) return false
  setPreferredServer(next)
  return true
}

let probeTimer: ReturnType<typeof setTimeout> | null = null

export function markPrimaryDown(): void {
  if (!enabled()) return
  const wasDown = isPreferredDown()
  writeDownUntil(Date.now() + DOWN_MS)
  scheduleProbe()
  if (!wasDown) {
    console.warn(`[backend] ${preferredOrigin()} sin respuesta; usando ${otherOrigin()}`)
    notify()
  }
}

function markPreferredUp(): void {
  const wasDown = readDownUntil() > 0
  writeDownUntil(0)
  if (probeTimer) { clearTimeout(probeTimer); probeTimer = null }
  if (wasDown) {
    console.info(`[backend] ${preferredOrigin()} disponible de nuevo`)
    notify()
  }
}

/** Respuesta de /health de un servidor: null si no responde o no es nuestra app. */
async function fetchHealth(origin: string): Promise<unknown | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS) : null
  try {
    const res = await fetch(`${origin}/health`, { cache: 'no-store', signal: controller?.signal })
    if (!res.ok || !isAppResponse(res)) return null
    return await res.json().catch(() => null)
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Comprueba el preferido: true = responde y su código está al día. De paso lee
 * la preferencia que publica; si el preferido no responde, la pregunta al otro
 * servidor (así un cambio del root llega aunque el preferido esté caído).
 */
async function preferredHealthy(): Promise<boolean> {
  const origin = preferredOrigin()
  const body = await fetchHealth(origin)
  if (body !== null) {
    if (applyRouting(body)) return true // cambió el preferido: setPreferredServer ya lo comprueba
    const compatible = isCompatibleHealth(body)
    if (!compatible) console.warn(`[backend] ${origin} responde pero su código está desactualizado; se usa el otro servidor`)
    return compatible
  }
  const other = await fetchHealth(otherOrigin())
  if (other !== null && applyRouting(other)) return true
  return false
}

async function probePreferred(): Promise<void> {
  probeTimer = null
  if (!isPreferredDown()) { if (readDownUntil() > 0) markPreferredUp(); return }
  if (await preferredHealthy()) { markPreferredUp(); return }
  writeDownUntil(Date.now() + DOWN_MS)
  scheduleProbe()
}

/**
 * Comprobación al cargar la app (o al cambiar de preferido): si el preferido
 * no responde a /health (o su código está desactualizado), se pasa al otro
 * desde el inicio.
 */
export async function checkPreferredNow(): Promise<void> {
  if (!enabled() || offline() || typeof window === 'undefined') return
  if (await preferredHealthy()) { if (readDownUntil() > 0) markPreferredUp(); return }
  if (!offline()) markPrimaryDown()
}
/** Compatibilidad con el nombre anterior. */
export const checkPrimaryNow = checkPreferredNow

/** Relee cada cierto tiempo la preferencia en el servidor en uso. */
async function refreshRouting(): Promise<void> {
  if (!enabled() || offline()) return
  // Si el servidor en uso no responde, se pregunta al otro: así un cambio del
  // root llega aunque el elegido esté caído.
  const body = (await fetchHealth(activeOrigin())) ?? (await fetchHealth(activeOrigin() === PRIMARY_ORIGIN ? FALLBACK_ORIGIN : PRIMARY_ORIGIN))
  if (body !== null) applyRouting(body)
}

/** Primera comprobación en curso: las peticiones esperan su resultado (con límite). */
let firstCheck: Promise<void> | null = null

if (typeof window !== 'undefined' && enabled()) {
  // Al arrancar: si quedó marcado caído de otra pestaña/sesión, retoma la sonda
  // y relee la preferencia; si no, verifica el preferido una vez.
  if (isPreferredDown()) { scheduleProbe(); void refreshRouting() }
  else firstCheck = checkPreferredNow().finally(() => { firstCheck = null })
  setInterval(() => { void refreshRouting() }, ROUTING_EVERY_MS)
  // Otra pestaña cambió la preferencia o la caída: avisar a esta.
  window.addEventListener('storage', (e) => { if (e.key === PREF_KEY || e.key === DOWN_KEY) notify() })
}

/**
 * Espera la primera comprobación. Si tarda más de FIRST_CHECK_WAIT_MS, la
 * petición va al otro servidor: nunca se manda al preferido sin saber si su
 * código es compatible.
 */
async function awaitFirstCheck(maxWaitMs = FIRST_CHECK_WAIT_MS): Promise<'preferred' | 'other'> {
  const pending = firstCheck
  if (!pending) return isPreferredDown() ? 'other' : 'preferred'
  let timedOut = false
  await Promise.race([
    pending,
    new Promise<void>((r) => setTimeout(() => { timedOut = true; r() }, maxWaitMs)),
  ])
  if (timedOut && firstCheck) return 'other'
  return isPreferredDown() ? 'other' : 'preferred'
}

function scheduleProbe(): void {
  if (probeTimer || typeof window === 'undefined') return
  probeTimer = setTimeout(() => { void probePreferred() }, PROBE_EVERY_MS)
}

/** Nuestra app responde JSON (o binarios con su tipo); la plataforma Render responde HTML o vacío. */
function isAppResponse(res: Response): boolean {
  const ct = res.headers.get('content-type') || ''
  return !!ct && !ct.includes('text/html')
}

/**
 * 502/503/504 que no viene de nuestra app = la plataforma (servicio suspendido,
 * dormido sin poder despertar, desplegando). Nuestros 503 siempre son JSON.
 */
export function isPlatformFailure(res: Pick<Response, 'status' | 'headers'>): boolean {
  if (res.status !== 502 && res.status !== 503 && res.status !== 504) return false
  const ct = res.headers.get('content-type') || ''
  return !ct.includes('application/json')
}

function isAbort(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'AbortError'
}

function offline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

export interface FailoverOptions {
  /** Nunca reenviar al otro servidor (p. ej. envíos de WhatsApp, no idempotentes). */
  noReplay?: boolean
}

/** Separa una URL de backend en su ruta (sin origen); null si no es de nuestros servidores. */
export function backendPath(url: string): string | null {
  if (PRIMARY_ORIGIN && url.startsWith(PRIMARY_ORIGIN)) return url.slice(PRIMARY_ORIGIN.length)
  if (FALLBACK_ORIGIN && url.startsWith(FALLBACK_ORIGIN)) return url.slice(FALLBACK_ORIGIN.length)
  return null
}

/**
 * `fetch` con failover. Actúa sobre URLs de cualquiera de los dos servidores
 * (las apps las arman con el principal): la petición va al preferido y, si no
 * responde, al otro. Cualquier otra URL pasa directo a `fetch`.
 */
export async function failoverFetch(url: string, init: RequestInit = {}, opts: FailoverOptions = {}): Promise<Response> {
  const path = enabled() ? backendPath(url) : null
  if (path === null) return fetch(url, init)

  // Entorno de las compañías: siempre el servidor elegido por el root, sin
  // pasar al otro. Se espera la primera comprobación para conocer la elección.
  if (!failoverAllowed()) {
    // Espera más (las dos sondas tardan como máximo 16 s): mandar la petición
    // antes de saber la elección podría usar el servidor equivocado.
    await awaitFirstCheck(2 * PROBE_TIMEOUT_MS + 1_000)
    return fetch(preferredOrigin() + path, init)
  }

  if ((await awaitFirstCheck()) === 'other') {
    scheduleProbe()
    return fetch(otherOrigin() + path, init)
  }

  const target = preferredOrigin() + path
  const altUrl = otherOrigin() + path
  const canReplay = !opts.noReplay

  let res: Response
  try {
    res = await fetch(target, init)
  } catch (err) {
    // Sin internet: el problema no es el servidor.
    if (offline()) throw err
    if (isAbort(err)) {
      // Timeout (o cancelación): se marca caído para que el SIGUIENTE intento
      // use el otro servidor; no se reenvía aquí porque la señal ya está abortada.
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
