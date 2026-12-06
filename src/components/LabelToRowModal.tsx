/**
 * LabelToRowModal — agrega a la DATA principal un código que no estaba.
 *
 * Muestra un campo por cada columna de la DATA principal (el código ya va
 * puesto). El usuario puede escanear la etiqueta con la cámara: el texto se
 * lee en el teléfono (OCR) y se reparte solo entre las columnas; lo que no se
 * reconoce queda como «texto suelto» para tocarlo y ponerlo en el campo
 * elegido. Todo se puede corregir a mano antes de guardar.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { Camera, Loader2, Plus, RefreshCw } from 'lucide-react'
import { Button, Input, ModalSurface } from './ui'
import { apiRequest, warmSheetCache, type SheetData } from '../lib/api'
import { getPrimarySheetId, getSheetColumns } from '../lib/db-settings'
import { getLocalTable, updateLocalTableRows } from '../lib/local-tables'
import { appendRows } from '../lib/append-rows'
import { guessCodeColumn } from '../lib/table-checks'
import { mapLabelToColumns } from '../lib/label-to-columns'

interface Props {
  open: boolean
  companyId: string
  code: string
  onClose: () => void
  /** Se llamó cuando la fila quedó guardada en la DATA. */
  onSaved: (info: { sheetId: string; sheetName: string }) => void
}

interface Target { id: string; name: string; headers: string[]; codeColumn: number; local: boolean }

const readAsDataUrl = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result))
  r.onerror = () => reject(r.error)
  r.readAsDataURL(f)
})

