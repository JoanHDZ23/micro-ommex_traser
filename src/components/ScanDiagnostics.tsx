/**
 * Diagnóstico del lector: muestra qué le llega a la página al presionar SCAN
 * (teclas, texto escrito en un campo, pegado y foco). Sirve para saber en qué
 * modo está la PDA sin herramientas externas. Solo escucha mientras está abierto.
 */
import { useEffect, useState } from 'react'

interface Entry { at: number; text: string }
const MAX = 15

function describe(el: EventTarget | Element | null): string {
  const n = el as HTMLElement | null
  if (!n || !n.tagName) return 'nada'
  if (n === document.body) return 'página (sin campo)'
  if (n.hasAttribute?.('data-scan-sink')) return 'captura invisible'
  if (n.tagName === 'INPUT') {
    const i = n as HTMLInputElement
    return `campo ${i.getAttribute('aria-label') || i.placeholder || i.type}${i.inputMode ? ` [teclado: ${i.inputMode}]` : ''}`
  }
  return n.tagName.toLowerCase()
}

export function ScanDiagnostics() {
  const [open, setOpen] = useState(false)
  const [log, setLog] = useState<Entry[]>([])
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!open) return
    const add = (text: string) => setLog((prev) => [{ at: Date.now(), text }, ...prev].slice(0, MAX))
    const onKey = (e: KeyboardEvent) => add(`${e.type === 'keydown' ? '↓' : '↑'} tecla key="${e.key}" code="${e.code}" keyCode=${e.keyCode}${e.repeat ? ' (repite)' : ''}`)
    const onInput = (e: Event) => {
      const ie = e as InputEvent
      const v = (e.target as HTMLInputElement | null)?.value ?? ''
      add(`texto ${ie.inputType || 'input'} "${(ie.data ?? '').slice(0, 40)}" → valor "${v.slice(0, 40)}" en ${describe(e.target)}`)
    }
    const onPaste = (e: ClipboardEvent) => add(`pegado "${(e.clipboardData?.getData('text') ?? '').slice(0, 40)}" en ${describe(e.target)}`)
    const onFocus = (e: FocusEvent) => add(`foco → ${describe(e.target)}`)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    document.addEventListener('input', onInput, true)
    document.addEventListener('paste', onPaste, true)
    document.addEventListener('focusin', onFocus, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      document.removeEventListener('input', onInput, true)
      document.removeEventListener('paste', onPaste, true)
      document.removeEventListener('focusin', onFocus, true)
    }
  }, [open])

  const copy = () => {
    const text = [...log].reverse().map((l) => `${new Date(l.at).toISOString().slice(11, 23)} ${l.text}`).join('\n')
    void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => {})
  }

  return (
    <details className="mt-3 w-full text-left" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="text-[10px] font-semibold uppercase text-gray-400 cursor-pointer">Diagnóstico del lector</summary>
      {open && (
        <div className="mt-1 rounded-lg border border-gray-200 bg-gray-50 p-2 space-y-1">
          <p className="text-[10px] text-gray-500">
            Presiona SCAN y mira qué llega. Foco actual: <b>{describe(typeof document !== 'undefined' ? document.activeElement : null)}</b>
          </p>
          {log.length === 0
            ? <p className="text-[10px] text-gray-400">Aún no llega nada. Si al presionar SCAN no aparece ninguna línea, la PDA no envía nada a la página en su modo actual.</p>
            : (
              <ul className="max-h-40 overflow-y-auto font-mono text-[10px] text-gray-700 space-y-0.5">
                {log.map((l, i) => <li key={`${l.at}-${i}`} className="break-all">{new Date(l.at).toISOString().slice(17, 23)} {l.text}</li>)}
              </ul>
            )}
          {log.length > 0 && (
            <div className="flex gap-3">
              <button type="button" onClick={copy} className="text-[10px] font-semibold text-emerald-700 underline">{copied ? 'Copiado' : 'Copiar'}</button>
              <button type="button" onClick={() => setLog([])} className="text-[10px] font-semibold text-gray-500 underline">Limpiar</button>
            </div>
          )}
        </div>
      )}
    </details>
  )
}
