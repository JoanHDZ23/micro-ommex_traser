/**
 * usePdaScanner — gatillo SCAN y lectura de códigos en el modal "Lector de la
 * PDA" para handhelds Android (Chainway C66 y similares).
 *
 * Mientras `enabled` (modal abierto y cámara cerrada):
 *  1. Gatillo: escucha keydown/keyup globales de los botones SCAN (keyCode
 *     139/293/294) para mostrar "Escaneando…" al instante y, al presionarlo,
 *     devuelve el foco al campo para que el modo Fill/Input tenga dónde escribir.
 *  2. Ráfaga de teclas + Enter (modo HID/Keyboard): se registra en el lector
 *     global de teclado (hardware-scanner.ts) con prioridad `lookup`. Así hay un
 *     solo detector de ráfagas en toda la app y la tabla de atrás no recibe el código.
 *  3. Escritura directa (modo Fill/Input): si `captureInput`, una inserción de
 *     golpe en el campo (`input`) o un `paste` se toma como lectura.
 * Las tres vías pasan por un deduplicador: una misma lectura no dispara dos búsquedas.
 *
 * Foco: el campo se mantiene enfocado con `inputMode="none"` (sin teclado en
 * pantalla) hasta que el usuario lo toca para escribir a mano.
 */
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type PointerEvent, type RefObject } from 'react'
import { SCAN_PRIORITY, useHardwareScanner } from '../lib/hardware-scanner'
import {
  MIN_SCAN_LEN, READING_TIMEOUT_MS, cleanScanCode, createScanDeduper, scannedInsertion, type TriggerPhase,
} from '../lib/pda-scanner'
// Gatillo de cualquier PDA: lista conocida + el botón aprendido en este equipo.
import { isScanTrigger as isTriggerKey, noteScanArrived } from '../lib/trigger-keys'
import { markKeyEventsSeen } from '../lib/scan-sink'

export type ScanSource = 'keyboard' | 'input' | 'paste' | 'manual'

export interface UsePdaScannerOptions {
  /** Activo: modal abierto y sin la cámara encima. */
  enabled: boolean
  /** "Captura de PDA" activa: también se leen `input` de golpe y `paste`. */
  captureInput: boolean
  /** Campo de búsqueda del modal. */
  inputRef: RefObject<HTMLInputElement | null>
  /** Valor del campo (lo controla el modal). */
  value: string
  setValue: (v: string) => void
  /** Código leído (ya limpio y sin duplicados). */
  onCode: (code: string, source: ScanSource) => void
  /**
   * ¿Activar el teclado del sistema al presionar SCAN? Algunos lectores (modo
   * Fill/Input o teclado tipo IME) solo escriben en un campo con el teclado
   * activo; el foco por código no basta. Se lee en cada pulsación.
   */
  keyboardOnTrigger?: () => boolean
}

export interface UsePdaScannerResult {
  /** 'pressed' = gatillo abajo · 'reading' = esperando el código · 'idle'. */
  phase: TriggerPhase
  /** El usuario tocó el campo: se muestra el teclado para escribir. */
  typing: boolean
  /** Props para el <input> del modal (sin `value`/`ref`, que pone el modal). */
  inputProps: {
    inputMode: 'none' | 'text'
    onChange: (e: { target: { value: string } }) => void
    onPaste: (e: ClipboardEvent<HTMLInputElement>) => void
    onPointerDown: (e: PointerEvent<HTMLInputElement>) => void
  }
  /** Envío del formulario (Buscar / Enter del teclado). Pasa por el deduplicador. */
  submit: (raw: string) => void
  /** Enfoca el campo sin abrir el teclado. */
  focusInput: () => void
  /**
   * El modal se abrió con el gatillo SCAN: al montar el campo se prepara para
   * recibir esa misma lectura (con teclado si hace falta).
   */
  armFromTrigger: () => void
}

/** Pausa tras una inserción de golpe: algunos lectores la parten en 2 eventos. */
const FILL_SETTLE_MS = 120
/** Lector que escribe carácter a carácter (IME) sin Enter: pausa para darlo por leído. */
const CHAR_IDLE_MS = 150
/** Con el teclado abierto por la persona: promedio máximo entre caracteres de un lector. */
const FAST_CHAR_AVG_MS = 40

function isOtherTypingField(el: Element | null, own: HTMLInputElement | null): boolean {
  if (!el || el === own) return false
  const h = el as HTMLElement
  if (h.isContentEditable) return true
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true
  if (el.tagName !== 'INPUT') return false
  const type = ((el as HTMLInputElement).type || 'text').toLowerCase()
  return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color'].includes(type)
}