export function LabelToRowModal({ open, companyId, code, onClose, onSaved }: Props) {
  const titleId = useId()
  const [target, setTarget] = useState<Target | null>(null)
  const [loading, setLoading] = useState(false)
  const [values, setValues] = useState<string[]>([])
  const [active, setActive] = useState(-1)
  const [photo, setPhoto] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const [unused, setUnused] = useState<string[]>([])
  const [scanned, setScanned] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)

  // Carga la DATA principal (encabezados y columna de código) al abrir.
  useEffect(() => {
    if (!open) return
    setTarget(null); setValues([]); setPhoto(null); setUnused([]); setScanned(false); setError(null); setActive(-1)
    const id = getPrimarySheetId(companyId)
    if (!id) { setError('Primero marca una tabla como DATA principal (toca la ⭐ de una de tus tablas).'); return }
    let alive = true
    setLoading(true)
    void (async () => {
      let headers: string[] = []
      let name = 'DATA principal'
      const local = getLocalTable(companyId, id)
      if (local) { headers = local.headers; name = local.sheetName || name }
      else {
        try {
          const d = await apiRequest<SheetData>(`/sheets/${encodeURIComponent(id)}?companyId=${encodeURIComponent(companyId)}`)
          headers = d.headers ?? []; name = d.sheetName || name
        } catch (e) {
          if (alive) { setError(e instanceof Error ? e.message : 'No se pudo abrir la DATA principal.'); setLoading(false) }
          return
        }
      }
      if (!alive) return
      if (headers.length === 0) { setError('La DATA principal no tiene columnas.'); setLoading(false); return }
      let codeColumn = getSheetColumns(companyId, id).codeColumn
      if (codeColumn < 0 || codeColumn >= headers.length) codeColumn = Math.max(0, guessCodeColumn(headers))
      setTarget({ id, name, headers, codeColumn, local: !!local })
      setValues(headers.map((_, i) => (i === codeColumn ? code : '')))
      setActive(headers.findIndex((_, i) => i !== codeColumn))
      setLoading(false)
    })()
    return () => { alive = false }
  }, [open, companyId, code])

  const setValue = (i: number, v: string) => setValues((prev) => prev.map((x, j) => (j === i ? v : x)))

  const onPhoto = async (f: File | null) => {
    if (!f || !target) return
    setError(null); setReading(true)
    try {
      const dataUrl = await readAsDataUrl(f)
      setPhoto(dataUrl)
      const { extractTextFromLabel } = await import('../lib/ocr-scanner')
      const raw = await extractTextFromLabel(dataUrl)
      const r = mapLabelToColumns(raw, target.headers, code, target.codeColumn)
      // Solo llena lo que sigue vacío: no pisa lo que el usuario ya escribió.
      setValues((prev) => prev.map((v, i) => (v.trim() ? v : r.values[i] ?? '')))
      setUnused(r.unused)
      setScanned(true)
      // El texto suelto irá al primer campo que quedó vacío.
      setActive(target.headers.findIndex((_, i) => i !== target.codeColumn && !(values[i]?.trim() || r.values[i]?.trim())))
      if (!raw.trim()) setError('No se pudo leer texto en la foto. Acércate, enfoca y que haya buena luz.')
    } catch (e) {
      setError(e instanceof Error && e.message ? `No se pudo leer la etiqueta: ${e.message}` : 'No se pudo leer la etiqueta.')
    } finally { setReading(false) }
  }

  // Toca un texto suelto → va al campo elegido (y pasa al siguiente vacío).
  const useLine = (text: string) => {
    if (!target) return
    const col = active >= 0 ? active : values.findIndex((v, i) => i !== target.codeColumn && !v.trim())
    if (col < 0) return
    setValue(col, text)
    setUnused((prev) => prev.filter((l) => l !== text))
    const next = values.findIndex((v, i) => i !== col && i !== target.codeColumn && !v.trim())
    setActive(next)
  }

  const save = async () => {
    if (!target) return
    const row = values.map((v) => v.trim())
    if (!row[target.codeColumn]) { setError('El código no puede quedar vacío.'); return }
    setSaving(true); setError(null)
    const opts = { codeColumn: target.codeColumn, skipDuplicates: true, addNewColumns: false }
    try {
      if (target.local) {
        const local = getLocalTable(companyId, target.id)
        if (!local) throw new Error('No se encontró la tabla en este dispositivo.')
        const r = appendRows(local.headers, local.rows, target.headers, [row], opts)
        if (r.added === 0) { setError('Ese código ya está en la DATA principal.'); return }
        if (!updateLocalTableRows(companyId, target.id, r.rows, r.headers)) throw new Error('No se pudo guardar en este dispositivo.')
      } else {
        const r = await apiRequest<{ added: number }>(`/sheets/${encodeURIComponent(target.id)}/append`, {
          method: 'POST',
          body: { companyId, headers: target.headers, rows: [row], ...opts },
        })
        if (r.added === 0) { setError('Ese código ya está en la DATA principal.'); return }
        void warmSheetCache(target.id, companyId, { force: true }).catch(() => undefined)
      }
      onSaved({ sheetId: target.id, sheetName: target.name })
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'No se pudo guardar en la DATA.')
    } finally { setSaving(false) }
  }

  const filled = values.filter((v) => v.trim()).length

  return (
    <ModalSurface open={open} onClose={saving ? () => undefined : onClose} title="Agregar a la DATA" titleId={titleId} size="md"
      footer={target && (
        <div className="grid grid-cols-2 gap-2 w-full">
          <Button variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button variant="success" onClick={() => void save()} loading={saving} disabled={reading}
            leftIcon={<Plus className="w-4 h-4" />}>
            Guardar en la DATA
          </Button>
        </div>
      )}>
      <div className="space-y-3">
        <p className="text-sm text-[var(--color-text-2)]">
          Código <b className="font-mono text-[var(--color-text)] break-all">{code}</b>
          {target && <> → <b>{target.name}</b></>}
        </p>

        {loading && <p className="flex items-center gap-2 text-sm text-[var(--color-text-3)]"><Loader2 className="w-4 h-4 animate-spin" /> Abriendo la DATA principal…</p>}

        {target && (<>
          {/* Opción: escanear la etiqueta */}
          <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden"
            aria-label="Foto de la etiqueta"
            onChange={(e) => { void onPhoto(e.target.files?.[0] ?? null); e.target.value = '' }} />
          <div className="flex items-center gap-3 p-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)]">
            {photo
              ? <img src={photo} alt="Etiqueta" className="w-14 h-14 rounded-lg object-cover flex-shrink-0 border border-[var(--color-border)]" />
              : <span className="w-14 h-14 rounded-lg bg-blue-50 text-blue-700 flex items-center justify-center flex-shrink-0"><Camera className="w-6 h-6" aria-hidden="true" /></span>}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-[var(--color-text)]">
                {reading ? 'Leyendo la etiqueta…' : scanned ? 'Etiqueta leída' : '¿Escanear los datos de la etiqueta?'}
              </p>
              <p className="text-xs text-[var(--color-text-3)]">
                {reading ? 'Puede tardar unos segundos.'
                  : scanned ? `Revisa los campos: ${filled} de ${values.length} con datos.`
                  : 'Toma una foto y los datos se reparten por columnas. También puedes escribirlos.'}
              </p>
            </div>
            <Button variant="secondary" onClick={() => fileRef.current?.click()} disabled={reading || saving}
              leftIcon={reading ? <Loader2 className="w-4 h-4 animate-spin" /> : scanned ? <RefreshCw className="w-4 h-4" /> : <Camera className="w-4 h-4" />}>
              {scanned ? 'Otra foto' : 'Escanear'}
            </Button>
          </div>

          {unused.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-[var(--color-text-2)]">
                Texto sin asignar — tócalo para ponerlo en <b>{active >= 0 ? target.headers[active] || `Columna ${active + 1}` : 'el campo elegido'}</b>
              </p>
              <div className="flex flex-wrap gap-1.5">
                {unused.map((l, i) => (
                  <button key={`${i}-${l}`} type="button" onClick={() => useLine(l)}
                    className="max-w-full px-2.5 min-h-[32px] rounded-full border border-dashed border-blue-300 bg-blue-50 text-[12px] text-blue-800 truncate">
                    {l}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Un campo por columna de la DATA principal */}
          <div className="space-y-2.5">
            {target.headers.map((h, i) => (
              <div key={i} className={`rounded-[var(--radius)] ${active === i ? 'ring-2 ring-blue-300 ring-offset-2 ring-offset-[var(--color-surface)]' : ''}`}>
                <Input
                  label={`${h?.trim() || `Columna ${i + 1}`}${scanned && i !== target.codeColumn && values[i]?.trim() ? ' ✓' : ''}`}
                  hint={i === target.codeColumn ? 'Columna de código: es el código escaneado.' : undefined}
                  value={values[i] ?? ''}
                  onChange={(e) => setValue(i, e.target.value)}
                  onFocus={() => setActive(i)}
                  readOnly={i === target.codeColumn}
                  className={`min-h-[44px] text-[16px] border-[var(--color-border-strong)] ${i === target.codeColumn ? 'bg-[var(--color-bg)] font-mono' : 'bg-[var(--color-surface)]'}`}
                />
              </div>
            ))}
          </div>
        </>)}

        {error && <p role="alert" className="text-sm text-red-700 p-3 rounded-[var(--radius-lg)] bg-red-50 border border-red-200">{error}</p>}
      </div>
    </ModalSurface>
  )
}
