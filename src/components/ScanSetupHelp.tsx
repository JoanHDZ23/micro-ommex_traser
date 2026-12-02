/**
 * Botón SCAN de cualquier PDA Android: aprenderlo y guía de configuración.
 *
 * - "Aprender botón SCAN": se presiona el gatillo y queda guardado en el equipo.
 *   Se escucha la tecla al bajar y al subir, también la que llega "sin nombre"
 *   (Chrome no reconoce el botón de muchas PDAs), y mientras se aprende las
 *   lecturas no abren resultados (antes cerraban esta pantalla a mitad).
 * - Si el botón no llega como tecla pero el código SÍ llega, se avisa: el
 *   lector ya funciona con el lector abierto; para abrirlo con el botón hay que
 *   activar "Enviar tecla del botón" en la app del escáner.
 * - Guía corta para dejar la app del escáner del equipo en modo teclado.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Keyboard, Loader2 } from 'lucide-react'
import {
  describeTrigger, forgetTriggers, getLearnedTriggers, isLearnableKey, isUnnamedKey, learnTrigger, onLearnScan, setTriggerLearning,
  subscribeTriggers,
} from '../lib/trigger-keys'

const LEARN_TIMEOUT_MS = 15_000

export function ScanSetupHelp() {
  const learned = useSyncExternalStore(subscribeTriggers, getLearnedTriggers, () => [] as string[])
  const [learning, setLearning] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    if (!learning) return
    setTriggerLearning(true)
    let sawIme = false
    let finished = false
    const done = (ok: boolean, text: string) => {
      if (finished) return
      finished = true
      setLearning(false)
      setMsg({ ok, text })
    }
    const onKey = (e: KeyboardEvent) => {
      if (finished) return
      // Tecla con nombre o código (F-keys, 520-523 de Urovo, 293 de Chainway…).
      if (isLearnableKey(e)) {
        e.preventDefault()
        const sig = learnTrigger(e)
        if (sig) done(true, `Listo: el botón (${describeTrigger(sig)}) ya abre el lector en este equipo.`)
        return
      }
      // Botón que Chrome no reconoce: llega sin nombre y con keyCode 0.
      if (isUnnamedKey(e)) {
        const sig = learnTrigger(e, { allowUnnamed: true })
        if (sig) done(true, 'Listo: el botón de este equipo llega "sin nombre" y quedó guardado. Si al probar se abre el lector con otra tecla, toca Olvidar.')
        return
      }
      if (e.keyCode === 229 || e.key === 'Process') sawIme = true
    }
    // Algunas PDAs solo envían la tecla al SOLTAR el botón.
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    const offScan = onLearnScan((code) => {
      done(false, `El lector funciona (leyó «${code.slice(0, 30)}»), pero el botón no llega como tecla a la app, así que no se puede guardar. Con el lector abierto (botón naranja) el dato aparece igual. Para abrirlo con el botón SCAN, en la app del escáner activa enviar la tecla del botón ("Key event", "Enviar tecla" o "Trigger key").`)
    })
    const t = setTimeout(() => {
      done(false, sawIme
        ? 'El equipo envía el botón como teclado de pantalla, sin código propio, y no se puede guardar. Deja «Activar teclado al presionar SCAN» en Siempre y usa el lector abierto (botón naranja).'
        : 'No llegó nada al presionar el botón: el escáner del equipo no envía ni la tecla ni el código a la app. Revisa la guía de abajo (modo de salida «Teclado»).')
    }, LEARN_TIMEOUT_MS)
    return () => {
      setTriggerLearning(false)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      offScan()
      clearTimeout(t)
    }
  }, [learning])

  return (
    <div className="mt-3 w-full text-left space-y-1.5">
      <p className="text-[10px] font-semibold uppercase text-gray-400">Botón SCAN de este equipo</p>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => { setMsg(null); setLearning((v) => !v) }}
          className={`flex-1 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 ${learning ? 'bg-amber-100 text-amber-800 ring-2 ring-amber-300' : 'bg-gray-100 text-gray-700'}`}>
          {learning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Keyboard className="w-3.5 h-3.5" />}
          {learning ? 'Presiona el botón SCAN… (toca para cancelar)' : 'Aprender botón SCAN'}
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
          <li>Para abrir el lector con el botón: activa que el botón envíe su tecla («Key event», «Enviar tecla», «Trigger key») y luego usa «Aprender botón SCAN».</li>
          <li>Activa los tipos de código que usas: Code 128, Code 39, EAN-13, QR. En Code 39, longitud mínima 1 y máxima 48, sin dígito de control.</li>
          <li>Aquí, en «Captura de PDA», deja <b>Activada</b>. Si aún no aparece, pon «Activar teclado al presionar SCAN» en <b>Siempre</b>.</li>
          <li>Prueba con «Diagnóstico del lector»: al presionar SCAN debe aparecer una línea con teclas o texto.</li>
        </ol>
      </details>
    </div>
  )
}
