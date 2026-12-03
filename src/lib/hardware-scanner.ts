/**
 * Lector físico de código de barras (pistola USB / Bluetooth en modo teclado).
 *
 * Estos lectores se comportan como un teclado: "escriben" el código muy rápido
 * (unos pocos ms entre teclas) y casi siempre terminan con Enter (o Tab). Una
 * persona no teclea así de rápido, por lo que se distingue por la velocidad:
 *
 *  - Si el foco está en un campo de texto, NO se intercepta nada: el código se
 *    escribe en ese campo como con un teclado (comportamiento natural).
 *  - Si no hay campo enfocado, se acumulan las teclas rápidas y, al llegar
 *    Enter/Tab (o una pausa si el lector no manda sufijo), el código se entrega
 *    al manejador ACTIVO con mayor prioridad (p. ej. el escáner abierto encima
 *    de la página). Así un solo lector sirve en toda la app sin abrir la cámara.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { markHardwareScannerSeen } from './scanner-device'
import { isScannerAllowed, subscribeScannerAllowed } from './scanner-gate'

export type ScanHandler = (code: string) => void

/** Máxima pausa entre teclas de un mismo código. Lectores USB ≈ 5-30 ms;
 *  Bluetooth y algunas PDAs industriales llegan a 60-90 ms, por eso no se
 *  corta el código tan pronto. */
const MAX_GAP_MS = 100
/** Promedio máximo entre teclas para considerarlo lector y no persona
 *  (tecleo humano sostenido > ~150 ms). */
const MAX_AVG_MS = 80
/** Escáneres Bluetooth/PDA más lentos: si el código es largo, admiten un avg
 *  mayor. Una persona no teclea 8+ caracteres seguidos a < 140 ms en el body. */
const MAX_AVG_MS_LENIENT = 140
const LENIENT_MIN_LEN = 8
/** Largo mínimo de un código terminado en Enter/Tab. */
const MIN_LEN = 3
/** Sin sufijo: largo mínimo y pausa tras la última tecla para darlo por leído. */
const IDLE_MIN_LEN = 6
const IDLE_COMMIT_MS = 120

interface Entry { id: number; priority: number; ref: { current: ScanHandler } }

const entries: Entry[] = []
let seq = 0
let buffer = ''
let times: number[] = []
let idleTimer: ReturnType<typeof setTimeout> | null = null

function topEntry(): Entry | undefined {
  let best: Entry | undefined
  for (const e of entries) {
    if (!best || e.priority > best.priority || (e.priority === best.priority && e.id > best.id)) best = e
  }
  return best
}

function reset(): void {
  buffer = ''
  times = []
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
}

function looksLikeScanner(): boolean {
  if (times.length < 2) return false
  const span = times[times.length - 1] - times[0]
  const avg = span / (times.length - 1)
  // Códigos largos admiten escáneres Bluetooth/PDA lentos; los cortos siguen
  // exigiendo rapidez para no confundirlos con tecleo humano en el body.
  const threshold = buffer.trim().length >= LENIENT_MIN_LEN ? MAX_AVG_MS_LENIENT : MAX_AVG_MS
  return avg <= threshold
}

/** Se llama tras cada entrega (la captura invisible limpia lo que recibió). */
const deliveredListeners = new Set<() => void>()
export function onScanDelivered(fn: () => void): () => void {
  deliveredListeners.add(fn)
  return () => { deliveredListeners.delete(fn) }
}

/**
 * Entrega un código leído al manejador activo de mayor prioridad. Lo usan la
 * detección por teclado y la captura invisible (PDAs que "escriben" el texto
 * en el campo en vez de enviar teclas). Devuelve false si nadie lo atiende.
 */
export function deliverScanCode(raw: string): boolean {
  const code = raw.replace(/[\r\n\t]+/g, '').trim()
  if (code.length < MIN_LEN) return false
  const target = topEntry()
  if (!target) return false
  // Este equipo tiene lector físico: desde ahora "Escanear" lo usa primero.
  markHardwareScannerSeen()
  try { navigator.vibrate?.(30) } catch { /* sin vibración */ }
  for (const l of deliveredListeners) { try { l() } catch { /* noop */ } }
  target.ref.current(code)
  return true
}

function deliver(): boolean {
  const code = buffer.trim()
  const ok = code.length >= MIN_LEN && looksLikeScanner()
  reset()
  if (!ok) return false
  return deliverScanCode(code)
}

/** La captura invisible de la PDA no cuenta como campo de texto del usuario. */
function isScanSink(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null
  return !!node && typeof node.hasAttribute === 'function' && node.hasAttribute('data-scan-sink')
}