export function usePdaScanner(opts: UsePdaScannerOptions): UsePdaScannerResult {
  const { enabled, captureInput, inputRef, value, setValue } = opts
  const [phase, setPhase] = useState<TriggerPhase>('idle')
  const [typing, setTyping] = useState(false)
  // Teclado abierto por el gatillo SCAN (no por la persona) para que el lector escriba.
  const [scanKb, setScanKb] = useState(false)

  // Último manejador/valor sin re-registrar los listeners en cada render.
  const onCodeRef = useRef(opts.onCode)
  onCodeRef.current = opts.onCode
  const kbOnTriggerRef = useRef(opts.keyboardOnTrigger)
  kbOnTriggerRef.current = opts.keyboardOnTrigger
  const valueRef = useRef(value)
  valueRef.current = value
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  const typingRef = useRef(typing)
  typingRef.current = typing
  const scanKbRef = useRef(false)
  const armedRef = useRef(false)
  // Inserciones seguidas en el campo (para lectores que escriben carácter a carácter).
  const burst = useRef<{ base: string; times: number[] } | null>(null)

  const deduper = useRef(createScanDeduper()).current
  const fillTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const readingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearFill = () => { if (fillTimer.current) { clearTimeout(fillTimer.current); fillTimer.current = null } }
  const clearReading = () => { if (readingTimer.current) { clearTimeout(readingTimer.current); readingTimer.current = null } }

  const focusInput = useCallback(() => {
    const el = inputRef.current
    if (!el || !enabledRef.current) return
    if (document.activeElement === el) return
    try { el.focus({ preventScroll: true }) } catch { /* noop */ }
  }, [inputRef])

  /**
   * Activa el teclado del sistema en el campo, en el mismo evento del gatillo
   * (cuenta como acción del usuario). Así el lector en modo Fill/Input o IME
   * tiene dónde escribir, igual que cuando la persona toca el campo.
   */
  const openKeyboardForScan = useCallback(() => {
    const el = inputRef.current
    if (!el || !enabledRef.current) return
    scanKbRef.current = true
    setScanKb(true)
    el.inputMode = 'text'
    try {
      if (document.activeElement === el) el.blur()
      el.focus({ preventScroll: true })
      el.select()
    } catch { /* noop */ }
  }, [inputRef])

  /** Cierra el teclado abierto por el gatillo (deja el campo enfocado, sin teclado). */
  const closeScanKeyboard = useCallback(() => {
    if (!scanKbRef.current) return
    scanKbRef.current = false
    setScanKb(false)
    const el = inputRef.current
    if (!el || typingRef.current) return
    el.inputMode = 'none'
    try { el.blur() } catch { /* noop */ }
    requestAnimationFrame(() => { if (enabledRef.current) focusInput() })
  }, [focusInput, inputRef])

  /** Única salida de códigos: limpia, deduplica y entrega. */
  const deliver = useCallback((raw: string, source: ScanSource) => {
    clearFill()
    burst.current = null
    const code = cleanScanCode(raw)
    if (code.length < MIN_SCAN_LEN && source !== 'manual') return
    if (!code) return
    if (!deduper.accept(code, Date.now())) return
    clearReading()
    setPhase('idle')
    setValue('')
    // El lector manda teclas normales: no hace falta abrir el teclado al escanear.
    if (source === 'keyboard') markKeyEventsSeen()
    // Si justo antes llegó una tecla desconocida, era el gatillo: se aprende.
    if (source !== 'manual') noteScanArrived()
    // Tras una lectura se vuelve al modo sin teclado.
    if (source !== 'manual') setTyping(false)
    // Teclado abierto por el gatillo (también si el lector mandó Enter = "Buscar").
    closeScanKeyboard()
    onCodeRef.current(code, source)
  }, [closeScanKeyboard, deduper, setValue])

  // 2) Ráfaga de teclas + Enter (HID/Keyboard), vía el lector global.
  useHardwareScanner((code) => deliver(code, 'keyboard'), { enabled, priority: SCAN_PRIORITY.lookup })

  // 1) Gatillo SCAN: feedback inmediato y foco al campo.
  useEffect(() => {
    if (!enabled) return
    const onDown = (e: KeyboardEvent) => {
      if (!isTriggerKey(e) || e.repeat) return
      clearReading()
      setPhase('pressed')
      if (isOtherTypingField(document.activeElement, inputRef.current)) return
      // Nueva lectura: el campo se vacía (si traía la búsqueda anterior, no se mezclan).
      if (!typingRef.current && valueRef.current) { valueRef.current = ''; setValue('') }
      // Con el foco en el campo, el modo Fill/Input escribe ahí (y no se pierde).
      // Si el lector necesita el teclado activo, se abre en este mismo evento.
      if (!typingRef.current && kbOnTriggerRef.current?.()) openKeyboardForScan()
      else focusInput()
    }
    const onUp = (e: KeyboardEvent) => {
      if (!isTriggerKey(e)) return
      setPhase('reading')
      clearReading()
      readingTimer.current = setTimeout(() => {
        readingTimer.current = null
        setPhase('idle')
        // No llegó ninguna lectura: se cierra el teclado que abrió el gatillo.
        closeScanKeyboard()
      }, READING_TIMEOUT_MS)
    }
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    return () => {
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
    }
  }, [enabled, focusInput, inputRef, openKeyboardForScan, closeScanKeyboard, setValue])

  // Auto-foco inteligente: al abrir y cuando el foco "se cae" al fondo. Nunca
  // se lo quita a otro campo donde el usuario escribe (p. ej. la cantidad).
  useEffect(() => {
    if (!enabled) return
    const t = setTimeout(() => {
      // Abierto con el gatillo SCAN: el campo se prepara para esa misma lectura.
      if (armedRef.current) {
        armedRef.current = false
        if (kbOnTriggerRef.current?.()) { openKeyboardForScan(); return }
      }
      focusInput()
    }, 60)
    const onFocusOut = () => {
      setTimeout(() => {
        if (!enabledRef.current) return
        const a = document.activeElement
        if (!a || a === document.body || !isOtherTypingField(a, inputRef.current)) {
          // Un botón enfocado (Marcar, Traer…) se respeta hasta que se suelte.
          if (a && a !== document.body && a.tagName === 'BUTTON') return
          focusInput()
        }
      }, 80)
    }
    document.addEventListener('focusout', onFocusOut, true)
    return () => { clearTimeout(t); document.removeEventListener('focusout', onFocusOut, true) }
  }, [enabled, focusInput, inputRef, openKeyboardForScan])

  // Al cerrar: limpia timers, feedback y deduplicador.
  useEffect(() => {
    if (enabled) return
    clearFill(); clearReading()
    burst.current = null
    scanKbRef.current = false
    setPhase('idle'); setTyping(false); setScanKb(false)
    deduper.reset()
  }, [enabled, deduper])
  useEffect(() => () => { clearFill(); clearReading() }, [])

  // 3) Escritura directa (Fill/Input), carácter a carácter (IME) y pegado.
  const onChange = useCallback((e: { target: { value: string } }) => {
    const next = e.target.value
    const prev = valueRef.current
    setValue(next)
    if (!captureInput || !enabledRef.current) return
    clearFill()
    // Base = lo que ya había si el lector AGREGA detrás; vacío si REEMPLAZÓ la
    // lectura anterior (estaba seleccionada).
    if (!burst.current) burst.current = { base: prev && next.length > prev.length && next.startsWith(prev) ? prev : '', times: [] }
    burst.current.times.push(Date.now())
    const bulk = scannedInsertion(prev, next) !== null
    fillTimer.current = setTimeout(() => {
      fillTimer.current = null
      const b = burst.current
      burst.current = null
      const cur = inputRef.current?.value ?? next
      if (!bulk && b) {
        // Carácter a carácter: sin teclado visible solo puede ser el lector;
        // con el teclado de la persona, solo si llegó a velocidad de lector.
        const n = b.times.length
        const avg = n > 1 ? (b.times[n - 1] - b.times[0]) / (n - 1) : Infinity
        if (typingRef.current && !(n >= 4 && avg <= FAST_CHAR_AVG_MS)) return
      }
      // Lo nuevo es lo que se agregó a la lectura anterior (o el valor que la reemplazó).
      const base = b?.base ?? ''
      const text = base && cur.startsWith(base) ? cur.slice(base.length) : cur
      if (cleanScanCode(text).length < MIN_SCAN_LEN) return
      deliver(text, 'input')
    }, bulk ? FILL_SETTLE_MS : CHAR_IDLE_MS)
  }, [captureInput, deliver, inputRef, setValue])

  const onPaste = useCallback((e: ClipboardEvent<HTMLInputElement>) => {
    if (!captureInput || !enabledRef.current) return
    const text = e.clipboardData?.getData('text') ?? ''
    if (cleanScanCode(text).length < MIN_SCAN_LEN) return
    // Se consume aquí: así el `input` que vendría detrás no repite la búsqueda.
    e.preventDefault()
    deliver(text, 'paste')
  }, [captureInput, deliver])

  // Tocar el campo = escribir a mano: se habilita el teclado en ese mismo toque.
  const onPointerDown = useCallback((e: PointerEvent<HTMLInputElement>) => {
    const el = e.currentTarget
    el.inputMode = 'text'
    setTyping(true)
    // La persona toma el campo: el teclado ya no es "del gatillo".
    scanKbRef.current = false
    setScanKb(false)
    if (document.activeElement === el) {
      // Ya tenía el foco sin teclado: se re-enfoca para que Android lo muestre.
      el.blur()
      requestAnimationFrame(() => { try { el.focus() } catch { /* noop */ } })
    }
    // La búsqueda anterior queda seleccionada: lo que se escriba (o lea) la reemplaza.
    if (el.value) setTimeout(() => { try { el.select() } catch { /* noop */ } }, 0)
  }, [])

  const submit = useCallback((raw: string) => deliver(raw, 'manual'), [deliver])

  const armFromTrigger = useCallback(() => {
    armedRef.current = true
    setPhase('pressed')
    // Si el gatillo se soltó antes de montar el modal, el aviso no se queda fijo.
    clearReading()
    readingTimer.current = setTimeout(() => { readingTimer.current = null; setPhase('idle'); closeScanKeyboard() }, READING_TIMEOUT_MS * 2)
  }, [closeScanKeyboard])

  return {
    phase,
    typing,
    inputProps: { inputMode: typing || scanKb ? 'text' : 'none', onChange, onPaste, onPointerDown },
    submit,
    focusInput,
    armFromTrigger,
  }
}
