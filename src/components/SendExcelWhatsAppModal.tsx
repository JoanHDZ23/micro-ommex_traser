import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, MessageCircle, RefreshCw, ShieldAlert } from 'lucide-react'
import { Button, Input, Modal, TextArea } from './ui'
import { buildStyledXlsx } from '../lib/xlsx-styled'
import { isAdmin } from '../lib/context'
import { normalizePhone, formatPhone, isGroupJid } from '../lib/wa-contacts'
import {
  MAX_CAPTION, MAX_FILE_BYTES, blobToBase64, defaultCaption, describeSendError, formatBytes, resolveDestination, sanitizeFileName,
  selectColumns, type ExportPrep, type SendErrorView,
} from '../lib/whatsapp-excel'
import { loadDestinations, sendFileToWhatsApp, type WaDestination } from '../lib/whatsapp-file'

interface Props {
  prep: ExportPrep
  sheetName: string
  /** "Todo", "Marcados", "Pendientes", "Filtrados". */
  modeLabel: string
  onClose: () => void
}

type Phase = 'form' | 'confirm' | 'sending' | 'sent' | 'error'

/**
 * "Enviar por WhatsApp": el Excel que se descargaría, pero enviado a un chat. Antes de enviar se eligen las columnas
 * (por privacidad, Ley 1581: solo lo necesario) y se confirma el destino. Un fallo no duplica: el archivo ya armado
 * se reutiliza al reintentar y, si no se sabe si llegó, se pide revisar el chat primero.
 */
