/**
 * Botón SCAN de cualquier PDA Android: aprenderlo y guía de configuración.
 *
 * - "Aprender botón SCAN": se presiona el gatillo una vez y queda guardado en
 *   el equipo (sirve para marcas con códigos de tecla distintos).
 * - Guía corta para dejar la app del escáner del equipo en modo teclado, que
 *   es lo único que una página web puede recibir.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Keyboard, Loader2 } from 'lucide-react'
import { describeTrigger, forgetTriggers, getLearnedTriggers, isLearnableKey, learnTrigger, subscribeTriggers } from '../lib/trigger-keys'

const LEARN_TIMEOUT_MS = 10_000

export function ScanSetupHelp() {
  const learned = useSyncExternalStore(subscribeTriggers, getLearnedTriggers, () => [] as string[])
  const [learning, setLearning] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    if (!learning) return
    let sawUnreadable = false
    const onKey = (e: KeyboardEvent) => {
      if (isLearnableKey(e)) {
        e.preventDefault()
        e.stopPropagation()
        const sig = learnTrigger(e)
        setLearning(false)
        setMsg(sig ? { ok: true, text: `Listo: el botón (${describeTrigger(sig)}) ya abre el lector en este equipo.` } : { ok: false, text: 'Esa tecla no sirve como botón SCAN.' })
        return
      }
      if ((e.key === 'Unidentified' || e.keyCode === 229) && !e.code) sawUnreadable = true
    }
    window.addEventListener('keydown', onKey, true)
    const t = setTimeout(() => {
      setLearning(false)
      setMsg({
        ok: false,
        text: sawUnreadable
          ? 'El equipo envía el botón sin código legible. Deja "Activar teclado al presionar SCAN" en Siempre y la salida del escáner en modo teclado (ver guía).'
          : 'No llegó ninguna tecla: el botón no se envía a la app. Revisa la guía de abajo (modo de salida "Teclado").',
      })
    }, LEARN_TIMEOUT_MS)
    return () => { window.removeEventListener('keydown', onKey, true); clearTimeout(t) }
  }, [learning])

  return (
    <div className="mt-3 w-full text-left space-y-1.5">
      <p className="text-[10px] font-semibold uppercase text-gray-400">Botón SCAN de este equipo</p>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => { setMsg(null); setLearning(true) }} disabled={learning}
          className="flex-1 py-1.5 rounded-lg bg-gray-100 text-[11px] font-semibold text-gray-700 inline-flex items-center justify-center gap-1.5 disabled:opacity-70">
          {learning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Keyboard className="w-3.5 h-3.5" />}
          {learning ? 'Presiona ahora el botón SCAN…' : 'Aprender botón SCAN'}
        </button>
        {learned.length > 0 && !learning && (
          <button type="button" onClick={() => { forgetTriggers(); setMsg(null) }}
            className="text-[11px] font-semibold text-gray-500 underline flex-shrink-0">Olvidar</button>
        )}
      </div>
      <p className="text-[10px] text-gray-400">
        {learned.length > 0
          ? `Aprendido: ${learned.map(describeTrigger).join(', ')}. También se aprende solo al escanear.`
          : 'Chainway y similares ya se reconocen. En otros modelos se aprende solo al escanear, o tócalo aquí.'}
      </p>
      {msg && <p role="status" className={`text-[10px] ${msg.ok ? 'text-emerald-700' : 'text-amber-700'}`}>{msg.text}</p>}

      <details className="rounded-lg border border-gray-200 text-[11px]">
        <summary className="px-2.5 py-1.5 cursor-pointer font-semibold text-gray-600">¿Tu PDA no muestra el dato? Configúrala así</summary>
        <ol className="px-4 pb-2.5 pt-1 space-y-1 text-gray-600 list-decimal">
          <li>Abre la app del escáner del equipo (según la marca: <b>Scanner</b>, <b>ScanWedge</b>, <b>Scan Tools</b>, <b>Keyboard Emulator</b>, <b>Barcode Settings</b> o <b>DataWedge</b>).</li>
          <li>En <b>Modo de salida</b> elige <b>Teclado</b> («Keyboard», «Simular teclas», «KeyEvent» o «Rellenar/Input»). <b>No</b> uses «Broadcast», «Intent» ni solo «Portapapeles»: una app web no los recibe.</li>
          <li>En <b>Sufijo</b> o <b>Terminador</b> elige <b>Enter</b>.</li>
          <li>Activa los tipos de código que usas: Code 128, Code 39, EAN-13, QR. En Code 39, longitud mínima 1 y máxima 48, sin dígito de control.</li>
          <li>Aquí, en «Captura de PDA», deja <b>Activada</b>. Si aún no aparece, pon «Activar teclado al presionar SCAN» en <b>Siempre</b>.</li>
          <li>Prueba con «Diagnóstico del lector»: al presionar SCAN debe aparecer una línea con teclas o texto.</li>
        </ol>
      </details>
    </div>
  )
}