function isEditable(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null
  if (!node || !node.tagName) return false
  if (isScanSink(node)) return false
  if (node.isContentEditable) return true
  const tag = node.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  const type = ((node as HTMLInputElement).type || 'text').toLowerCase()
  return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color'].includes(type)
}

function hasScanCapture(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null
  return !!node && typeof node.hasAttribute === 'function' && node.hasAttribute('data-scan-capture')
}

/** Procesa una tecla. Exportado para poder probar la detección sin navegador. */
export function handleScanKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'target' | 'timeStamp'> & { preventDefault?: () => void; stopPropagation?: () => void; isComposing?: boolean }): boolean {
  if (entries.length === 0) return false
  // PDAs con teclado "IME": las teclas llegan sin carácter (key 'Unidentified',
  // keyCode 229). No se pueden leer aquí; las recoge la captura invisible.
  if (e.key === 'Unidentified' || e.key === 'Process') return false
  if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) { reset(); return false }
  // En un campo de texto el lector escribe como teclado normal, salvo en los
  // campos marcados con `data-scan-capture` (p. ej. la cantidad del modal de
  // lectura): ahí una lectura del lector se toma como código, no como texto.
  const active = typeof document !== 'undefined' ? document.activeElement : null
  const capture = hasScanCapture(e.target ?? null) || hasScanCapture(active)
    || isScanSink(e.target ?? null) || isScanSink(active)
  if (!capture && (isEditable(e.target ?? null) || isEditable(active))) { reset(); return false }

  const now = e.timeStamp || Date.now()
  const key = e.key

  if (key === 'Enter' || key === 'Tab' || key === 'NumpadEnter') {
    const last = times[times.length - 1] ?? 0
    if (buffer && now - last <= MAX_GAP_MS * 3 && deliver()) {
      // Evita que el Enter "pulse" el botón enfocado o el Tab mueva el foco.
      e.preventDefault?.()
      e.stopPropagation?.()
      return true
    }
    reset()
    return false
  }

  if (key.length !== 1) return false // Shift, flechas, etc.: no cortan el código

  const last = times[times.length - 1]
  if (last !== undefined && now - last > MAX_GAP_MS) reset()
  buffer += key
  times.push(now)
  // A partir de la 2.ª tecla rápida ya es casi seguro un lector: que el espacio
  // u otras teclas no activen botones de la página.
  if (times.length >= 2 && looksLikeScanner()) e.preventDefault?.()

  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (buffer.trim().length >= IDLE_MIN_LEN) deliver(); else reset()
  }, IDLE_COMMIT_MS)
  return false
}

const onKeyDown = (e: KeyboardEvent) => { handleScanKey(e) }

function install(): void {
  if (typeof window === 'undefined') return
  window.addEventListener('keydown', onKeyDown, true)
}
function uninstall(): void {
  if (typeof window === 'undefined') return
  window.removeEventListener('keydown', onKeyDown, true)
  reset()
}

/** Prioridad del manejador que recibiría hoy una lectura (null = ninguno). */
export function topScanPriority(): number | null {
  return topEntry()?.priority ?? null
}

/** Registra un manejador. Devuelve la función para quitarlo. */
export function registerScanHandler(ref: { current: ScanHandler }, priority = 0): () => void {
  const entry: Entry = { id: ++seq, priority, ref }
  entries.push(entry)
  if (entries.length === 1) install()
  return () => {
    const i = entries.indexOf(entry)
    if (i >= 0) entries.splice(i, 1)
    if (entries.length === 0) uninstall()
  }
}

/**
 * Recibe los códigos leídos con un lector físico mientras el componente está
 * montado y `enabled`. Si hay varios activos, gana el de mayor `priority`
 * (el más reciente en caso de empate): modales y escáneres por encima de la página.
 */
export function useHardwareScanner(handler: ScanHandler, opts: { enabled?: boolean; priority?: number } = {}): void {
  const { enabled = true, priority = 0 } = opts
  const scannerEnabled = useSyncExternalStore(subscribeScannerAllowed, isScannerAllowed, () => true)
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    if (!enabled || !scannerEnabled) return
    return registerScanHandler(ref, priority)
  }, [enabled, priority, scannerEnabled])
}

/** Prioridades usadas en la app (mayor = recibe el código primero). */
export const SCAN_PRIORITY = {
  /** Respaldo global: buscar lo leído en la DATA principal y mostrarlo en un modal. */
  global: -10,
  page: 0,
  modal: 20,
  table: 30,
  /** Cámara de fotos a pantalla completa (modo multi-producto). */
  camera: 35,
  /** Buscador en la DATA (también cuando se abre dentro de la cámara). */
  search: 40,
  /** Modal "Lector de la PDA" abierto: por encima de la tabla y la página de atrás. */
  lookup: 90,
  /** Escáner de cámara de código de barras abierto. */
  scanner: 100,
} as const