export function SendExcelWhatsAppModal({ prep, sheetName, modeLabel, onClose }: Props) {
  // Solo el administrador puede escribir un número o grupo; los demás eligen entre los destinos de la empresa.
  const canType = isAdmin()
  const [phase, setPhase] = useState<Phase>('form')
  const [dests, setDests] = useState<WaDestination[] | null>(null)
  const [destError, setDestError] = useState(false)
  const [destTick, setDestTick] = useState(0)
  const [selected, setSelected] = useState('')
  const [typed, setTyped] = useState('')
  const [fileName, setFileName] = useState(() => sanitizeFileName(prep.baseName))
  const [caption, setCaption] = useState(() => defaultCaption(sheetName, modeLabel, prep.rows.length))
  // Por privacidad se ve cada columna del documento y se puede quitar; las de la app (cantidad, estado) van por defecto.
  const [cols, setCols] = useState<Set<number>>(() => new Set(prep.headers.map((_, i) => i)))
  const [formError, setFormError] = useState<string | null>(null)
  const [failure, setFailure] = useState<SendErrorView | null>(null)
  const sendingRef = useRef(false)
  const payloadRef = useRef<{ key: string; base64: string } | null>(null)

  useEffect(() => {
    let off = false
    setDests(null); setDestError(false)
    loadDestinations()
      .then((l) => { if (!off) { setDests(l); setSelected((cur) => cur || l[0]?.to || '') } })
      .catch(() => { if (!off) { setDests([]); setDestError(true) } })
    return () => { off = true }
  }, [destTick])

  const selection = useMemo(() => selectColumns(prep, [...cols]), [prep, cols])
  const blob = useMemo(() => buildStyledXlsx({ ...selection, numbers: true }), [selection])
  const tooBig = blob.size > MAX_FILE_BYTES
  const destLabel = (() => {
    const n = typed.trim() ? normalizePhone(typed) : ''
    if (typed.trim()) return n ? formatPhone(n) : typed.trim()
    const d = dests?.find((x) => x.to === selected)
    return d ? d.label : 'el destino configurado de la empresa'
  })()

  const toggleCol = (i: number) => setCols((p) => { const n = new Set(p); if (n.has(i)) n.delete(i); else n.add(i); return n })
  const originalCols = prep.headers.map((h, i) => ({ h, i })).filter((c) => c.i < prep.originalWidth)
  const appCols = prep.headers.map((h, i) => ({ h, i })).filter((c) => c.i >= prep.originalWidth)

  const goConfirm = () => {
    if (cols.size === 0) { setFormError('Elige al menos una columna para enviar.'); return }
    if (tooBig) { setFormError(`El archivo pesa ${formatBytes(blob.size)} y el máximo es 10 MB. Quita columnas o envía solo una parte.`); return }
    if (!fileName.trim()) { setFormError('Escribe un nombre para el archivo.'); return }
    const dest = resolveDestination(selected, typed, normalizePhone)
    if (dest.error) { setFormError(dest.error); return }
    setFormError(null); setPhase('confirm')
  }

  const send = async () => {
    if (sendingRef.current) return // evita el doble toque
    sendingRef.current = true
    setPhase('sending'); setFailure(null)
    try {
      const name = sanitizeFileName(fileName)
      const key = `${name}|${[...cols].sort().join(',')}|${blob.size}`
      // El archivo ya armado se reutiliza al reintentar (mismo contenido, sin recalcular).
      if (payloadRef.current?.key !== key) payloadRef.current = { key, base64: await blobToBase64(blob) }
      const dest = resolveDestination(selected, typed, normalizePhone)
      await sendFileToWhatsApp({ base64: payloadRef.current.base64, fileName: name, caption: caption.slice(0, MAX_CAPTION), to: dest.to })
      setPhase('sent')
    } catch (err) {
      setFailure(describeSendError(err)); setPhase('error')
    } finally {
      sendingRef.current = false
    }
  }

  const busy = phase === 'sending'
  const title = phase === 'sent' ? 'Archivo enviado' : 'Enviar por WhatsApp'

  const footer = phase === 'form' ? (
    <div className="flex gap-2">
      <Button variant="secondary" onClick={onClose} className="flex-1">Cancelar</Button>
      <Button variant="success" onClick={goConfirm} disabled={cols.size === 0 || tooBig || prep.rows.length === 0} className="flex-1" leftIcon={<MessageCircle className="w-4 h-4" />}>Continuar</Button>
    </div>
  ) : phase === 'confirm' ? (
    <div className="flex gap-2">
      <Button variant="secondary" onClick={() => setPhase('form')} className="flex-1">Volver</Button>
      <Button variant="success" onClick={() => void send()} className="flex-1" leftIcon={<MessageCircle className="w-4 h-4" />}>Sí, enviar</Button>
    </div>
  ) : phase === 'sending' ? (
    <Button variant="secondary" fullWidth disabled loading>Enviando…</Button>
  ) : phase === 'sent' ? (
    <Button variant="primary" fullWidth onClick={onClose}>Listo</Button>
  ) : (
    <div className="flex gap-2">
      <Button variant="secondary" onClick={failure?.kind === 'disconnected' || failure?.retry ? () => setPhase('form') : onClose} className="flex-1">
        {failure?.retry ? 'Volver' : 'Cerrar'}
      </Button>
      {failure?.retry && <Button variant="success" onClick={() => void send()} className="flex-1" leftIcon={<RefreshCw className="w-4 h-4" />}>Reintentar</Button>}
      {failure?.ambiguous && <Button variant="secondary" onClick={() => void send()} className="flex-1">Enviar de todos modos</Button>}
    </div>
  )

  return (
    <Modal open onClose={busy ? () => undefined : onClose} closeOnOverlayClick={!busy} z={110} size="lg" title={title}
      icon={<MessageCircle className="w-4 h-4 text-[var(--color-wa)]" aria-hidden="true" />} footer={footer}>
      {phase === 'form' && (
        <div className="space-y-4">
          <p className="text-sm text-[var(--color-text-2)]">
            Se envía un archivo Excel con <strong>{prep.rows.length.toLocaleString('es-CO')} fila(s)</strong> ({modeLabel.toLowerCase()}) de «{sheetName}».
          </p>

          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold text-[var(--color-text)] mb-1">Destino</legend>
            {dests === null && <p role="status" className="text-sm text-[var(--color-text-2)] flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Cargando destinos…</p>}
            {destError && (
              <p role="status" className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
                No se pudieron cargar los destinos de la empresa. Puedes <button type="button" className="underline font-semibold min-h-[32px]" onClick={() => setDestTick((t) => t + 1)}>reintentar</button>.
              </p>
            )}
            {dests?.map((d) => (
              <label key={d.id} className="flex items-center gap-3 min-h-[48px] px-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] cursor-pointer has-[:checked]:border-emerald-500 has-[:checked]:bg-emerald-50">
                <input type="radio" name="wa-dest" className="w-5 h-5 accent-[var(--color-primary)]" checked={!typed.trim() && selected === d.to}
                  onChange={() => { setSelected(d.to); setTyped('') }} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-[var(--color-text)] truncate">{d.label}</span>
                  <span className="block text-xs text-[var(--color-text-2)]">{isGroupJid(d.to) ? 'Grupo' : formatPhone(d.to)}</span>
                </span>
              </label>
            ))}
            {dests && dests.length === 0 && !destError && (
              <p className="text-xs text-[var(--color-text-2)]">La empresa no tiene un destino guardado: se usará el chat configurado en el servidor.{canType ? ' También puedes escribir un número.' : ''}</p>
            )}
            {canType && <Input label="O escribe un número (opcional)" type="tel" inputMode="tel" autoComplete="off" placeholder="300 123 4567" value={typed}
              onChange={(e) => setTyped(e.target.value)} style={{ fontSize: 16 }} />}
          </fieldset>

          <Input label="Nombre del archivo" value={fileName} onChange={(e) => setFileName(e.target.value)} style={{ fontSize: 16 }} />
          <TextArea label="Mensaje (opcional)" rows={2} maxLength={MAX_CAPTION} value={caption} onChange={(e) => setCaption(e.target.value)} style={{ fontSize: 16 }} />

          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold text-[var(--color-text)]">Columnas a enviar</legend>
            <p className="flex items-start gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
              <ShieldAlert className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
              <span>Envía solo lo necesario: si hay nombres, teléfonos, documentos u otros datos personales (Ley 1581), desmárcalos.</span>
            </p>
            <div className="flex gap-3 text-sm">
              <button type="button" className="min-h-[44px] font-semibold text-[var(--color-primary)] underline" onClick={() => setCols(new Set(prep.headers.map((_, i) => i)))}>Todas</button>
              <button type="button" className="min-h-[44px] font-semibold text-[var(--color-primary)] underline" onClick={() => setCols(new Set())}>Ninguna</button>
            </div>
            <ul className="max-h-48 overflow-y-auto rounded-lg border border-[var(--color-border)] divide-y divide-[var(--color-border)]">
              {[...originalCols, ...appCols].map(({ h, i }) => (
                <li key={i}>
                  <label className="flex items-center gap-3 min-h-[44px] px-3 cursor-pointer">
                    <input type="checkbox" className="w-5 h-5 accent-[var(--color-primary)]" checked={cols.has(i)} onChange={() => toggleCol(i)} />
                    <span className="flex-1 min-w-0 text-sm text-[var(--color-text)] truncate">{h || `Columna ${i + 1}`}</span>
                    {i >= prep.originalWidth && <span className="text-[11px] text-[var(--color-text-2)]">de la app</span>}
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>

          <p role="status" className={`text-sm font-medium ${tooBig ? 'text-red-700' : 'text-[var(--color-text-2)]'}`}>
            {prep.rows.length.toLocaleString('es-CO')} fila(s) · {cols.size} de {prep.headers.length} columna(s) · {formatBytes(blob.size)}
            {tooBig && ' · supera el máximo de 10 MB'}
          </p>
          {prep.rows.length === 0 && <p className="text-sm text-amber-800">No hay filas para enviar con este filtro.</p>}
          {formError && <p role="alert" className="text-sm text-red-700 flex items-start gap-1.5"><AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden="true" />{formError}</p>}
        </div>
      )}

      {phase === 'confirm' && (
        <div className="space-y-3" role="group" aria-label="Confirmar envío">
          <p className="text-base font-semibold text-[var(--color-text)]">¿Enviar este archivo?</p>
          <dl className="rounded-lg border border-[var(--color-border)] divide-y divide-[var(--color-border)] text-sm">
            <div className="flex justify-between gap-3 p-3"><dt className="text-[var(--color-text-2)]">Archivo</dt><dd className="font-medium text-right break-all">{sanitizeFileName(fileName)}</dd></div>
            <div className="flex justify-between gap-3 p-3"><dt className="text-[var(--color-text-2)]">Destino</dt><dd className="font-medium text-right">{destLabel}</dd></div>
            <div className="flex justify-between gap-3 p-3"><dt className="text-[var(--color-text-2)]">Contenido</dt><dd className="font-medium text-right">{prep.rows.length.toLocaleString('es-CO')} fila(s), {cols.size} columna(s)</dd></div>
            <div className="flex justify-between gap-3 p-3"><dt className="text-[var(--color-text-2)]">Tamaño</dt><dd className="font-medium text-right">{formatBytes(blob.size)}</dd></div>
          </dl>
          <p className="text-xs text-[var(--color-text-2)]">Una vez enviado no se puede deshacer. Quedará registrado quién lo envió.</p>
        </div>
      )}

      {phase === 'sending' && (
        <div className="flex flex-col items-center gap-3 py-8 text-center" role="status" aria-live="polite">
          <Loader2 className="w-10 h-10 animate-spin text-[var(--color-wa)]" aria-hidden="true" />
          <p className="text-base font-semibold">Enviando a {destLabel}…</p>
          <p className="text-sm text-[var(--color-text-2)]">No cierres esta ventana. Si pierdes la señal, el envío continúa en el servidor.</p>
        </div>
      )}

      {phase === 'sent' && (
        <div className="flex flex-col items-center gap-3 py-8 text-center" role="status">
          <CheckCircle2 className="w-12 h-12 text-emerald-600" aria-hidden="true" />
          <p className="text-base font-semibold">Enviado a {destLabel}</p>
          <p className="text-sm text-[var(--color-text-2)]">{sanitizeFileName(fileName)} · {prep.rows.length.toLocaleString('es-CO')} fila(s)</p>
        </div>
      )}

      {phase === 'error' && failure && (
        <div className="flex flex-col items-center gap-3 py-6 text-center" role="alert">
          <AlertCircle className="w-12 h-12 text-red-600" aria-hidden="true" />
          <p className="text-base font-semibold">No se envió</p>
          <p className="text-sm text-[var(--color-text-2)]">{failure.message}</p>
        </div>
      )}
    </Modal>
  )
}
