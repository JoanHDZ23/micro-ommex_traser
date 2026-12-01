/**
 * Botón SCAN de CUALQUIER PDA Android (no solo Chainway).
 *
 * Cada fabricante manda el gatillo con un código de tecla distinto (o con uno
 * que no está en la lista conocida). Para que funcione en cualquier modelo:
 *  - APRENDER a mano: "Aprender botón SCAN" → se presiona el gatillo una vez y
 *    se guarda su código en el equipo.
 *  - APRENDER solo: si justo antes de una lectura llegó una tecla "especial"
 *    (no es letra, número, Enter, flechas…), esa tecla es el gatillo y se guarda.
 * Desde entonces ese botón abre el lector, muestra "Escaneando…" y activa el
 * campo para recibir el dato, igual que en el equipo de referencia.
 */
import { isTriggerKey, type KeyLike } from './pda-scanner'

const STORE_KEY = 'ommex_scan_trigger_keys'
const MAX_KEYS = 4
/** Una tecla especial hasta este tiempo antes de la lectura cuenta como gatillo. */
export const AUTO_LEARN_WINDOW_MS = 2500

/** Teclas que NUNCA son el gatillo (escritura, navegación, sistema). */
const NOT_TRIGGER = new Set([
  'Enter', 'NumpadEnter', 'Tab', 'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'NumLock', 'Backspace', 'Delete',
  'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'ContextMenu',
  'GoBack', 'BrowserBack', 'Power', 'WakeUp', 'Sleep', 'Process', 'Dead', ' ',
])

/** Firma estable de una tecla (null si no se puede identificar). */
export function triggerSignature(e: KeyLike): string | null {
  const kc = e.keyCode || e.which || 0
  if (kc && kc !== 229) return `k${kc}`
  if (e.code) return `c${e.code}`
  if (e.key && e.key !== 'Unidentified') return `n${e.key}`
  return null
}

/** ¿Puede esta tecla ser un gatillo? (no letras, números, Enter, flechas, volumen…) */
export function isLearnableKey(e: KeyLike): boolean {
  const key = e.key ?? ''
  if (key.length === 1) return false // letra, número o símbolo: es parte del código
  if (NOT_TRIGGER.has(key)) return false
  if (/^(Audio|Media|Browser|Launch|Arrow)/.test(key)) return false
  const kc = e.keyCode || e.which || 0
  if ([8, 9, 13, 16, 17, 18, 20, 27, 32, 33, 34, 35, 36, 37, 38, 39, 40, 45, 46, 91, 92, 93, 144, 174, 175, 173].includes(kc)) return false
  return triggerSignature(e) !== null
}

// ── Almacén (por equipo) ───────────────────────────────────────────────────
const listeners = new Set<() => void>()
let cache: string[] | null = null

export function getLearnedTriggers(): string[] {
  if (cache) return cache
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) || '[]')
    cache = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX_KEYS) : []
  } catch { cache = [] }
  return cache
}

function save(list: string[]): void {
  cache = list.slice(0, MAX_KEYS)
  try { localStorage.setItem(STORE_KEY, JSON.stringify(cache)) } catch { /* sin almacenamiento */ }
  listeners.forEach((l) => { try { l() } catch { /* noop */ } })
}

/** Guarda una tecla como gatillo. Devuelve su firma (o null si no sirve). */
export function learnTrigger(e: KeyLike): string | null {
  if (!isLearnableKey(e)) return null
  const sig = triggerSignature(e)
  if (!sig) return null
  const list = getLearnedTriggers()
  if (!list.includes(sig)) save([sig, ...list])
  return sig
}

export function forgetTriggers(): void { save([]) }
export function subscribeTriggers(cb: () => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

/** Nombre legible de una firma guardada (para mostrarla). */
export function describeTrigger(sig: string): string {
  if (sig.startsWith('k')) return `tecla ${sig.slice(1)}`
  if (sig.startsWith('c')) return sig.slice(1)
  return sig.slice(1)
}

/** ¿Es el gatillo SCAN? Lista conocida (Chainway y similares) o aprendida en este equipo. */
export function isScanTrigger(e: KeyLike, learned: string[] = getLearnedTriggers()): boolean {
  if (isTriggerKey(e)) return true
  const sig = triggerSignature(e)
  return sig !== null && learned.includes(sig)
}

// ── Aprendizaje automático (instancia de la app) ───────────────────────────
let appLearner: ReturnType<typeof createAutoLearner> | null = null
function learner() { return (appLearner ??= createAutoLearner()) }
/** Toda tecla pulsada pasa por aquí (Layout la escucha). */
export function noteKeyForTrigger(e: KeyLike): void { learner().keyDown(e, Date.now()) }
/** Llegó una lectura por cualquier vía (teclas, campo, captura invisible). */
export function noteScanArrived(): void { learner().scanned(Date.now()) }

// ── Aprendizaje automático ─────────────────────────────────────────────────
/**
 * Lleva la última tecla especial; si una lectura llega poco después, esa tecla
 * es el gatillo. Lógica pura (el reloj se pasa como parámetro) para probarla.
 */
export function createAutoLearner(windowMs = AUTO_LEARN_WINDOW_MS) {
  let candidate: { e: KeyLike; at: number } | null = null
  return {
    keyDown(e: KeyLike, now: number): void {
      if (isScanTrigger(e)) { candidate = null; return } // ya conocido
      if (isLearnableKey(e)) candidate = { e: { key: e.key, code: e.code, keyCode: e.keyCode, which: e.which }, at: now }
    },
    /** Llegó una lectura: devuelve la firma aprendida (o null). */
    scanned(now: number): string | null {
      const c = candidate
      candidate = null
      if (!c || now - c.at > windowMs) return null
      return learnTrigger(c.e)
    },
  }
}
