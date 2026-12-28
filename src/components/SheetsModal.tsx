import { useEffect, useId, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  X, Upload, FileSpreadsheet, Loader2, ExternalLink, Trash2, Download,
  CheckCircle2, AlertCircle, Table2, FileText, Eye, ArrowLeft,
  Pencil, Save, Plus, Database, RefreshCw, FilePlus, PackagePlus, Filter,
  Star, LayoutGrid, List, Package, SlidersHorizontal, ScanLine, Lock, Camera, Search, MoreVertical, MessageCircle, Mail,
} from 'lucide-react'
import { effectiveQtyMode, getPrimarySheetId, getSheetColumns, hasSheetColumns, hydrateDbSettings, parseExpectedQty, rowStatus, setPrimarySheet, setSheetColumns, type CountStatus, type QtyMode } from '../lib/db-settings'
import { apiRequest, fileToBase64, syncSheetToGoogle, warmSheetCache, type CompanySheet, type Operation, type ParsedTable, type SheetData } from '../lib/api'
import { getCompanyId, getOperatorName } from '../lib/context'
import { useTracerFeatures } from '../lib/tracer-features'
import { BarcodeScanner } from './BarcodeScanner'
import { ActionMenu, type ActionMenuItem } from './ActionMenu'
import { SCAN_PRIORITY, useHardwareScanner } from '../lib/hardware-scanner'
import { SheetListCard } from './sheets/SheetListCard'
import { ImportColumnPicker, ImportError, ImportFileChip, ImportSteps } from './sheets/ImportParts'
import { pickColumns } from '../lib/pick-columns'
import { Button, EmptyState, ErrorState, Input, LoadingState, ModalSurface, SearchField, SectionHeader, SkeletonList, useBottomBarRef, useConfirm } from './ui'
import { adjustReceived, flushReceived, getReceived, receivedKey, useActiveScope, useReceivedMap } from '../lib/received-store'
import { rowMarkKeys, type RowMark } from '../lib/mark-keys'
import { isSearchActive, markBlockReason } from '../lib/mark-guard'
import { changeCountSession, refreshCountSessions, useCountSession } from '../lib/count-sessions'
import { countPendingMarks, requestSyncSoon, usePendingMarks } from '../lib/pending-marks'
import { codeColumnIssues, codeInTable, guessCodeColumn } from '../lib/table-checks'
import { rowTitle, sameCodePositions } from '../lib/row-title'
import { resolveScanMethod } from '../lib/scan-method'
import { appendRows, columnMatch, normKey } from '../lib/append-rows'
import { NotFoundCodesPanel } from './NotFoundCodesPanel'
import { MarksReviewPanel } from './MarksReviewPanel'
import { OfflineDataStatus } from './OfflineDataStatus'
import { buildStyledXlsx, downloadBlob } from '../lib/xlsx-styled'
import { useWhatsAppFileSupport } from '../lib/whatsapp-file'
import { blobToBase64, type ExportPrep } from '../lib/whatsapp-excel'
import { EmailRecipientsModal } from './EmailRecipientsModal'
import { runSendInBackground } from '../lib/background-send'
import { SendExcelWhatsAppModal } from './SendExcelWhatsAppModal'
import {
  parseFileLocally, parsePdfLocally, isPdf, saveLocalTable, listLocalTables,
  getLocalTable, updateLocalTableRows, deleteLocalTable, cacheSheetData,
} from '../lib/local-tables'

/** Qué filas se descargan en el Excel. */
type DownloadMode = 'all' | 'marked' | 'pending' | 'filtered'
const DOWNLOAD_MODE_LABEL: Record<DownloadMode, string> = {
  all: 'Todo', marked: 'Marcados', pending: 'Pendientes', filtered: 'Filtrados',
}

interface SheetsModalProps {
  open: boolean
  onClose: () => void
  /**
   * Si viene, el modal opera en modo "traer al registro actual": las acciones
   * por fila agregan los productos a ESTA operación (sin crear una nueva) y al
   * terminar se llama onBrought() para refrescar el registro.
   */
  targetTrackingCode?: string
  onBrought?: () => void
  /**
   * Texto de filtro inicial (código escrito o escaneado). Al abrir una hoja,
   * la tabla arranca filtrada por este valor para encontrar el producto rápido.
   */
  initialFilter?: string
  /**
   * Si viene, al abrir el modal se entra DIRECTO al visor de esa tabla (para
   * filtrar/buscar/marcar sin pasar por el listado). Útil cuando el registro
   * tiene una DATA fijada.
   */
  initialSheetId?: string
  /**
   * Si es `true`, se renderiza como VISTA de página completa (no como modal con
   * overlay). Usado por la ruta /documentos. El Wizard lo deja en `false` para
   * seguir usándolo como modal superpuesto al registro.
   */
  asPage?: boolean
}

const ACCEPTED = '.csv,.xlsx,.xls,.pdf'
const MAX_VISIBLE_ROWS = 200

/**
 * Tabla con filtro por columna + texto. Reutilizada por la vista previa de la
 * subida y por el visor de una hoja ya importada.
 */
interface DataTableProps {
  headers: string[]
  rows: string[][]
  /** Clave estable para persistir las filas marcadas (color) en localStorage. */
  markKey?: string
  /**
   * Si se definen empresa, tabla y columna de código, las marcas se guardan en
   * el SERVIDOR por CÓDIGO de producto (compartidas por la empresa y estables
   * aunque la tabla se actualice o cambie de orden). Sin ellos (p. ej. vista
   * previa de un archivo aún no importado) se usan marcas locales por fila.
   */
  companyId?: string
  sheetId?: string
  codeColumn?: number
  /** Texto de filtro inicial (código escrito/escaneado) para arrancar filtrado. */
  initialFilter?: string
  /** Columna con la cantidad ESPERADA (−1/undefined = sin conteo contra lo esperado). */
  expectedColumn?: number
  /** Qué es la cantidad marcada: piezas (indicativo, por defecto) o unidades contra lo esperado. */
  qtyMode?: QtyMode
  /** Recibe las filas que quedan tras los filtros (para descargar "lo filtrado"). */
  filteredRowsRef?: MutableRefObject<string[][] | null>
  /** Recibe la descripción de los filtros aplicados ("Bodega: norte"), para el correo. */
  filterSummaryRef?: MutableRefObject<string[]>
  /** Acciones sobre lo filtrado: aparecen en una barra cuando hay un filtro aplicado. */
  filterActions?: { onDownload?: () => void; onWhatsApp?: () => void; onEmail?: () => void; busy?: boolean }
  /** Si se definen, habilita las acciones por fila / selección múltiple (modo registros). */
  actions?: {
    /** Columna usada como código/nombre del producto. */
    codeCol: number
    /** Columna usada como descripción (opcional, -1 = ninguna). */
    descCol: number
    /** Columnas extra que se añaden a la descripción del producto. */
    extraCols: number[]
    onCodeColChange: (col: number) => void
    onDescColChange: (col: number) => void
    onExtraColsChange: (cols: number[]) => void
    /** Abre el modal de selección de columnas adicionales. */
    onOpenExtraColsModal?: () => void
    /** Crear un registro nuevo con una sola fila. */
    onCreateRecord: (row: string[]) => void
    /** Crear un producto desde una fila (en un registro nuevo o existente). */
    onCreateProduct: (row: string[]) => void
    /** Traer varias filas seleccionadas a un registro (crea los grupos de producto). */
    onBringToRecord: (rows: string[][]) => void
    /** Texto del botón principal por fila ('Registro' o 'Traer' según el modo). */
    primaryLabel?: string
    busy?: boolean
  }
}

/** Lee/guarda las filas marcadas (índices) por tabla en localStorage. */
function loadMarked(key?: string): Set<number> {
  if (!key) return new Set()
  try {
    const raw = localStorage.getItem(`ommex_marked_${key}`)
    if (raw) return new Set(JSON.parse(raw) as number[])
  } catch { /* ignore */ }
  return new Set()
}

/** Lee las cantidades encontradas por fila (índice → cantidad) de localStorage. */
function loadMarkedQty(key?: string): Record<number, number> {
  if (!key) return {}
  try {
    const raw = localStorage.getItem(`ommex_markedqty_${key}`)
    if (raw) return JSON.parse(raw) as Record<number, number>
  } catch { /* ignore */ }
  return {}
}

/** Colores del conteo contra lo esperado. */
const COUNT_STYLE: Record<CountStatus, { row: string; badge: string; label: string }> = {
  none: { row: '', badge: 'bg-gray-100 text-gray-600 border-gray-200', label: 'Sin marcar' },
  pending: { row: '', badge: 'bg-gray-100 text-gray-600 border-gray-200', label: 'Pendiente' },
  partial: { row: 'bg-amber-50/80 border-amber-200', badge: 'bg-amber-100 text-amber-800 border-amber-300', label: 'Incompleto' },
  complete: { row: 'bg-emerald-50/70 border-emerald-200', badge: 'bg-emerald-100 text-emerald-800 border-emerald-300', label: 'Completo' },
  over: { row: 'bg-red-50/80 border-red-200', badge: 'bg-red-100 text-red-800 border-red-300', label: 'Sobrante' },
}

/** "marcado X de Y" con el color del estado. */
function CountBadge({ marked, expected, status }: { marked: number; expected: number; status: CountStatus }) {
  const s = COUNT_STYLE[status]
  return (
    <span title={s.label}
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-bold whitespace-nowrap ${s.badge}`}>
      {marked} / {expected}
    </span>
  )
}

/** Piezas marcadas de un producto (indicativo, sin comparar). */
function PiecesBadge({ pieces }: { pieces: number }) {
  return (
    <span title="Piezas en que llega el producto"
      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-bold whitespace-nowrap bg-emerald-100 text-emerald-800 border-emerald-300">
      {pieces} {pieces === 1 ? 'pieza' : 'piezas'}
    </span>
  )
}

type StatusFilter = 'all' | 'pending' | 'partial' | 'over' | 'complete' | 'mine'

function DataTable({ headers, rows, actions, markKey, initialFilter, companyId, sheetId, codeColumn, expectedColumn, qtyMode, filteredRowsRef, filterSummaryRef, filterActions }: DataTableProps) {
  const { scannerEnabled } = useTracerFeatures()
  const [filterCol, setFilterCol] = useState<number>(-1) // -1 = todas (filtro global)
  const [filterText, setFilterText] = useState(initialFilter ?? '')
  // Filtros por columna (estilo Excel): { [colIndex]: texto }. Se aplican con AND.
  const [columnFilters, setColumnFilters] = useState<Record<number, string>>({})
  const [showColumnFilters, setShowColumnFilters] = useState(false)
  const [scanning, setScanning] = useState(false)
  // Aviso "presiona el gatillo SCAN" cuando el método del equipo es la PDA.
  const [scanHint, setScanHint] = useState(false)
  // Lector físico: un código leído filtra la tabla (igual que el escáner de cámara).
  // Código escaneado que NO está en esta tabla: se avisa (no se busca en otra).
  const [scanMiss, setScanMiss] = useState<string | null>(null)
  const applyScan = (raw: string) => {
    const code = raw.trim()
    setScanHint(false)
    setFilterText(code)
    setScanMiss(code && !codeInTable(rows, code, typeof codeColumn === 'number' ? codeColumn : -1) ? code : null)
  }
  useHardwareScanner(applyScan, { priority: SCAN_PRIORITY.table })
  const onScanClick = () => {
    if (resolveScanMethod() === 'camera') { setScanning(true); return }
    setScanHint(true)
  }
  useEffect(() => {
    if (!scanHint) return
    const t = setTimeout(() => setScanHint(false), 8000)
    return () => clearTimeout(t)
  }, [scanHint])
  const [selected, setSelected] = useState<Set<number>>(new Set())
  // Vista de los datos: tarjetas en el celular, tabla en pantallas anchas.
  const [viewMode, setViewMode] = useState<'cards' | 'table'>(() => {
    try { return window.matchMedia('(min-width: 768px)').matches ? 'table' : 'cards' } catch { return 'cards' }
  })
  // Filas "marcadas" (producto ya cogido/listo) → se pintan de color. Persistente.
  const [marked, setMarked] = useState<Set<number>>(() => loadMarked(markKey))
  // Cantidad encontrada por fila (para saber cuántas se han encontrado). Persistente.
  const [markedQty, setMarkedQty] = useState<Record<number, number>>(() => loadMarkedQty(markKey))

  useEffect(() => { setMarked(loadMarked(markKey)); setMarkedQty(loadMarkedQty(markKey)) }, [markKey])

  const persistMarked = (next: Set<number>) => {
    setMarked(new Set(next))
    if (markKey) {
      try { localStorage.setItem(`ommex_marked_${markKey}`, JSON.stringify([...next])) } catch { /* ignore */ }
    }
  }

  const persistMarkedQty = (next: Record<number, number>) => {
    setMarkedQty({ ...next })
    if (markKey) {
      try { localStorage.setItem(`ommex_markedqty_${markKey}`, JSON.stringify(next)) } catch { /* ignore */ }
    }
  }

  const toggleMark = (globalIdx: number) => {
    const next = new Set(marked)
    const nextQty = { ...markedQty }
    if (next.has(globalIdx)) {
      // Desmarcar: también limpia su cantidad.
      next.delete(globalIdx)
      delete nextQty[globalIdx]
    } else {
      // Marcar: arranca con 1 encontrada.
      next.add(globalIdx)
      nextQty[globalIdx] = nextQty[globalIdx] && nextQty[globalIdx] > 0 ? nextQty[globalIdx] : 1
    }
    persistMarked(next)
    persistMarkedQty(nextQty)
  }

  // Ajusta la cantidad encontrada de una fila marcada (mínimo 1).
  const setQty = (globalIdx: number, qty: number) => {
    const q = Math.max(1, Math.floor(qty || 1))
    const nextQty = { ...markedQty, [globalIdx]: q }
    persistMarkedQty(nextQty)
  }
  const bumpQty = (globalIdx: number, delta: number) => {
    setQty(globalIdx, (markedQty[globalIdx] ?? 1) + delta)
  }

  // ── Marcas en el SERVIDOR por código (modo normal de una tabla importada) ──
  const serverMarks = Boolean(companyId && sheetId && typeof codeColumn === 'number' && codeColumn >= 0)
  const receivedMap = useReceivedMap(serverMarks ? companyId! : '')
  const [markError, setMarkError] = useState<string | null>(null)
  // Clave de marca de CADA fila: el código, o el código + su fila si el código
  // se repite en la tabla (así marcar una fila no marca las demás).
  const rowMarks = useMemo(
    () => (serverMarks ? rowMarkKeys(rows, codeColumn!, sheetId!) : []),
    [serverMarks, rows, codeColumn, sheetId],
  )
  const markOf = (gIdx: number) => rowMarks[gIdx] ?? { code: '', rowKey: '' }
  // Quién y cuándo marcó la fila (auditoría visible).
  const markInfoOf = (gIdx: number) => {
    if (!serverMarks) return undefined
    const m = markOf(gIdx)
    return m.code ? receivedMap.get(receivedKey(m.code, m.rowKey)) : undefined
  }
  const me = getOperatorName().trim().toLowerCase()
  const markedByMe = (gIdx: number) => {
    const info = markInfoOf(gIdx)
    return Boolean(info && me && (info.receivedBy ?? '').trim().toLowerCase() === me)
  }
  const mineCount = serverMarks && me ? rows.reduce((n, _r, i) => n + (markedByMe(i) ? 1 : 0), 0) : 0

  // Conteo por tabla: cerrado = no se puede marcar.
  const countSession = useCountSession(serverMarks ? companyId! : '', serverMarks ? sheetId : undefined)
  const countClosed = countSession?.status === 'closed'
  // Al abrir la tabla se trae el estado actual (otro equipo pudo cerrarlo).
  useEffect(() => { if (serverMarks && companyId) void refreshCountSessions(companyId) }, [serverMarks, companyId, sheetId])
  const [countBusy, setCountBusy] = useState(false)
  // Confirmación propia (hoja inferior) en lugar de window.confirm.
  const [confirmUi, askConfirm] = useConfirm()
  // Marcas hechas sin conexión que aún no llegaron al servidor.
  const pendingMarks = usePendingMarks()
  const toggleCount = async () => {
    if (!serverMarks || !sheetId) return
    const action = countClosed ? 'open' : 'close'
    if (action === 'close' && !(await askConfirm({
      title: '¿Cerrar el conteo de esta tabla?',
      message: <><p>Nadie podrá marcar ni quitar marcas hasta que se vuelva a abrir.</p><p>Las marcas hechas hasta ahora no se borran.</p></>,
      confirmLabel: 'Cerrar conteo',
    }))) return
    setCountBusy(true); setMarkError(null)
    try { await changeCountSession(companyId!, sheetId, action) }
    catch (e) { setMarkError(e instanceof Error && e.message ? e.message : 'No se pudo cambiar el conteo.') }
    finally { setCountBusy(false) }
  }

  // Marcas MUY antiguas guardadas en el dispositivo por número de fila. Antes se
  // subían solas al servidor al abrir la tabla: si la tabla había cambiado
  // (filas agregadas o editadas), se marcaban productos que nadie había
  // seleccionado. Ahora solo se borran del dispositivo; nada se marca solo.
  useEffect(() => {
    if (!serverMarks || !markKey) return
    try {
      localStorage.removeItem(`ommex_marked_${markKey}`)
      localStorage.removeItem(`ommex_markedqty_${markKey}`)
    } catch { /* ignore */ }
  }, [serverMarks, markKey])

  const isRowMarked = (_row: string[], gIdx: number): boolean => {
    if (!serverMarks) return marked.has(gIdx)
    const m = markOf(gIdx)
    return Boolean(m.code && receivedMap.has(receivedKey(m.code, m.rowKey)))
  }
  const rowQty = (_row: string[], gIdx: number): number => {
    if (!serverMarks) return markedQty[gIdx] ?? 1
    const m = markOf(gIdx)
    return m.code ? receivedMap.get(receivedKey(m.code, m.rowKey))?.quantity ?? 0 : 0
  }
  const changeServer = (gIdx: number, delta: number) => {
    const m = markOf(gIdx)
    if (!m.code || !delta) return
    setMarkError(null)
    void adjustReceived(companyId!, m.code, delta, { sheetId, rowKey: m.rowKey })
      .catch((e) => setMarkError(e instanceof Error && e.message ? e.message : 'No se pudo guardar la marca. Revisa la conexión.'))
  }
  // Solo se marca lo que se escaneó o buscó (y, con marcas del servidor, si la fila tiene código).
  const searchActive = isSearchActive(filterText, columnFilters)
  const blockReason = (gIdx: number) =>
    markBlockReason({ searchActive, serverMarks, hasCode: Boolean(markOf(gIdx).code), closed: countClosed })
  const guard = (gIdx: number): boolean => {
    const reason = blockReason(gIdx)
    if (reason) { setMarkError(reason); return false }
    return true
  }
  useEffect(() => { setMarkError(null) }, [filterText, columnFilters])
  const toggleMarkRow = (row: string[], gIdx: number) => {
    if (!guard(gIdx)) return
    if (!serverMarks) { toggleMark(gIdx); return }
    const current = rowQty(row, gIdx)
    changeServer(gIdx, current > 0 ? -current : 1)
  }
  const bumpQtyRow = (row: string[], gIdx: number, delta: number) => {
    if (!guard(gIdx)) return
    if (!serverMarks) { bumpQty(gIdx, delta); return }
    // Mínimo 1 con −/+: para quitar la marca se usa el botón de marcar.
    if (delta < 0 && rowQty(row, gIdx) <= 1) return
    changeServer(gIdx, delta)
  }
  const setQtyRow = (row: string[], gIdx: number, qty: number) => {
    if (!guard(gIdx)) return
    if (!serverMarks) { setQty(gIdx, qty); return }
    const q = Math.max(1, Math.floor(qty || 1))
    changeServer(gIdx, q - rowQty(row, gIdx))
  }

  // Totales: items marcados y suma de cantidades encontradas (en ESTA tabla).
  const { totalFoundItems, totalFoundQty } = useMemo(() => {
    if (!serverMarks) {
      return {
        totalFoundItems: marked.size,
        totalFoundQty: Array.from(marked).reduce((s, i) => s + (markedQty[i] ?? 1), 0),
      }
    }
    const seen = new Set<string>()
    let qty = 0
    for (const m of rowMarks) {
      if (!m.code) continue
      const k = receivedKey(m.code, m.rowKey)
      if (seen.has(k)) continue
      const info = receivedMap.get(k)
      if (info) { seen.add(k); qty += info.quantity }
    }
    return { totalFoundItems: seen.size, totalFoundQty: qty }
  }, [serverMarks, marked, markedQty, rowMarks, receivedMap])

  // ── Conteo contra lo ESPERADO (columna configurada en "Columnas") ──
  // Modo PIEZAS (por defecto): el número es indicativo (en cuántas piezas llega
  // el producto) y marcar = recibido. Modo UNIDADES: se compara con la columna
  // esperada (incompleto / completo / sobrante).
  const mode = effectiveQtyMode(qtyMode)
  const pieces = mode === 'pieces'
  const hasExpected = !pieces && typeof expectedColumn === 'number' && expectedColumn >= 0
  // Los filtros por estado están siempre en piezas; en unidades, si hay columna esperada.
  const showStatus = pieces || hasExpected
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const expectedOf = (row: string[]): number | null => (hasExpected ? parseExpectedQty(row[expectedColumn!]) : null)
  const markedOf = (row: string[], gIdx: number): number => (isRowMarked(row, gIdx) ? rowQty(row, gIdx) : 0)
  const statusOf = (row: string[], gIdx: number): CountStatus => rowStatus(markedOf(row, gIdx), expectedOf(row), mode)
  const statusCounts = useMemo(() => {
    const c = { pending: 0, partial: 0, complete: 0, over: 0 }
    if (!showStatus) return c
    rows.forEach((row, i) => {
      const s = statusOf(row, i)
      if (s !== 'none') c[s]++
    })
    return c
    // statusOf depende de las marcas (receivedMap / marked) y de la columna esperada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, showStatus, mode, hasExpected, expectedColumn, receivedMap, marked, markedQty, serverMarks, codeColumn])

  // Lista de filtros de columna activos (con texto no vacío).
  const activeColumnFilters = useMemo(
    () => Object.entries(columnFilters)
      .map(([col, text]) => ({ col: Number(col), text: text.trim().toLowerCase() }))
      .filter((f) => f.text.length > 0),
    [columnFilters],
  )

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    const byMine = statusFilter === 'mine'
    const byStatus = showStatus && statusFilter !== 'all' && !byMine
    // Sin ningún filtro activo → todas las filas
    if (!q && activeColumnFilters.length === 0 && !byStatus && !byMine) return rows
    return rows.filter((row, idx) => {
      // 0) Estado del conteo (pendientes / incompletos / sobrantes / completos)
      if (byStatus && statusOf(row, idx) !== statusFilter) return false
      // 0b) Solo lo que marqué yo
      if (byMine && !markedByMe(idx)) return false
      // 1) Todos los filtros por columna deben cumplirse (AND, estilo Excel)
      for (const f of activeColumnFilters) {
        if (!(row[f.col] ?? '').toLowerCase().includes(f.text)) return false
      }
      // 2) Filtro de texto global (sobre columna elegida o todas)
      if (q) {
        if (filterCol >= 0) return (row[filterCol] ?? '').toLowerCase().includes(q)
        return row.some((cell) => (cell ?? '').toLowerCase().includes(q))
      }
      return true
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, filterText, filterCol, activeColumnFilters, showStatus, statusFilter, statusCounts])

  // Descripción legible de los filtros aplicados (para la barra y el correo).
  const filterSummary = useMemo(() => {
    const colName = (c: number) => headers[c] || `Columna ${c + 1}`
    const out: string[] = []
    const q = filterText.trim()
    if (q) out.push(filterCol >= 0 ? `${colName(filterCol)}: ${q}` : `Búsqueda: ${q}`)
    for (const [col, text] of Object.entries(columnFilters)) {
      if (text.trim()) out.push(`${colName(Number(col))}: ${text.trim()}`)
    }
    const STATUS_NAME: Record<string, string> = { pending: 'Pendientes', partial: 'Incompletos', over: 'Sobrantes', complete: pieces ? 'Recibidos' : 'Completos' }
    if (statusFilter === 'mine') out.push('Marcados por mí')
    else if (showStatus && statusFilter !== 'all' && STATUS_NAME[statusFilter]) out.push(`Estado: ${STATUS_NAME[statusFilter]}`)
    return out
  }, [headers, filterText, filterCol, columnFilters, statusFilter, showStatus, pieces])

  // Lo filtrado en pantalla queda disponible para "Descargar → lo filtrado".
  useEffect(() => {
    if (filteredRowsRef) filteredRowsRef.current = filtered
    if (filterSummaryRef) filterSummaryRef.current = filterSummary
  }, [filtered, filteredRowsRef, filterSummary, filterSummaryRef])

  const setColumnFilter = (col: number, text: string) => {
    setColumnFilters((prev) => {
      const next = { ...prev }
      if (text) next[col] = text
      else delete next[col]
      return next
    })
  }
  const clearAllColumnFilters = () => setColumnFilters({})

  const visible = filtered.slice(0, MAX_VISIBLE_ROWS)
  const toggleRow = (globalIdx: number) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(globalIdx)) next.delete(globalIdx); else next.add(globalIdx)
      return next
    })
  }
  // Índice global de una fila (en `rows`), para que la selección sobreviva al filtrado.
  const indexOfRow = (row: string[]) => rows.indexOf(row)

  // Título de cada fila = las DOS columnas elegidas (código + descripción).
  const titleCol = actions ? actions.codeCol : (typeof codeColumn === 'number' && codeColumn >= 0 ? codeColumn : 0)
  const titleDescCol = actions && actions.descCol >= 0 && actions.descCol !== titleCol ? actions.descCol : -1
  // Filas que comparten el mismo código/orden: "2 de 3" para distinguirlas.
  const sameCode = useMemo(() => sameCodePositions(rows, titleCol), [rows, titleCol])
  const titleColName = headers[titleCol] || 'código'
  const selectedRows = Array.from(selected).map((i) => rows[i]).filter(Boolean)

  return (
    <div className="space-y-2">
      {confirmUi}

      {markError && (
        <p role="alert" className="text-xs text-red-600 px-1">{markError}</p>
      )}

      {/* Escáner: al detectar un código, lo coloca en el filtro de texto */}
      {scanning && (
        <BarcodeScanner
          onResult={(code) => { setScanning(false); applyScan(code) }}
          onClose={() => setScanning(false)}
        />
      )}

      {/* El mapeo de columnas (código/descripción/adicionales) se configura en
          el modal "Columnas adicionales" de cada tabla; se quitó la sección
          duplicada que vivía aquí. */}

      {/* Barra de selección múltiple (traer varias filas a un registro) */}
      {actions && selectedRows.length > 0 && (
        <div className="flex items-center justify-between gap-2 p-3.5 rounded-[var(--radius-lg)] bg-emerald-50 border border-emerald-200">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center flex-shrink-0">
              <CheckCircle2 className="w-4 h-4" />
            </div>
            <span className="text-sm font-semibold text-emerald-900">{selectedRows.length} fila(s) seleccionada(s)</span>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => setSelected(new Set())}
              className="text-xs font-medium text-emerald-800 hover:underline px-2 py-1 rounded-md hover:bg-emerald-100">Limpiar</button>
            <Button variant="success" size="sm" onClick={() => actions.onBringToRecord(selectedRows)} loading={actions.busy}
              leftIcon={<PackagePlus className="w-3.5 h-3.5" />}>
              Traer a un registro
            </Button>
          </div>
        </div>
      )}
      {/* ── Conteo de esta tabla: estado, avance y abrir/cerrar ── */}
      {serverMarks && (() => {
        const total = rows.length
        const withMark = statusCounts.partial + statusCounts.complete + statusCounts.over
        const pct = total > 0 ? Math.round((withMark / total) * 100) : 0
        return (
          <section aria-label="Conteo de la tabla"
            className={`rounded-[var(--radius-lg)] border p-3 space-y-2 ${countClosed ? 'bg-red-50 border-red-200' : 'bg-emerald-50/60 border-emerald-200'}`}>
            <div className="flex items-start gap-2.5">
              <span className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${countClosed ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'}`}>
                {countClosed ? <Lock className="w-4 h-4" aria-hidden="true" /> : <CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className={`text-sm font-bold ${countClosed ? 'text-red-800' : 'text-emerald-800'}`}>
                  {countClosed ? 'Conteo cerrado' : 'Conteo abierto'}
                </p>
                <p className="text-xs text-[var(--color-text-2)]">
                  {countClosed
                    ? `${countSession?.closedBy ? `Lo cerró ${countSession.closedBy}` : 'Cerrado'}${countSession?.closedAt ? ` · ${new Date(countSession.closedAt).toLocaleString('es-CO', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : ''}. No se puede marcar hasta abrirlo.`
                    : 'Escanea o busca un producto para marcarlo.'}
                </p>
              </div>
              <Button variant={countClosed ? 'primary' : 'secondary'} size="sm" onClick={() => void toggleCount()} disabled={countBusy}
                className="flex-shrink-0 min-h-[40px]">
                {countClosed ? 'Abrir conteo' : 'Cerrar conteo'}
              </Button>
            </div>
            {showStatus && total > 0 && (
              <div>
                <div className="flex items-baseline justify-between text-xs mb-1">
                  <span className="text-[var(--color-text-2)]">
                    <b className="text-[var(--color-text)] text-sm">{withMark.toLocaleString('es-CO')}</b> de {total.toLocaleString('es-CO')} marcados
                  </span>
                  <span className="font-semibold text-[var(--color-text-2)]">{pct}%</span>
                </div>
                <div className="h-2 rounded-full bg-white/80 border border-[var(--color-border)] overflow-hidden"
                  role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={withMark} aria-label="Avance del conteo">
                  <div className={`h-full rounded-full ${countClosed ? 'bg-red-400' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
                </div>
              </div>
            )}
          </section>
        )
      })()}

      {/* ── Búsqueda: a lo ancho, con escanear al lado ── */}
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <SearchField
            value={filterText}
            onChange={setFilterText}
            placeholder={filterCol >= 0 ? `Buscar en ${headers[filterCol] || `Columna ${filterCol + 1}`}…` : 'Buscar código, descripción…'}
            aria-label="Buscar en la tabla"
            clearLabel="Borrar búsqueda"
          />
        </div>
        {/* Escanear para filtrar: cámara o gatillo SCAN según el equipo */}
        {scannerEnabled && <Button variant="secondary" size="md" onClick={onScanClick} title="Escanear un código para buscarlo"
          aria-label="Escanear un código para buscarlo"
          leftIcon={resolveScanMethod() === 'camera' ? <Camera className="w-4 h-4" /> : <ScanLine className="w-4 h-4" />}
          className="flex-shrink-0">
          <span className="hidden sm:inline">Escanear</span>
        </Button>}
      </div>

      {/* Resultado + filtros + vista */}
      <div className="flex items-center gap-2">
        <p className="flex-1 min-w-0 text-xs text-[var(--color-text-3)] px-1" aria-live="polite">
          <b className="text-sm text-[var(--color-text)]">{filtered.length.toLocaleString('es-CO')}</b>
          {filtered.length === rows.length ? ' filas' : ` de ${rows.length.toLocaleString('es-CO')} filas`}
        </p>
        {/* Filtros por columna (estilo Excel) */}
        <Button
          variant={activeColumnFilters.length > 0 || filterCol >= 0 ? 'primary' : 'secondary'}
          size="md"
          onClick={() => setShowColumnFilters((v) => !v)}
          title="Filtros por columna"
          aria-expanded={showColumnFilters}
          leftIcon={<Filter className="w-4 h-4" />}
          className="flex-shrink-0"
        >
          Filtros
          {activeColumnFilters.length > 0 && (
            <span className="ml-1 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-white/25 text-[10px] font-bold">
              {activeColumnFilters.length}
            </span>
          )}
        </Button>
        {/* Alternar vista: items (tarjetas) ↔ tabla */}
        <div role="group" aria-label="Cómo ver las filas" className="flex-shrink-0 inline-flex rounded-[var(--radius)] border border-[var(--color-border)] overflow-hidden">
          <button
            type="button"
            onClick={() => setViewMode('cards')}
            title="Vista de items"
            aria-label="Ver como fichas"
            aria-pressed={viewMode === 'cards'}
            className={`w-12 h-12 flex items-center justify-center text-sm ${viewMode === 'cards' ? 'bg-[var(--color-primary)] text-white' : 'bg-[var(--color-surface)] text-[var(--color-text-2)]'}`}
          >
            <LayoutGrid className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('table')}
            title="Vista de tabla"
            aria-label="Ver como tabla"
            aria-pressed={viewMode === 'table'}
            className={`w-12 h-12 flex items-center justify-center text-sm ${viewMode === 'table' ? 'bg-[var(--color-primary)] text-white' : 'bg-[var(--color-surface)] text-[var(--color-text-2)]'}`}
          >
            <List className="w-4 h-4" />
          </button>
        </div>
      </div>

      {scanHint && (
        <div role="status" className="flex items-center gap-2 p-2.5 rounded-[var(--radius-lg)] bg-amber-50 border border-amber-200 text-amber-800 text-xs">
          <ScanLine className="w-4 h-4 flex-shrink-0" />
          <span className="flex-1">Presiona el gatillo SCAN: el código leído se busca en esta tabla.</span>
          <button type="button" onClick={() => { setScanHint(false); setScanning(true) }}
            className="font-semibold underline flex-shrink-0 min-h-[40px] px-1">Usar cámara</button>
        </div>
      )}

      {scanMiss && scanMiss === filterText.trim() && (
        <div role="alert" className="flex items-center gap-2 p-2.5 rounded-[var(--radius-lg)] bg-amber-50 border border-amber-200 text-amber-800 text-xs">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span className="flex-1">El código <b className="font-mono">{scanMiss}</b> no está en esta tabla. Revisa que sea la tabla correcta.</span>
          <button type="button" onClick={() => setScanMiss(null)} aria-label="Cerrar aviso" className="flex-shrink-0 w-10 h-10 -m-2 flex items-center justify-center">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Marcar exige escanear o buscar antes */}
      {!searchActive && rows.length > 0 && !countClosed && (
        <p className="flex items-center gap-1.5 text-xs text-[var(--color-text-3)] px-1">
          <Lock className="w-3.5 h-3.5 flex-shrink-0" /> Para marcar un producto, escanéalo o búscalo primero.
        </p>
      )}

      {/* Panel de filtros: dónde buscar + un campo por cada columna (estilo Excel) */}
      {showColumnFilters && (
        <div className="p-3 rounded-[var(--radius-lg)] bg-[var(--color-bg)] border border-[var(--color-border)] space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[var(--color-text-2)] uppercase tracking-wide flex items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-[var(--color-primary)]" /> Filtros por columna
            </span>
            <div className="flex items-center gap-1">
              {(activeColumnFilters.length > 0 || filterCol >= 0) && (
                <button type="button" onClick={() => { clearAllColumnFilters(); setFilterCol(-1) }}
                  className="min-h-[40px] px-2 text-xs font-semibold text-[var(--color-primary)] hover:underline">
                  Limpiar todos
                </button>
              )}
              <button type="button" onClick={() => setShowColumnFilters(false)} aria-label="Cerrar filtros"
                className="w-10 h-10 rounded-full flex items-center justify-center text-[var(--color-text-3)] hover:text-[var(--color-text)] hover:bg-[var(--color-border)]">
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[var(--color-text-2)]">La búsqueda de arriba mira en</span>
            <select
              value={filterCol}
              onChange={(e) => setFilterCol(Number(e.target.value))}
              aria-label="Columna donde buscar"
              className="w-full min-h-11 rounded-[var(--radius)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30 focus:border-[var(--color-primary)]/50"
            >
              <option value={-1}>Todas las columnas</option>
              {headers.map((h, i) => (
                <option key={i} value={i}>{h || `Columna ${i + 1}`}</option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {headers.map((h, i) => (
              <label key={i} className="space-y-1 block">
                <span className="text-[11px] font-medium text-[var(--color-text-2)] truncate block">{h || `Columna ${i + 1}`}</span>
                <div className="relative">
                  <input
                    value={columnFilters[i] ?? ''}
                    onChange={(e) => setColumnFilter(i, e.target.value)}
                    placeholder="Filtrar…"
                    className={`block w-full rounded-[var(--radius)] border bg-[var(--color-surface)] px-2.5 py-2 pr-9 min-h-[40px] text-sm text-[var(--color-text)] placeholder:text-[var(--color-text-3)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30 ${
                      columnFilters[i] ? 'border-[var(--color-primary)]' : 'border-[var(--color-border)]'
                    }`}
                  />
                  {columnFilters[i] && (
                    <button onClick={() => setColumnFilter(i, '')} aria-label="Limpiar"
                      className="absolute right-1.5 inset-y-0 my-auto w-8 h-8 rounded-full flex items-center justify-center text-[var(--color-text-3)] hover:text-[var(--color-text)]">
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </label>
            ))}
          </div>
        </div>
      )}

      {/* Chips de filtros activos (toca la ✕ para quitarlo) */}
      {(activeColumnFilters.length > 0 || filterCol >= 0) && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {filterCol >= 0 && (
            <span className="inline-flex items-center gap-1 pl-2.5 rounded-full bg-[var(--color-primary-bg)] text-[var(--color-primary)] text-xs font-medium">
              <span>Buscando en <b>{headers[filterCol] || `Columna ${filterCol + 1}`}</b></span>
              <button type="button" onClick={() => setFilterCol(-1)} aria-label="Buscar en todas las columnas" className="w-8 h-8 flex items-center justify-center hover:opacity-70">
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          )}
          {activeColumnFilters.map((f) => (
            <span key={f.col}
              className="inline-flex items-center gap-1 pl-2.5 rounded-full bg-[var(--color-primary-bg)] text-[var(--color-primary)] text-xs font-medium">
              <span className="font-semibold">{headers[f.col] || `Col ${f.col + 1}`}:</span>
              <span className="max-w-[120px] truncate">{columnFilters[f.col]}</span>
              <button type="button" onClick={() => setColumnFilter(f.col, '')} aria-label="Quitar filtro" className="w-8 h-8 flex items-center justify-center hover:opacity-70">
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* ── Filtro aplicado: descargar o enviar SOLO estas filas ── */}
      {filterActions && filterSummary.length > 0 && (filterActions.onDownload || filterActions.onWhatsApp || filterActions.onEmail) && (
        <div className="rounded-[var(--radius)] border border-[var(--color-primary)]/30 bg-[var(--color-primary)]/5 p-2.5 space-y-2" role="region" aria-label="Acciones sobre lo filtrado">
          <p className="text-xs text-[var(--color-text-2)] flex items-start gap-1.5">
            <Filter className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
            <span className="min-w-0">
              <b className="text-[var(--color-text)]">Filtro aplicado · {filtered.length.toLocaleString('es-CO')} fila(s)</b>
              <span className="block truncate" title={filterSummary.join(' · ')}>{filterSummary.join(' · ')}</span>
            </span>
          </p>
          <div className="flex gap-2">
            {filterActions.onDownload && (
              <button type="button" onClick={filterActions.onDownload} disabled={filterActions.busy}
                className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-[var(--radius)] bg-[var(--color-primary)] text-white text-xs font-semibold disabled:opacity-50 active:scale-[0.99]">
                <Download className="w-4 h-4" aria-hidden="true" /> Descargar
              </button>
            )}
            {filterActions.onWhatsApp && (
              <button type="button" onClick={filterActions.onWhatsApp} disabled={filterActions.busy}
                className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-[var(--radius)] border border-[var(--color-border)] bg-[var(--color-surface)] text-xs font-semibold text-[var(--color-text)] disabled:opacity-50 active:scale-[0.99]">
                <MessageCircle className="w-4 h-4 text-[var(--color-wa)]" aria-hidden="true" /> WhatsApp
              </button>
            )}
            {filterActions.onEmail && (
              <button type="button" onClick={filterActions.onEmail} disabled={filterActions.busy}
                className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-[var(--radius)] border border-[var(--color-border)] bg-[var(--color-surface)] text-xs font-semibold text-[var(--color-text)] disabled:opacity-50 active:scale-[0.99]">
                <Mail className="w-4 h-4 text-sky-600" aria-hidden="true" /> Correo
              </button>
            )}
          </div>
        </div>
      )}

      {/* ── Filtrar por estado: una sola fila desplazable ── */}
      {(showStatus || (serverMarks && (pendingMarks > 0 || me))) && (
        <div className="ui-no-scrollbar ui-fade-x -mx-1.5 p-1.5 pr-6 flex items-center gap-1.5 overflow-x-auto" role="group" aria-label="Filtrar por estado">
          {serverMarks && pendingMarks > 0 && (
            <button type="button" onClick={requestSyncSoon}
              title="Marcas hechas sin conexión. Se envían solas al volver la señal; toca para reintentar."
              className="flex-shrink-0 whitespace-nowrap inline-flex items-center gap-1 min-h-[36px] px-3 rounded-full border text-xs font-semibold bg-amber-50 border-amber-300 text-amber-800">
              <RefreshCw className="w-3.5 h-3.5" /> {pendingMarks} sin enviar
            </button>
          )}
          {showStatus && ((pieces
            ? [
              ['all', `Todos (${rows.length})`, 'bg-[var(--color-surface)] text-[var(--color-text-2)] border-[var(--color-border)]'],
              ['pending', `Pendientes (${statusCounts.pending})`, COUNT_STYLE.pending.badge],
              ['complete', `Recibidos (${statusCounts.complete})`, COUNT_STYLE.complete.badge],
            ]
            : [
              ['all', `Todos (${rows.length})`, 'bg-[var(--color-surface)] text-[var(--color-text-2)] border-[var(--color-border)]'],
              ['pending', `Pendientes (${statusCounts.pending})`, COUNT_STYLE.pending.badge],
              ['partial', `Incompletos (${statusCounts.partial})`, COUNT_STYLE.partial.badge],
              ['over', `Sobrantes (${statusCounts.over})`, COUNT_STYLE.over.badge],
              ['complete', `Completos (${statusCounts.complete})`, COUNT_STYLE.complete.badge],
            ]) as Array<[StatusFilter, string, string]>).map(([key, label, cls]) => (
            <button key={key} type="button" onClick={() => setStatusFilter(key)}
              aria-pressed={statusFilter === key}
              className={`flex-shrink-0 whitespace-nowrap min-h-[36px] px-3 rounded-full border text-xs font-semibold transition-shadow ${cls} ${statusFilter === key ? 'ring-2 ring-[var(--color-primary)]/60' : 'opacity-80'}`}>
              {label}
            </button>
          ))}
          {serverMarks && me && (
            <button type="button" onClick={() => setStatusFilter(statusFilter === 'mine' ? 'all' : 'mine')}
              aria-pressed={statusFilter === 'mine'}
              className={`flex-shrink-0 whitespace-nowrap min-h-[36px] px-3 rounded-full border text-xs font-semibold bg-sky-50 border-sky-200 text-sky-700 ${statusFilter === 'mine' ? 'ring-2 ring-[var(--color-primary)]/60' : 'opacity-80'}`}>
              Marcados por mí ({mineCount})
            </button>
          )}
        </div>
      )}

      {/* ── Vista de ITEMS (tarjetas) — cada fila como una ficha de producto ── */}
      {viewMode === 'cards' ? (
        <div className="space-y-2">
          {totalFoundItems > 0 && (
            <div className="flex items-center justify-end px-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {pieces
                  ? `${totalFoundItems} producto(s) recibido(s) · ${totalFoundQty} pieza(s)`
                  : `${totalFoundItems} item(s) · ${totalFoundQty} encontrada(s)`}
              </span>
            </div>
          )}
          {visible.length === 0 ? (
            <div className="py-10 text-center text-sm text-[var(--color-text-3)]">Sin resultados.</div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 items-start">
              {visible.map((row, ri) => {
                const gIdx = indexOfRow(row)
                const isSel = selected.has(gIdx)
                const isMarked = isRowMarked(row, gIdx)
                // Título de la ficha: las dos columnas elegidas (código · descripción).
                const t = rowTitle(row, titleCol, titleDescCol)
                const descCol = titleDescCol
                const dup = sameCode.get(gIdx)
                const expected = expectedOf(row)
                const status = statusOf(row, gIdx)
                const tint = expected !== null ? COUNT_STYLE[status].row : ''
                return (
                  <div key={ri}
                    className={`rounded-[var(--radius-lg)] border p-3 transition-colors ${
                      tint ? tint
                        : isMarked ? 'bg-emerald-50/70 border-emerald-200'
                        : isSel ? 'bg-[var(--color-primary-bg)]/50 border-[var(--color-primary)]/40'
                        : 'bg-[var(--color-surface)] border-[var(--color-border)]'
                    }`}>
                    <div className="flex items-start gap-2.5">
                      {actions && (
                        <label className="-m-2.5 w-11 h-11 flex items-center justify-center flex-shrink-0 cursor-pointer">
                          <input type="checkbox" checked={isSel} onChange={() => toggleRow(gIdx)}
                            aria-label={`Seleccionar ${t.code || `fila ${gIdx + 1}`}`}
                            className="w-5 h-5 rounded border-[var(--color-border)] text-[var(--color-primary)] focus:ring-[var(--color-primary)]/30" />
                        </label>
                      )}
                      <div className="w-9 h-9 rounded-lg bg-[var(--color-primary-bg)] text-[var(--color-primary)] flex items-center justify-center flex-shrink-0">
                        <Package className="w-4.5 h-4.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className={`text-sm font-bold text-[var(--color-text)] break-words ${isMarked ? 'line-through decoration-emerald-400/60' : ''}`}>
                          {t.code || `Fila ${gIdx + 1}`}
                          {t.desc && <span className="text-[var(--color-text-2)]"> · {t.desc}</span>}
                        </p>
                        {dup && (
                          <p className="mt-1 flex items-center gap-1.5 flex-wrap">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-[10px] font-bold">
                              Misma {titleColName.toLowerCase()} · {dup.pos} de {dup.total}
                            </span>
                            <span className="text-[10px] text-[var(--color-text-3)]">Fila {gIdx + 1}</span>
                          </p>
                        )}
                        {/* Resto de campos como pares etiqueta: valor */}
                        <dl className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1">
                          {headers.map((h, ci) => {
                            if (ci === titleCol || ci === descCol) return null
                            const val = (row[ci] ?? '').trim()
                            if (!val) return null
                            return (
                              <div key={ci} className="flex gap-1.5 text-[11px] min-w-0">
                                <dt className="font-semibold text-[var(--color-text-3)] flex-shrink-0">{h || `Col ${ci + 1}`}:</dt>
                                <dd className="text-[var(--color-text)] truncate">{val}</dd>
                              </div>
                            )
                          })}
                        </dl>
                        {/* Auditoría: quién marcó y cuándo */}
                        {isMarked && markInfoOf(gIdx)?.receivedBy && (
                          <p className="mt-1.5 text-[10px] text-emerald-700">
                            ✓ Marcó {markInfoOf(gIdx)!.receivedBy}
                            {markInfoOf(gIdx)!.receivedAt && ` · ${new Date(markInfoOf(gIdx)!.receivedAt).toLocaleString('es-CO', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`}
                          </p>
                        )}
                      </div>
                      {/* Marcar como listo + contador de cantidad encontrada */}
                      <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
                        <button onClick={() => toggleMarkRow(row, gIdx)}
                          title={blockReason(gIdx) ?? (isMarked ? 'Quitar marca' : 'Marcar como encontrado')}
                          aria-disabled={blockReason(gIdx) !== null}
                          aria-label={isMarked ? `Quitar marca de ${t.code || `la fila ${gIdx + 1}`}` : `Marcar ${t.code || `la fila ${gIdx + 1}`} como encontrado`}
                          className={`w-12 h-12 md:w-10 md:h-10 rounded-full flex items-center justify-center transition-all touch-manipulation ${
                            isMarked ? 'bg-emerald-500 text-white shadow-md shadow-emerald-500/30'
                              : 'bg-[var(--color-bg)] text-[var(--color-text-3)] hover:bg-[var(--color-border)]'
                          } ${blockReason(gIdx) ? 'opacity-50' : ''}`}>
                          {blockReason(gIdx) && !isMarked ? <Lock className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
                        </button>
                        {expected !== null && (
                          <CountBadge marked={markedOf(row, gIdx)} expected={expected} status={status} />
                        )}
                        {pieces && isMarked && <PiecesBadge pieces={markedOf(row, gIdx)} />}
                      </div>
                    </div>
                    {/* Cantidad encontrada: fila propia para no apretar los datos */}
                    {isMarked && (
                      <div className="flex items-center justify-end gap-2 mt-2">
                        <span className="text-xs font-semibold text-emerald-800">Cantidad encontrada</span>
                        <div className="flex items-center gap-0.5 rounded-full border border-emerald-200 bg-emerald-50 p-0.5">
                            <button onClick={() => bumpQtyRow(row, gIdx, -1)}
                              aria-label="Menos cantidad"
                              className="w-9 h-9 touch-manipulation rounded-full flex items-center justify-center text-emerald-700 hover:bg-emerald-100 text-sm font-bold leading-none">
                              −
                            </button>
                            <input
                              type="number"
                              min={1}
                              value={rowQty(row, gIdx)}
                              onChange={(e) => setQtyRow(row, gIdx, Number(e.target.value))}
                              aria-label="Cantidad encontrada"
                              className="w-10 text-center bg-transparent text-sm font-bold text-emerald-800 focus:outline-none"
                            />
                            <button onClick={() => bumpQtyRow(row, gIdx, 1)}
                              aria-label="Más cantidad"
                              className="w-9 h-9 touch-manipulation rounded-full flex items-center justify-center text-emerald-700 hover:bg-emerald-100 text-sm font-bold leading-none">
                              +
                            </button>
                        </div>
                      </div>
                    )}
                    {/* Acciones por item */}
                    {actions && (
                      <div className="flex items-center gap-1.5 mt-2.5 pt-2.5 border-t border-[var(--color-border)]">
                        <button onClick={() => actions.onCreateRecord(row)} disabled={actions.busy}
                          className="flex-1 min-h-[40px] px-3 py-1.5 rounded-lg bg-[var(--color-primary)] text-white text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 hover:opacity-90 transition-opacity">
                          {actions.primaryLabel === 'Traer' ? <PackagePlus className="w-3.5 h-3.5" /> : <FilePlus className="w-3.5 h-3.5" />}
                          {actions.primaryLabel ?? 'Registro'}
                        </button>
                        {actions.primaryLabel !== 'Traer' && (
                          <button onClick={() => actions.onCreateProduct(row)} disabled={actions.busy}
                            className="flex-1 min-h-[40px] px-3 py-1.5 rounded-lg border border-[var(--color-primary)]/30 text-[var(--color-primary)] text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 hover:bg-[var(--color-primary-bg)] transition-colors">
                            <PackagePlus className="w-3.5 h-3.5" /> Producto
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {filtered.length > MAX_VISIBLE_ROWS && (
            <div className="px-4 py-2.5 bg-[var(--color-bg)] text-xs text-[var(--color-text-3)] text-center rounded-[var(--radius-lg)] border border-[var(--color-border)]">
              Mostrando los primeros {MAX_VISIBLE_ROWS} de {filtered.length} items. Usa el filtro para acotar.
            </div>
          )}
        </div>
      ) : (
      /* Tabla */
      <div className="border border-[var(--color-border)] rounded-[var(--radius-lg)] overflow-hidden bg-[var(--color-surface)] shadow-sm">
        <div className="flex items-center justify-between px-4 py-3 bg-[var(--color-bg)] border-b border-[var(--color-border)]">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-[var(--color-primary-bg)] text-[var(--color-primary)] flex items-center justify-center">
              <Table2 className="w-4 h-4" />
            </div>
            <div>
              <span className="text-sm font-bold text-[var(--color-text)]">{filtered.length}</span>
              <span className="text-xs text-[var(--color-text-3)]"> de {rows.length} filas</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {totalFoundItems > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full">
                <CheckCircle2 className="w-3.5 h-3.5" /> {totalFoundItems} · {totalFoundQty} encontrada(s)
              </span>
            )}
            <span className="text-xs text-[var(--color-text-3)] px-2.5 py-1 rounded-full bg-[var(--color-surface)] border border-[var(--color-border)] font-medium">
              {headers.length} columnas
            </span>
          </div>
        </div>
        {headers.length > 2 && (
          <p className="md:hidden flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] text-[var(--color-text-3)] bg-[var(--color-bg)] border-b border-[var(--color-border)]">
            <span aria-hidden="true">←</span> Desliza a los lados para ver las {headers.length} columnas <span aria-hidden="true">→</span>
          </p>
        )}
        <div className="overflow-auto max-h-[62vh] overscroll-contain">
          <table className="w-full text-sm border-collapse">
            <thead className="sticky top-0 z-10 bg-[var(--color-primary)] text-white shadow-[0_1px_0_var(--color-primary)]">
              <tr>
                {actions && (
                  <th className="w-14 min-w-14 px-1 py-1 text-center">
                    <label className="w-11 h-11 inline-flex items-center justify-center cursor-pointer" title="Seleccionar todas las visibles">
                    <input type="checkbox"
                      aria-label="Seleccionar todas las visibles"
                      className="w-5 h-5 rounded border-white/40 bg-white/10 text-emerald-400 focus:ring-emerald-400/50"
                      checked={visible.length > 0 && visible.every((r) => selected.has(indexOfRow(r)))}
                      onChange={(e) => {
                        setSelected((prev) => {
                          const next = new Set(prev)
                          if (e.target.checked) visible.forEach((r) => next.add(indexOfRow(r)))
                          else visible.forEach((r) => next.delete(indexOfRow(r)))
                          return next
                        })
                      }} />
                    </label>
                  </th>
                )}
                {/* Columna de "marcar" (producto cogido/listo) */}
                <th className="min-w-[5rem] px-1 py-1 text-center" title="Marcar como listo">
                  <CheckCircle2 className="w-4 h-4 mx-auto opacity-80" />
                </th>
                {headers.map((h, i) => (
                  <th key={i} className="text-left font-semibold px-3.5 py-3 whitespace-nowrap border-r border-white/15 last:border-r-0 tracking-wide text-[13px]">
                    {h || `Columna ${i + 1}`}
                  </th>
                ))}
                {actions && <th className="px-3.5 py-3 text-left font-semibold whitespace-nowrap tracking-wide text-[13px]">Acciones</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((row, ri) => {
                const gIdx = indexOfRow(row)
                const isSel = selected.has(gIdx)
                const isMarked = isRowMarked(row, gIdx)
                const expected = expectedOf(row)
                const status = statusOf(row, gIdx)
                const tint = expected !== null && (status === 'partial' || status === 'over')
                  ? (status === 'partial' ? 'bg-amber-50/80' : 'bg-red-50/80') : ''
                // La fila marcada se pinta de verde (producto cogido); la seleccionada, de azul tenue.
                const rowClass = tint
                  ? tint
                  : isMarked
                  ? 'bg-emerald-50/70'
                  : isSel
                    ? 'bg-[var(--color-primary-bg)]/60'
                    : ri % 2 === 0 ? 'bg-[var(--color-surface)]' : 'bg-[var(--color-bg)]/40'
                return (
                  <tr key={ri} className={`${rowClass} border-b border-[var(--color-border)] last:border-b-0 hover:bg-[var(--color-primary-bg)]/30 transition-colors`}>
                    {actions && (
                      <td className="w-14 min-w-14 px-1 py-1 text-center border-r border-[var(--color-border)]">
                        <label className="w-11 h-11 inline-flex items-center justify-center cursor-pointer">
                        <input type="checkbox" checked={isSel} onChange={() => toggleRow(gIdx)}
                          aria-label={`Seleccionar fila ${gIdx + 1}`}
                          className="w-5 h-5 rounded border-[var(--color-border)] text-[var(--color-primary)] focus:ring-[var(--color-primary)]/30" />
                        </label>
                      </td>
                    )}
                    {/* Botón de marcar + cantidad encontrada */}
                    <td className="min-w-[5rem] px-1 py-1.5 text-center border-r border-[var(--color-border)]">
                      <div className="flex flex-col items-center gap-1.5">
                        <button onClick={() => toggleMarkRow(row, gIdx)}
                          title={blockReason(gIdx) ?? (isMarked ? 'Quitar marca' : 'Marcar como encontrado')}
                          aria-label={isMarked ? `Quitar marca de la fila ${gIdx + 1}` : `Marcar fila ${gIdx + 1} como encontrada`}
                          aria-disabled={blockReason(gIdx) !== null}
                          className={`w-11 h-11 rounded-full flex items-center justify-center transition-all touch-manipulation ${
                            isMarked
                              ? 'bg-emerald-500 text-white shadow-md shadow-emerald-500/30'
                              : 'bg-[var(--color-bg)] text-[var(--color-text-3)] hover:bg-[var(--color-border)] hover:text-[var(--color-text)]'
                          } ${blockReason(gIdx) ? 'opacity-50' : ''}`}>
                          {blockReason(gIdx) && !isMarked ? <Lock className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-4 h-4" />}
                        </button>
                        {sameCode.get(gIdx) && (
                          <span title={`Misma ${titleColName.toLowerCase()}: ${sameCode.get(gIdx)!.pos} de ${sameCode.get(gIdx)!.total}`}
                            className="px-1.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-[9px] font-bold whitespace-nowrap">
                            {sameCode.get(gIdx)!.pos}/{sameCode.get(gIdx)!.total}
                          </span>
                        )}
                        {expected !== null && (
                          <CountBadge marked={markedOf(row, gIdx)} expected={expected} status={status} />
                        )}
                        {pieces && isMarked && <PiecesBadge pieces={markedOf(row, gIdx)} />}
                        {isMarked && (
                          <div className="flex items-center gap-0.5">
                            <button onClick={() => bumpQtyRow(row, gIdx, -1)} aria-label="Menos"
                              className="w-8 h-8 rounded-full flex items-center justify-center text-emerald-700 hover:bg-emerald-100 text-sm font-bold leading-none touch-manipulation">−</button>
                            <span className="min-w-6 text-center text-[11px] font-bold text-emerald-800">{rowQty(row, gIdx)}</span>
                            <button onClick={() => bumpQtyRow(row, gIdx, 1)} aria-label="Más"
                              className="w-8 h-8 rounded-full flex items-center justify-center text-emerald-700 hover:bg-emerald-100 text-sm font-bold leading-none touch-manipulation">+</button>
                          </div>
                        )}
                        {isMarked && markInfoOf(gIdx)?.receivedBy && (
                          <span className="max-w-[5.5rem] truncate text-[9px] text-emerald-700"
                            title={`Marcó ${markInfoOf(gIdx)!.receivedBy}${markInfoOf(gIdx)!.receivedAt ? ` · ${new Date(markInfoOf(gIdx)!.receivedAt).toLocaleString('es-CO')}` : ''}`}>
                            {markInfoOf(gIdx)!.receivedBy}
                          </span>
                        )}
                      </div>
                    </td>
                    {headers.map((_, ci) => (
                      <td key={ci} className={`px-3.5 py-2.5 whitespace-nowrap border-r border-[var(--color-border)] last:border-r-0 text-[var(--color-text)] ${isMarked ? 'text-emerald-900/80 line-through decoration-emerald-400/50' : ''}`}>
                        <span className="text-[13px] leading-tight">{row[ci] ?? ''}</span>
                      </td>
                    ))}
                    {actions && (
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <button onClick={() => actions.onCreateRecord(row)} disabled={actions.busy}
                            title={actions.primaryLabel === 'Traer' ? 'Traer esta fila al registro' : 'Crear un registro nuevo con esta fila'}
                            className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[var(--color-primary)] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 hover:opacity-90 transition-opacity shadow-sm">
                            {actions.primaryLabel === 'Traer' ? <PackagePlus className="w-3 h-3" /> : <FilePlus className="w-3 h-3" />}
                            {actions.primaryLabel ?? 'Registro'}
                          </button>
                          {actions.primaryLabel !== 'Traer' && (
                            <button onClick={() => actions.onCreateProduct(row)} disabled={actions.busy}
                              title="Crear un producto con esta fila"
                              className="min-h-[40px] px-3 py-1.5 rounded-lg border border-[var(--color-primary)]/30 text-[var(--color-primary)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 hover:bg-[var(--color-primary-bg)] transition-colors">
                              <PackagePlus className="w-3 h-3" /> Producto
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {filtered.length > MAX_VISIBLE_ROWS && (
          <div className="px-4 py-2.5 bg-[var(--color-bg)] text-xs text-[var(--color-text-3)] text-center border-t border-[var(--color-border)]">
            Mostrando las primeras {MAX_VISIBLE_ROWS} de {filtered.length} filas. Usa el filtro para acotar.
          </div>
        )}
      </div>
      )}
    </div>
  )
}

/**
 * Modal para subir un documento (CSV/XLSX/PDF) con una tabla, previsualizarlo
 * con filtro por columna, crear un Google Sheet filtrable y gestionar
 * (listar / verificar en la app / eliminar) las hojas creadas por la empresa.
 */
export function SheetsModal({ open, onClose, targetTrackingCode, onBrought, initialFilter, initialSheetId, asPage = false }: SheetsModalProps) {
  const navigate = useNavigate()
  const titleId = useId()
  // Si no viene companyId (p. ej. abriendo la app directamente para probar),
  // usamos 'demo' para que las tablas locales tengan dónde agruparse.
  const companyId = getCompanyId() || 'demo'
  // Permisos de la base de datos (DATA): subir documentos y descargar/enviar son cosas distintas.
  const { dataImport, dataExport, dataWhatsapp, emailAllowed } = useTracerFeatures()
  // "Enviar por correo": permiso de descargar documentos + envío por correo del cargo.
  const canSendEmail = dataExport && emailAllowed
  // "Enviar por WhatsApp" necesita ambos permisos y que el servidor tenga la ruta nueva.
  const waFileSupport = useWhatsAppFileSupport(dataExport && dataWhatsapp)
  const canSendWa = dataExport && dataWhatsapp && waFileSupport !== false
  const [waExport, setWaExport] = useState<{ prep: ExportPrep; sheetName: string; modeLabel: string } | null>(null)

  const [file, setFile] = useState<File | null>(null)
  const [sheetName, setSheetName] = useState('')
  const [preview, setPreview] = useState<ParsedTable | null>(null)
  const [parsing, setParsing] = useState(false)
  const [creating, setCreating] = useState(false)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  // Destino del documento: tabla nueva o agregar sus filas a una existente.
  const [importMode, setImportMode] = useState<'new' | 'append'>('new')
  const [appendTargetId, setAppendTargetId] = useState('')
  const [appendSkipDup, setAppendSkipDup] = useState(true)
  const [appendAddCols, setAppendAddCols] = useState(true)
  const [appending, setAppending] = useState(false)
  // Columnas del documento que el usuario quitó (vacío = importar todas).
  const [excludedCols, setExcludedCols] = useState<Set<number>>(() => new Set())
  // Posición de las columnas (índices del documento); null = orden original.
  const [colOrder, setColOrder] = useState<number[] | null>(null)
  const order = useMemo(() => colOrder ?? (preview ? preview.headers.map((_, i) => i) : []), [colOrder, preview])
  const keptCols = useMemo(() => order.filter((i) => !excludedCols.has(i)), [order, excludedCols])
  // Tabla tal como se va a guardar: solo las columnas elegidas.
  const picked = useMemo(() => (preview ? pickColumns(preview, keptCols) : null), [preview, keptCols])
  // Se envía al servidor solo si el usuario quitó alguna columna.
  const columnsBody = excludedCols.size > 0 || keptCols.some((c, i) => c !== i) ? { columns: keptCols } : {}

  // Listado de sheets existentes
  const [sheets, setSheets] = useState<CompanySheet[]>([])
  const [loadingList, setLoadingList] = useState(false)
  // La última carga del listado falló (solo para mostrarlo; los datos no cambian).
  const [listFailed, setListFailed] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  // Búsqueda dentro del listado de tablas (por nombre de tabla o archivo origen).
  const [sheetSearch, setSheetSearch] = useState('')

  // Visor de una hoja importada (verificación dentro de la app)
  const [viewing, setViewing] = useState<SheetData | null>(null)
  // Filtro con el que se abre el visor (p. ej. desde el buscador de la DATA principal).
  const [viewFilter, setViewFilter] = useState<string | undefined>(undefined)
  const [loadingView, setLoadingView] = useState(false)

  // ── DATA principal de la empresa (tabla donde se busca por defecto) ──
  const [primarySheetId, setPrimarySheetIdState] = useState<string | undefined>(
    () => getPrimarySheetId(companyId),
  )
  // Al abrir, trae los ajustes de la empresa: en un dispositivo nuevo (o tras
  // borrar datos) la DATA principal llega del servidor después del montaje.
  useEffect(() => {
    let alive = true
    void hydrateDbSettings(companyId).then(() => { if (alive) setPrimarySheetIdState(getPrimarySheetId(companyId)) })
    return () => { alive = false }
  }, [companyId])
  // Recepción activa: las marcas y descargas usan su conteo.
  const scope = useActiveScope(companyId)

  // Marca/desmarca una tabla como la DATA principal de la empresa.
  const togglePrimarySheet = (sheet: CompanySheet) => {
    const next = primarySheetId === sheet.id ? undefined : sheet.id
    setPrimarySheet(companyId, next, next ? sheet.sheetName : undefined)
    setPrimarySheetIdState(next)
    setSuccess(next ? `✓ "${sheet.sheetName}" marcada como DATA principal.` : 'Se quitó la DATA principal.')
  }

  // ── Modal de CONFIGURACIÓN DE COLUMNAS de una tabla (global, por tabla) ──
  // Permite elegir qué columnas (código/descripción/adicionales) se traerán cada
  // vez que se agregue un producto/item de ESA tabla a un registro. Se abre desde
  // la tarjeta de la tabla sin necesidad de abrir el visor completo.
  const [colCfg, setColCfg] = useState<{
    sheet: CompanySheet
    headers: string[]
    codeCol: number
    descCol: number
    extraCols: number[]
    expectedCol: number
    qtyMode: QtyMode
    loading: boolean
  } | null>(null)
  // Sube cuando cambian las columnas guardadas (para que el visor y el buscador se actualicen).
  const [colsVersion, setColsVersion] = useState(0)

  // Abre el modal de columnas para una tabla: carga sus encabezados y la
  // configuración guardada (o la adivina por el nombre de la columna).
  const openColumnConfig = async (sheet: CompanySheet) => {
    setColCfg({ sheet, headers: [], codeCol: 0, descCol: -1, extraCols: [], expectedCol: -1, qtyMode: 'pieces', loading: true })
    let headers: string[] = []
    const local = getLocalTable(companyId, sheet.id)
    if (local) {
      headers = local.headers
    } else {
      try {
        const data = await apiRequest<SheetData>(`/sheets/${encodeURIComponent(sheet.id)}?companyId=${encodeURIComponent(companyId)}`)
        headers = data.headers ?? []
      } catch { headers = sheet.columns ?? [] }
    }
    const saved = getSheetColumns(companyId, sheet.id)
    const numCols = headers.length
    let codeCol = saved.codeColumn
    let descCol = saved.descColumn
    let extraCols = saved.extraColumns.filter((c) => c >= 0 && c < numCols)
    const configured = hasSheetColumns(companyId, sheet.id) || extraCols.length > 0 || descCol >= 0 || codeCol > 0
    if (!configured || codeCol < 0 || codeCol >= numCols) {
      const hs = headers.map((h) => (h || '').toLowerCase())
      const gc = hs.findIndex((h) => /sku|c[oó]digo|code|ref|producto/.test(h))
      const gd = hs.findIndex((h) => /descrip|[ií]tem|detalle|nombre|art[ií]culo/.test(h))
      codeCol = gc >= 0 ? gc : 0
      descCol = gd >= 0 ? gd : -1
      extraCols = []
    }
    let expectedCol = typeof saved.expectedColumn === 'number' && saved.expectedColumn < numCols ? saved.expectedColumn : -1
    if (expectedCol < 0 && !configured) {
      // Sugerencia por nombre de columna (se puede cambiar antes de guardar).
      const ge = headers.findIndex((h) => /cant|qty|esperad|unidades|stock/i.test(h || ''))
      expectedCol = ge >= 0 && ge !== codeCol ? ge : -1
    }
    setColCfg({ sheet, headers, codeCol, descCol, extraCols, expectedCol, qtyMode: effectiveQtyMode(saved.qtyMode), loading: false })
  }

  // Guarda la configuración de columnas de la tabla (global, se aplica siempre).
  const saveColumnConfig = () => {
    if (!colCfg) return
    setSheetColumns(companyId, colCfg.sheet.id, {
      codeColumn: colCfg.codeCol,
      descColumn: colCfg.descCol,
      extraColumns: colCfg.extraCols,
      expectedColumn: colCfg.expectedCol,
      qtyMode: colCfg.qtyMode,
    })
    setColsVersion((v) => v + 1)
    setSuccess(`✓ Columnas de "${colCfg.sheet.sheetName}" guardadas. Se aplicarán al traer productos.`)
    setColCfg(null)
  }

  // Edición de filas dentro del visor
  const [editing, setEditing] = useState(false)
  const [editRows, setEditRows] = useState<string[][]>([])
  const [savingEdit, setSavingEdit] = useState(false)

  // ── Traer productos del documento a los registros ──
  // Mapeo de columnas: qué columna es el código/nombre y cuál la descripción.
  const [codeCol, setCodeCol] = useState(0)
  const [descCol, setDescCol] = useState(-1)
  // Columnas EXTRA (pueden ser varias) que se añaden a la info del producto.
  const [extraCols, setExtraCols] = useState<number[]>([])
  const [bringingBusy, setBringingBusy] = useState(false)
  // Modal de destino: filas a volcar + a qué operación.
  const [bringRows, setBringRows] = useState<string[][] | null>(null)
  const [existingOps, setExistingOps] = useState<Operation[]>([])
  const [bringType, setBringType] = useState<string>('PRODUCTOS_ENTRANTES')
  // Tipos de operación configurados por la empresa (select al crear un registro nuevo).
  const [opTypes, setOpTypes] = useState<Array<{ id: string; label: string }>>([
    { id: 'PRODUCTOS_ENTRANTES', label: 'Operación Entrante' },
    { id: 'PRODUCTOS_SALIENTES', label: 'Operación Saliente' },
  ])
  // Carga los tipos de la empresa al montar.
  useEffect(() => {
    if (!companyId) return
    void apiRequest<{ all: Array<{ id: string; label: string }> }>(
      `/settings/operation-types?companyId=${encodeURIComponent(companyId)}`,
    ).then((r) => {
      if (r.all?.length) {
        setOpTypes(r.all)
        setBringType(r.all[0].id)
      }
    }).catch(() => { /* usa tipos por defecto */ })
  }, [companyId])
  // Placa opcional al crear un registro nuevo desde el documento.
  const [bringPlate, setBringPlate] = useState('')
  // Modal de selección de columnas adicionales (mobile-friendly)
  const [extraColsModalOpen, setExtraColsModalOpen] = useState(false)
  // Pestaña de la vista principal: tus tablas o importar un documento.
  const [listTab, setListTab] = useState<'tablas' | 'importar'>('tablas')
  // Confirmaciones (eliminar tabla) como hoja inferior en vez de window.confirm.
  const [confirmUi, askConfirm] = useConfirm()
  // Al elegir un archivo se pasa a la pestaña de importar (para revisarlo).
  useEffect(() => { if (preview || parsing) setListTab('importar') }, [preview, parsing])

  /**
   * Resumen legible de las columnas GUARDADAS de una tabla (código, descripción,
   * adicionales, cantidad esperada). Sin configuración guardada se avisa en rojo.
   */
  const columnSummary = (s: CompanySheet): { ok: boolean; text: string; short: string } => {
    if (!hasSheetColumns(companyId, s.id)) {
      return { ok: false, text: 'Columnas sin configurar: el escáner puede no encontrar los códigos. Toca "Configurar columnas".', short: 'Columnas sin configurar' }
    }
    const c = getSheetColumns(companyId, s.id)
    const name = (i: number) => s.columns[i] || `Columna ${i + 1}`
    const code = `Código: ${name(c.codeColumn)}`
    const desc = c.descColumn >= 0 ? `Descripción: ${name(c.descColumn)}` : 'Sin descripción'
    const extra = c.extraColumns.length ? `+${c.extraColumns.length} adicional(es)` : ''
    const exp = effectiveQtyMode(c.qtyMode) === 'pieces'
      ? 'Cantidad: piezas'
      : typeof c.expectedColumn === 'number' && c.expectedColumn >= 0 ? `Esperada: ${name(c.expectedColumn)}` : 'Unidades sin columna esperada'
    const parts = [code, desc, extra, exp].filter(Boolean)
    return { ok: true, text: parts.join(' · '), short: parts.slice(0, 2).join(' · ') }
  }

  // true SOLO cuando el usuario cambia una columna. Antes se guardaba en cada
  // cambio de estado, incluso al ABRIR una tabla: en ese primer render el estado
  // aún tenía las columnas de la tabla anterior (o 0/−1) y se escribían sobre
  // la configuración de la tabla recién abierta → "se desconfiguraba".
  const colsDirtyRef = useRef(false)

  const handleCodeColChange = (col: number) => {
    colsDirtyRef.current = true
    setCodeCol(col)
    setExtraCols((prev) => prev.filter((c) => c !== col))
  }

  const handleDescColChange = (col: number) => {
    colsDirtyRef.current = true
    setDescCol(col)
    if (col >= 0) setExtraCols((prev) => prev.filter((c) => c !== col))
  }

  const handleExtraColsChange = (cols: number[] | ((prev: number[]) => number[])) => {
    colsDirtyRef.current = true
    setExtraCols(cols)
  }

  // Al abrir el visor: carga la configuración de columnas GUARDADA PARA ESA
  // TABLA (cada tabla tiene su propia selección). Si no hay o los índices no son
  // válidos, adivina por el nombre del encabezado.
  useEffect(() => {
    if (!viewing) return
    colsDirtyRef.current = false // cargar NO es un cambio del usuario: no se guarda
    const numCols = viewing.headers.length
    // Configuración de columnas propia de esta tabla.
    const cols = companyId ? getSheetColumns(companyId, viewing.id) : null
    if (cols &&
      cols.codeColumn >= 0 && cols.codeColumn < numCols &&
      cols.descColumn >= -1 && cols.descColumn < numCols &&
      Array.isArray(cols.extraColumns) && cols.extraColumns.every((c) => c >= 0 && c < numCols)) {
      // Guardada (aunque sea código=columna 1 y sin descripción) → se respeta.
      // Antes "código en la 1.ª columna y sin descripción" se tomaba como "sin
      // configurar" y se reemplazaba por una adivinanza.
      if (hasSheetColumns(companyId, viewing.id) || cols.extraColumns.length > 0 || cols.descColumn >= 0 || cols.codeColumn > 0) {
        setCodeCol(cols.codeColumn)
        setDescCol(cols.descColumn)
        setExtraCols(cols.extraColumns.filter((c) => c !== cols.codeColumn && c !== cols.descColumn))
        return
      }
    }
    const hs = viewing.headers.map((h) => (h || '').toLowerCase())
    const guessCode = hs.findIndex((h) => /sku|c[oó]digo|code|ref|producto/.test(h))
    const guessDesc = hs.findIndex((h) => /descrip|[ií]tem|detalle|nombre|art[ií]culo/.test(h))
    setCodeCol(guessCode >= 0 ? guessCode : 0)
    setDescCol(guessDesc >= 0 ? guessDesc : -1)
    setExtraCols([])
  }, [viewing, companyId])

  // Persistir la selección de columnas PARA ESTA TABLA solo cuando el usuario
  // la cambió (no al abrirla ni al refrescar sus filas).
  useEffect(() => {
    if (!viewing || !companyId || !colsDirtyRef.current) return
    colsDirtyRef.current = false
    setSheetColumns(companyId, viewing.id, { codeColumn: codeCol, descColumn: descCol, extraColumns: extraCols })
  }, [codeCol, descCol, extraCols, viewing, companyId])

  /**
   * Construye {productCode, descripcion} desde una fila usando el mapeo actual.
   * La descripción incluye la columna de descripción + todas las columnas extra
   * seleccionadas, con el formato "Encabezado: valor" separadas por " · ".
   */
  const rowToProduct = (row: string[]): { productCode: string; descripcion?: string } => {
    const headers = viewing?.headers ?? []
    const code = (row[codeCol] ?? '').trim()
    const parts: string[] = []
    if (descCol >= 0 && (row[descCol] ?? '').trim()) {
      parts.push((row[descCol] ?? '').trim())
    }
    for (const c of extraCols) {
      const val = (row[c] ?? '').trim()
      if (!val) continue
      const h = (headers[c] ?? `Columna ${c + 1}`).trim()
      parts.push(`${h}: ${val}`)
    }
    const descripcion = parts.join(' · ') || undefined
    const productCode = code || descripcion || 'PRODUCTO'
    return { productCode, descripcion }
  }

  /** Agrega un producto (grupo) a una operación existente vía linea-blanca. */
  const addProductToOperation = async (trackingCode: string, row: string[]) => {
    const { productCode, descripcion } = rowToProduct(row)
    await apiRequest(`/operations/${encodeURIComponent(trackingCode)}/linea-blanca`, {
      method: 'POST',
      // Varias filas de la MISMA orden: cada una entra como producto propio.
      body: { productCode, labelData: descripcion ? { descripcion } : undefined, allowSameCode: true },
    })
  }

  /** Crea una operación nueva (opcionalmente con placa) y devuelve su trackingCode. */
  const createOperation = async (operationType: string, vehiclePlate?: string): Promise<string> => {
    const op = await apiRequest<Operation>('/operations', {
      method: 'POST',
      body: {
        operationType,
        operatorName: getOperatorName() || 'Operador',
        companyId: getCompanyId() || undefined,
        ...(vehiclePlate?.trim() ? { vehiclePlate: vehiclePlate.trim().toUpperCase() } : {}),
      },
    })
    return op.trackingCode
  }

  /** Carga las operaciones en proceso para elegir destino en "crear producto". */
  const loadExistingOps = async () => {
    try {
      const res = await apiRequest<{ operations: Operation[] }>(
        `/operations/search-for-link?${new URLSearchParams(companyId ? { companyId } : {}).toString()}`,
      )
      setExistingOps(res.operations ?? [])
    } catch { setExistingOps([]) }
  }

  // Agrega filas directamente a la operación destino (modo "traer al registro actual").
  const bringRowsToTarget = async (rows: string[][]) => {
    if (!targetTrackingCode) return
    setBringingBusy(true); setError(null)
    try {
      for (const row of rows) await addProductToOperation(targetTrackingCode, row)
      setSuccess(`✓ ${rows.length} producto(s) traído(s) al registro.`)
      onBrought?.()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron traer los productos.')
    } finally { setBringingBusy(false) }
  }

  // Acción primaria por fila. En modo target: agrega a la operación actual.
  // Si no: abre el selector de destino (crear nuevo o agregar a existente).
  const handleCreateRecordFromRow = async (row: string[]) => {
    if (targetTrackingCode) { await bringRowsToTarget([row]); return }
    setBringRows([row]); setBringType(opTypes[0]?.id ?? 'PRODUCTOS_ENTRANTES'); setBringPlate('')
    void loadExistingOps()
  }

  const handleCreateProductFromRow = async (row: string[]) => {
    if (targetTrackingCode) { await bringRowsToTarget([row]); return }
    setBringRows([row]); setBringType(opTypes[0]?.id ?? 'PRODUCTOS_ENTRANTES'); setBringPlate('')
    void loadExistingOps()
  }

  // Traer VARIAS filas seleccionadas.
  const handleBringToRecord = async (rows: string[][]) => {
    if (targetTrackingCode) { await bringRowsToTarget(rows); return }
    setBringRows(rows); setBringType(opTypes[0]?.id ?? 'PRODUCTOS_ENTRANTES'); setBringPlate('')
    void loadExistingOps()
  }

  // Confirma el destino: crea la operación (o usa una existente), agrega los
  // productos (grupos) con la info de las filas y navega al registro.
  const confirmBring = async (target: 'new' | string) => {
    if (!bringRows || bringRows.length === 0) return
    setBringingBusy(true)
    setError(null)
    try {
      const trackingCode = target === 'new' ? await createOperation(bringType, bringPlate) : target
      for (const row of bringRows) {
        await addProductToOperation(trackingCode, row)
      }
      setBringRows(null)
      onClose()
      navigate(`/wizard/${trackingCode}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron crear los productos.')
    } finally {
      setBringingBusy(false)
    }
  }

  // Evita auto-abrir la tabla fijada más de una vez por apertura del modal.
  const autoOpenedRef = useRef(false)

  // Cargar listado al abrir
  useEffect(() => {
    if (!open || !companyId) return
    void loadSheets()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, companyId])

  // Al cerrar el modal, resetea la bandera de auto-apertura.
  useEffect(() => { if (!open) autoOpenedRef.current = false }, [open])

  const loadSheets = async () => {
    setLoadingList(true)
    const local = listLocalTables(companyId)
    try {
      const res = await apiRequest<{ sheets: CompanySheet[] }>(`/sheets?companyId=${encodeURIComponent(companyId)}`)
      // Combinar tablas del backend con las locales (demo), sin duplicar ids
      const ids = new Set((res.sheets ?? []).map((s) => s.id))
      const merged = [...(res.sheets ?? []), ...local.filter((l) => !ids.has(l.id))]
      setSheets(merged)
      setListFailed(false)
      // Si el registro tiene una DATA fijada, entra directo a su visor.
      if (initialSheetId && !autoOpenedRef.current && !viewing) {
        const target = merged.find((s) => s.id === initialSheetId)
        if (target) { autoOpenedRef.current = true; void handleView(target) }
      }
    } catch {
      // Sin backend: mostrar solo las locales para poder probar
      setSheets(local)
      setListFailed(true)
    } finally { setLoadingList(false) }
  }

  const importInputRef = useRef<HTMLInputElement | null>(null)
  const importBarRef = useBottomBarRef()
  const editBarRef = useBottomBarRef()

  const resetUpload = () => {
    setFile(null); setPreview(null); setSheetName(''); setError(null)
    setImportMode('new'); setAppendTargetId(''); setExcludedCols(new Set()); setColOrder(null)
  }

  // Agrega las filas del documento a una tabla existente. Las columnas se
  // emparejan por NOMBRE; las filas nuevas van al final (no cambian las marcas).
  const handleAppend = async () => {
    if (!preview || !picked) return
    const target = sheets.find((s) => s.id === appendTargetId)
    if (!target) { setError('Elige la tabla a la que agregar los datos.'); return }
    if (!companyId) { setError('No se encontró el ID de empresa.'); return }
    const codeColumn = getSheetColumns(companyId, target.id).codeColumn
    const opts = { codeColumn, skipDuplicates: appendSkipDup, addNewColumns: appendAddCols }
    const summary = (r: { added: number; skippedDuplicates: number; skippedEmpty: number; newColumns: string[]; ignoredColumns: string[] }) => [
      `✓ ${r.added} fila(s) agregada(s) a "${target.sheetName}"`,
      r.skippedDuplicates ? `${r.skippedDuplicates} repetida(s) omitida(s)` : '',
      r.skippedEmpty ? `${r.skippedEmpty} vacía(s) omitida(s)` : '',
      r.newColumns.length ? `columnas nuevas: ${r.newColumns.join(', ')}` : '',
      r.ignoredColumns.length ? `columnas no agregadas: ${r.ignoredColumns.join(', ')}` : '',
    ].filter(Boolean).join(' · ')
    setAppending(true); setError(null); setSuccess(null)
    try {
      const local = getLocalTable(companyId, target.id)
      if (local) {
        // Tabla guardada solo en este dispositivo.
        const r = appendRows(local.headers, local.rows, picked.headers, picked.rows, opts)
        if (r.added === 0) { setError('No se agregó ninguna fila: todas estaban vacías o sus códigos ya existen en la tabla.'); return }
        if (!updateLocalTableRows(companyId, target.id, r.rows, r.headers)) { setError('No se pudo guardar en este dispositivo.'); return }
        setSheets((prev) => prev.map((s) => (s.id === target.id ? { ...s, rowCount: r.rows.length, columns: r.headers } : s)))
        setSuccess(summary(r))
      } else {
        const r = await apiRequest<{
          added: number; skippedDuplicates: number; skippedEmpty: number; newColumns: string[]; ignoredColumns: string[]
          headers: string[]; rowCount: number; syncPending?: boolean
        }>(`/sheets/${encodeURIComponent(target.id)}/append`, {
          method: 'POST',
          body: { companyId, headers: picked.headers, rows: picked.rows, ...opts },
        })
        setSheets((prev) => prev.map((s) => (s.id === target.id
          ? { ...s, rowCount: r.rowCount, columns: r.headers, syncPending: r.syncPending } : s)))
        // La copia sin conexión de esa tabla se actualiza con las filas nuevas.
        void warmSheetCache(target.id, companyId, { force: true }).catch(() => undefined)
        setSuccess(summary(r) + (r.syncPending ? ' · Google Sheets se actualizará luego' : ''))
      }
      resetUpload()
      setListTab('tablas')
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'No se pudieron agregar los datos a la tabla.')
    } finally {
      setAppending(false)
    }
  }

  // "Agregar Excel a esta tabla" desde el menú ⋮: elige el archivo, lo lee y
  // abre la revisión ya apuntando a ESA tabla (modo "Agregar a una existente").
  const appendFileRef = useRef<HTMLInputElement | null>(null)
  const appendPickTargetRef = useRef<string>('')
  const pickFileToAppend = (sheetId: string) => {
    appendPickTargetRef.current = sheetId
    appendFileRef.current?.click()
  }
  const onAppendFilePicked = async (f: File | null) => {
    const target = appendPickTargetRef.current
    if (!f || !target) return
    setImportMode('append')
    setAppendTargetId(target)
    setListTab('importar')
    await handleFile(f)
  }

  const handleFile = async (f: File | null) => {
    setError(null); setSuccess(null); setPreview(null); setExcludedCols(new Set()); setColOrder(null)
    if (!f) { setFile(null); return }
    setFile(f)
    setSheetName(f.name.replace(/\.[^.]+$/, ''))
    setParsing(true)
    try {
      const base64 = await fileToBase64(f)
      const table = await apiRequest<ParsedTable>('/sheets/preview', {
        method: 'POST',
        body: { fileName: f.name, mimeType: f.type, base64 },
      })
      setPreview(table)
    } catch (err) {
      // Sin backend: parsear en el navegador (CSV/XLSX con SheetJS, PDF con pdfjs)
      try {
        const table = isPdf(f.name, f.type) ? await parsePdfLocally(f) : await parseFileLocally(f)
        if (table.headers.length > 0 || table.rows.length > 0) {
          setPreview(table)
          return
        }
        setError('No se encontró ninguna tabla en el documento.')
        return
      } catch (localErr) {
        setError(localErr instanceof Error ? localErr.message : (err instanceof Error ? err.message : 'No se pudo leer el documento.'))
      }
    } finally {
      setParsing(false)
    }
  }

  const handleCreate = async () => {
    if (!file || !preview) return
    if (!companyId) { setError('No se encontró el ID de empresa.'); return }
    setCreating(true); setError(null); setSuccess(null)
    try {
      const base64 = await fileToBase64(file)
      const res = await apiRequest<{ message: string; sheet: CompanySheet }>('/sheets', {
        method: 'POST',
        body: { companyId, fileName: file.name, mimeType: file.type, base64, sheetName: sheetName.trim(), ...columnsBody },
      })
      setSuccess(`✓ Hoja "${res.sheet.sheetName}" creada con ${res.sheet.rowCount} fila(s).`)
      setSheets((prev) => [res.sheet, ...prev])
      resetUpload()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la hoja.')
    } finally {
      setCreating(false)
    }
  }

  // Importa la tabla SOLO a la app (sin crear Google Sheet)
  const handleImport = async () => {
    if (!file || !preview) return
    if (!companyId) { setError('No se encontró el ID de empresa.'); return }
    const name = sheetName.trim() || file.name.replace(/\.[^.]+$/, '')
    setImporting(true); setError(null); setSuccess(null)
    try {
      const base64 = await fileToBase64(file)
      const res = await apiRequest<{ message: string; sheet: CompanySheet }>('/sheets/import', {
        method: 'POST',
        body: { companyId, fileName: file.name, mimeType: file.type, base64, sheetName: name, ...columnsBody },
      })
      setSuccess(`✓ Tabla "${res.sheet.sheetName}" importada con ${res.sheet.rowCount} fila(s). Disponible en todos los dispositivos.`)
      setSheets((prev) => [res.sheet, ...prev])
      resetUpload()
    } catch (err) {
      const msg = err instanceof Error ? err.message : ''
      // Si la función no está habilitada para la empresa (403), avisar en vez de
      // guardar en local silenciosamente (local = solo este dispositivo).
      if (/habilitada|no está habilitada|403/i.test(msg)) {
        setError('La función "Documentos a Sheets" no está habilitada para esta empresa. Pídele al administrador que la active en Configuración para guardar las tablas en la nube (visibles desde cualquier dispositivo).')
      } else {
        // Fallo de red real: respaldo local, avisando que es solo en este dispositivo.
        const meta = saveLocalTable(companyId, name, file.name, picked ?? preview)
        setSuccess(`⚠️ Tabla "${meta.sheetName}" guardada SOLO en este dispositivo (sin conexión al servidor). No se verá en otros dispositivos.`)
        setSheets((prev) => [meta, ...prev])
        resetUpload()
      }
    } finally {
      setImporting(false)
    }
  }

  const handleView = async (sheet: CompanySheet, filter?: string) => {
    if (!companyId) return
    setViewFilter(filter)
    setLoadingView(true); setError(null); setEditing(false)
    // Si la tabla está guardada localmente (modo prueba), ábrela de inmediato
    const local = getLocalTable(companyId, sheet.id)
    if (local) {
      setViewing(local)
      setLoadingView(false)
      return
    }
    try {
      const data = await apiRequest<SheetData>(`/sheets/${encodeURIComponent(sheet.id)}?companyId=${encodeURIComponent(companyId)}`)
      setViewing(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo abrir la hoja.')
    } finally {
      setLoadingView(false)
    }
  }

  const closeViewer = () => {
    setViewing(null)
    setEditing(false)
    setEditRows([])
  }

  // Relee los datos en vivo desde Google Sheets (vía Apps Script en el backend)
  const refreshFromSheet = async () => {
    if (!viewing || !companyId) return
    setLoadingView(true); setError(null)
    try {
      const data = await apiRequest<SheetData>(
        `/sheets/${encodeURIComponent(viewing.id)}?companyId=${encodeURIComponent(companyId)}&source=sheet`,
      )
      setViewing(data)
      setSuccess(data.source === 'sheet'
        ? '✓ Datos leídos desde Google Sheets.'
        : 'No se pudo leer de Google Sheets; se muestra la copia guardada.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo leer desde Google Sheets.')
    } finally {
      setLoadingView(false)
    }
  }

  const startEditing = () => {
    if (!viewing) return
    // Copia profunda para no mutar la vista original
    setEditRows(viewing.rows.map((r) => [...r]))
    setEditing(true)
    setError(null); setSuccess(null)
  }

  const cancelEditing = () => {
    setEditing(false)
    setEditRows([])
  }

  const setCell = (ri: number, ci: number, value: string) => {
    setEditRows((prev) => {
      const next = prev.map((r) => [...r])
      next[ri][ci] = value
      return next
    })
  }

  const addRow = () => {
    if (!viewing) return
    setEditRows((prev) => [...prev, new Array(viewing.headers.length).fill('')])
  }

  const removeRow = (ri: number) => {
    setEditRows((prev) => prev.filter((_, i) => i !== ri))
  }

  const saveEditing = async () => {
    if (!viewing || !companyId) return
    setSavingEdit(true); setError(null); setSuccess(null)

    // Tabla local (modo prueba): guardar en el navegador
    if (getLocalTable(companyId, viewing.id)) {
      updateLocalTableRows(companyId, viewing.id, editRows, viewing.headers)
      setViewing({ ...viewing, rows: editRows, rowCount: editRows.length })
      setSheets((prev) => prev.map((s) => (s.id === viewing.id ? { ...s, rowCount: editRows.length } : s)))
      setSuccess('✓ Cambios guardados en este navegador.')
      setEditing(false); setEditRows([]); setSavingEdit(false)
      return
    }

    try {
      const res = await apiRequest<{ message: string; rowCount: number; sheetUpdated: boolean; syncPending?: boolean }>(
        `/sheets/${encodeURIComponent(viewing.id)}/rows`,
        { method: 'PUT', body: { companyId, rows: editRows, headers: viewing.headers } },
      )
      // Reflejar los cambios en el visor y en el listado
      const syncPending = res.syncPending === true
      const updated = { ...viewing, rows: editRows, rowCount: res.rowCount, syncPending, source: 'stored' as const }
      setViewing(updated)
      setSheets((prev) => prev.map((s) => (s.id === viewing.id ? { ...s, rowCount: res.rowCount, syncPending } : s)))
      // La copia sin conexión también lleva los cambios.
      cacheSheetData(companyId, updated)
      if (syncPending) setError(`${res.message} Usa "Reintentar sincronización" cuando Google Sheets responda.`)
      else setSuccess(`✓ ${res.message}`)
      setEditing(false)
      setEditRows([])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron guardar los cambios.')
    } finally {
      setSavingEdit(false)
    }
  }

  // ── Descargar la tabla MODIFICADA como Excel (.xlsx) ──
  // Se descarga lo mismo que la app muestra y busca: las filas guardadas con
  // TODOS los cambios hechos en la app (ediciones, filas nuevas o borradas) y
  // las filas marcadas en verde con su cantidad. Antes se pedía en vivo a
  // Google Sheets: si la sincronización con Sheets había fallado al guardar,
  // el archivo salía SIN los cambios hechos en la app.
  const [downloadingId, setDownloadingId] = useState<string | null>(null)

  /**
   * Arma el .xlsx (filas marcadas en verde + "Cantidad marcada") y lo descarga.
   * `mode`: 'all' todo · 'marked' solo lo marcado · 'pending' lo que falta
   * (sin marcar, o marcado por debajo de lo esperado) · 'filtered' = `rows`
   * ya viene filtrado desde la pantalla. Devuelve cuántas filas se exportaron.
   */
  const buildExport = async (
    meta: { id: string; sheetName: string },
    headers: string[],
    rows: string[][],
    mode: DownloadMode = 'all',
    /** Tabla completa cuando `rows` es solo una parte (lo filtrado). */
    fullRowsForKeys?: string[][],
  ): Promise<ExportPrep> => {
    // Marcas hechas sin conexión que aún no llegaron: el Excel saldría sin ellas.
    const queued = await countPendingMarks()
    if (queued > 0) {
      requestSyncSoon()
      throw new Error(`Hay ${queued} marca(s) sin enviar. Conéctate y espera a que se envíen antes de descargar.`)
    }
    // Filas MARCADAS en la recepción activa (compartidas por la empresa, por código).
    await flushReceived(companyId)
    const cols = getSheetColumns(companyId, meta.id)
    const codeCol = cols.codeColumn
    // Clave de marca por fila calculada sobre la TABLA COMPLETA (misma regla que
    // la pantalla), aunque se exporte solo una parte (filtrado/pendientes).
    const fullRows = fullRowsForKeys ?? rows
    const keyByRow = new Map<string[], RowMark>()
    rowMarkKeys(fullRows, codeCol, meta.id).forEach((m, i) => keyByRow.set(fullRows[i], m))
    const qtyMode = effectiveQtyMode(cols.qtyMode)
    const piecesMode = qtyMode === 'pieces'
    const expCol = !piecesMode && typeof cols.expectedColumn === 'number' ? cols.expectedColumn : -1
    let width = Math.max(headers.length, 1)
    for (const r of rows) if (r.length > width) width = r.length

    const enriched = rows.map((row) => {
      const m = keyByRow.get(row) ?? { code: codeCol >= 0 ? String(row[codeCol] ?? '').trim() : '', rowKey: meta.id }
      const q = m.code ? (getReceived(m.code, m.rowKey)?.quantity ?? 0) : 0
      const expected = expCol >= 0 ? parseExpectedQty(row[expCol]) : null
      return { row, q, expected, status: rowStatus(q, expected, qtyMode) }
    })
    const picked = enriched.filter((e) => {
      if (mode === 'marked') return e.q > 0
      if (mode === 'pending') return e.expected !== null ? e.status === 'pending' || e.status === 'partial' : e.q === 0
      return true
    })

    const withStatus = expCol >= 0
    const STATUS_LABEL: Record<CountStatus, string> = { none: '', pending: 'Pendiente', partial: 'Incompleto', complete: 'Completo', over: 'Sobrante' }
    const outHeaders = [
      ...Array.from({ length: width }, (_, c) => headers[c] ?? `Columna ${c + 1}`),
      piecesMode ? 'Piezas' : 'Cantidad marcada',
      ...(piecesMode ? ['Estado'] : withStatus ? ['Diferencia', 'Estado'] : []),
    ]
    const markedRows = new Set<number>()
    const outRows = picked.map((e, i) => {
      if (e.q > 0) markedRows.add(i)
      return [
        ...Array.from({ length: width }, (_, c) => e.row[c] ?? ''),
        e.q > 0 ? String(e.q) : '',
        ...(piecesMode
          ? [e.q > 0 ? 'Recibido' : 'Pendiente']
          : withStatus
            ? [e.expected !== null ? String(e.q - e.expected) : '', STATUS_LABEL[e.status]]
            : []),
      ]
    })
    const safe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_').trim()
    const safeName = safe(meta.sheetName || 'data') || 'data'
    const scopeTag = scope.id ? `_${safe(scope.name)}` : ''
    const modeTag = mode === 'all' ? '' : `_${DOWNLOAD_MODE_LABEL[mode].toLowerCase()}`
    const stamp = new Date().toISOString().slice(0, 10)
    return {
      headers: outHeaders, rows: outRows, markedRows, boldMarkedColumn: width,
      textColumns: codeCol >= 0 ? new Set([codeCol]) : undefined,
      baseName: `${safeName}${scopeTag}${modeTag}_${stamp}`,
      originalWidth: width,
    }
  }

  /** Arma el .xlsx y lo descarga. Devuelve cuántas filas se exportaron. */
  const exportTableXlsx = async (
    meta: { id: string; sheetName: string },
    headers: string[],
    rows: string[][],
    mode: DownloadMode = 'all',
    fullRowsForKeys?: string[][],
  ): Promise<number> => {
    const prep = await buildExport(meta, headers, rows, mode, fullRowsForKeys)
    const blob = buildStyledXlsx({
      headers: prep.headers, rows: prep.rows, markedRows: prep.markedRows, boldMarkedColumn: prep.boldMarkedColumn,
      // Números como números (igual que en el Excel original); el código, como texto.
      numbers: true,
      textColumns: prep.textColumns,
    })
    downloadBlob(blob, `${prep.baseName}.xlsx`)
    return prep.rows.length
  }

  /** Abre la ventana "Enviar por WhatsApp" con la misma tabla que se descargaría. */
  const prepareWhatsApp = async (
    meta: { id: string; sheetName: string },
    headers: string[],
    rows: string[][],
    mode: DownloadMode = 'all',
    fullRowsForKeys?: string[][],
  ) => {
    setDownloadingId(meta.id); setError(null); setSuccess(null)
    try {
      const prep = await buildExport(meta, headers, rows, mode, fullRowsForKeys)
      setWaExport({ prep, sheetName: meta.sheetName, modeLabel: DOWNLOAD_MODE_LABEL[mode] })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo preparar el archivo.')
    } finally {
      setDownloadingId(null)
    }
  }

  const allowedVia = (via: 'download' | 'whatsapp' | 'email') => via === 'download' ? dataExport : via === 'email' ? canSendEmail : canSendWa
  /**
   * Arma el mismo Excel que se descarga y lo envía por correo en segundo plano
   * (aviso al terminar). `filters`: descripción de los filtros aplicados.
   */
  const sendEmailExport = async (
    meta: { id: string; sheetName: string },
    headers: string[],
    rows: string[][],
    mode: DownloadMode,
    emails: string[],
    fullRowsForKeys?: string[][],
    filters: string[] = [],
  ) => {
    const prep = await buildExport(meta, headers, rows, mode, fullRowsForKeys)
    const blob = buildStyledXlsx({
      headers: prep.headers, rows: prep.rows, markedRows: prep.markedRows, boldMarkedColumn: prep.boldMarkedColumn,
      numbers: true, textColumns: prep.textColumns,
    })
    const base64 = await blobToBase64(blob)
    const fileName = `${prep.baseName}.xlsx`
    runSendInBackground({
      channel: 'email',
      label: `Tabla ${meta.sheetName}${mode === 'all' ? '' : ` (${DOWNLOAD_MODE_LABEL[mode].toLowerCase()})`}`,
      key: `mail:sheet:${meta.id}:${mode}:${prep.rows.length}:${emails.join(',')}`,
      run: async () => {
        const r = await apiRequest<{ to?: string; message?: string }>('/sheets/send-email', {
          method: 'POST',
          body: {
            base64, fileName, mimetype: blob.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            to: emails, sheetName: meta.sheetName, modeLabel: DOWNLOAD_MODE_LABEL[mode], rowCount: prep.rows.length, filters,
          },
        })
        return { status: 'success', message: r?.to ? `a ${r.to}` : (r?.message ?? 'Correo enviado') }
      },
    })
  }

  const handleDownload = async (sheet: CompanySheet, mode: DownloadMode = 'all', via: 'download' | 'whatsapp' | 'email' = 'download', emails: string[] = []) => {
    if (!companyId || !allowedVia(via)) return
    setDownloadingId(sheet.id); setError(null)
    try {
      let headers: string[] = []
      let rows: string[][] = []
      let truncated = false
      const local = getLocalTable(companyId, sheet.id)
      if (local) {
        headers = local.headers ?? []
        rows = local.rows ?? []
      } else {
        // Copia guardada en la app (incluye las ediciones hechas aquí).
        const data = await apiRequest<SheetData & { source?: string; rowsTruncated?: boolean }>(
          `/sheets/${encodeURIComponent(sheet.id)}?companyId=${encodeURIComponent(companyId)}`,
        )
        headers = data.headers ?? []
        rows = data.rows ?? []
        truncated = data.rowsTruncated === true
        // Tabla más grande que lo que guarda la app: se intenta la versión
        // completa de Google Sheets (si está vinculada).
        if (truncated && sheet.sheetUrl) {
          try {
            const live = await apiRequest<SheetData & { source?: string; rowsTruncated?: boolean }>(
              `/sheets/${encodeURIComponent(sheet.id)}?companyId=${encodeURIComponent(companyId)}&source=sheet`,
            )
            if (live.source === 'sheet' && (live.rows?.length ?? 0) > rows.length) {
              headers = live.headers ?? headers
              rows = live.rows ?? rows
              truncated = live.rowsTruncated === true
            }
          } catch { /* se queda la copia guardada */ }
        }
      }
      if (via === 'whatsapp') { await prepareWhatsApp(sheet, headers, rows, mode); return }
      if (via === 'email') { await sendEmailExport(sheet, headers, rows, mode, emails); return }
      const n = await exportTableXlsx(sheet, headers, rows, mode)
      if (n === 0) setSuccess(`No hay filas ${DOWNLOAD_MODE_LABEL[mode].toLowerCase()}: se descargó el archivo solo con el encabezado.`)
      if (truncated) {
        setError(`Se descargaron las primeras ${rows.length} filas: la tabla supera el máximo que guarda la app.`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo descargar la tabla.')
    } finally {
      setDownloadingId(null)
    }
  }

  // Descarga desde el visor: lo que se ve en pantalla (ya guardado), todo o
  // con filtro (marcados / pendientes / lo filtrado en pantalla).
  const viewFilteredRef = useRef<string[][] | null>(null)
  const viewFilterSummaryRef = useRef<string[]>([])
  // Ventana "Enviar por correo": qué tabla y qué filas (todo, marcados, pendientes o lo filtrado).
  const [emailAsk, setEmailAsk] = useState<{ mode: DownloadMode; sheet?: CompanySheet } | null>(null)
  const downloadViewing = async (mode: DownloadMode = 'all', via: 'download' | 'whatsapp' | 'email' = 'download', emails: string[] = []) => {
    if (!viewing || !companyId || !allowedVia(via)) return
    setDownloadingId(viewing.id); setError(null); setSuccess(null)
    try {
      const source = mode === 'filtered' ? (viewFilteredRef.current ?? viewing.rows ?? []) : (viewing.rows ?? [])
      if (via === 'whatsapp') { await prepareWhatsApp(viewing, viewing.headers ?? [], source, mode, viewing.rows ?? []); return }
      if (via === 'email') {
        await sendEmailExport(viewing, viewing.headers ?? [], source, mode, emails, viewing.rows ?? [], mode === 'filtered' ? viewFilterSummaryRef.current : [])
        return
      }
      const n = await exportTableXlsx(viewing, viewing.headers ?? [], source, mode, viewing.rows ?? [])
      if (n === 0) setSuccess(`No hay filas ${DOWNLOAD_MODE_LABEL[mode].toLowerCase()}: se descargó el archivo solo con el encabezado.`)
      if (viewing.rowsTruncated) {
        setError(`Se descargaron las ${viewing.rows.length} filas que guarda la app: la tabla original es más grande.`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo descargar la tabla.')
    } finally {
      setDownloadingId(null)
    }
  }

  // Reintenta copiar a Google Sheets los cambios que no llegaron al guardar.
  const [syncingId, setSyncingId] = useState<string | null>(null)
  const retrySync = async (sheetId: string) => {
    if (!companyId) return
    setSyncingId(sheetId); setError(null); setSuccess(null)
    try {
      const r = await syncSheetToGoogle(companyId, sheetId)
      setSheets((prev) => prev.map((s) => (s.id === sheetId ? { ...s, syncPending: false } : s)))
      setViewing((v) => (v && v.id === sheetId ? { ...v, syncPending: false } : v))
      setSuccess(`✓ ${r.message}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo sincronizar con Google Sheets.')
    } finally {
      setSyncingId(null)
    }
  }

  const handleDelete = async (sheet: CompanySheet) => {
    if (!(await askConfirm({
      title: `¿Eliminar la tabla “${sheet.sheetName}”?`,
      message: <>
        <p>Se borran la tabla y sus {sheet.rowCount} fila(s) en todos los equipos. Esta acción no se puede deshacer.</p>
        {sheet.id === primarySheetId && <p className="font-semibold text-[var(--color-danger)]">Es tu DATA principal: el gatillo SCAN dejará de encontrar sus productos.</p>}
      </>,
      confirmLabel: 'Eliminar tabla',
    }))) return
    setDeletingId(sheet.id)
    // Tabla local (modo prueba)
    if (deleteLocalTable(companyId, sheet.id)) {
      setSheets((prev) => prev.filter((s) => s.id !== sheet.id))
      setDeletingId(null)
      return
    }
    try {
      await apiRequest(`/sheets/${encodeURIComponent(sheet.id)}`, {
        method: 'DELETE',
        body: { companyId },
      })
      setSheets((prev) => prev.filter((s) => s.id !== sheet.id))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar la hoja.')
    } finally {
      setDeletingId(null)
    }
  }

  // Tablas filtradas por el buscador del listado.
  const filteredSheets = useMemo(() => {
    const q = sheetSearch.trim().toLowerCase()
    if (!q) return sheets
    return sheets.filter((s) =>
      s.sheetName.toLowerCase().includes(q) || (s.sourceFileName ?? '').toLowerCase().includes(q),
    )
  }, [sheets, sheetSearch])

  // DATA principal ⭐: su buscador recibe lo que lee el escáner en esta vista.
  const primarySheet = primarySheetId ? sheets.find((s) => s.id === primarySheetId) : undefined
  // Sin DATA principal: un código escaneado aquí no debe abrir el modal global
  // de búsqueda; se avisa qué falta configurar.
  // Lo mismo mientras se editan filas (el filtro de la tabla no está visible).
  useHardwareScanner((code) => {
    setSuccess(null)
    setError(editing
      ? `Escaneaste "${code}". Guarda o cancela la edición para buscarlo en la tabla.`
      : `Escaneaste "${code}". Marca una tabla como DATA principal ⭐ para buscarlo aquí.`)
  }, { enabled: open && (viewing ? editing : !primarySheet), priority: SCAN_PRIORITY.modal })

  if (!open) return null

  // Botón "atrás" para volver del visor al listado (solo en modo modal; en modo
  // página el SectionHeader ya ofrece el "atrás").
  const viewerBackButton = viewing && !asPage ? (
    <div className="pb-2">
      <Button variant="ghost" size="sm" onClick={closeViewer}
        leftIcon={<ArrowLeft className="w-4 h-4" />}>
        Volver a las tablas
      </Button>
    </div>
  ) : null

  // Contenedor raíz: en modo página es una vista con SectionHeader fijo; en modo
  // modal es el ModalSurface con overlay. El cuerpo (children) es idéntico.
  const Shell = ({ children }: { children: ReactNode }) =>
    asPage ? (
      <div className="flex flex-col min-h-full">
        <div className="sticky top-0 z-10 bg-[var(--color-bg)]/95 backdrop-blur border-b border-[var(--color-border)] px-4 py-3">
          <SectionHeader
            title={viewing ? viewing.sheetName : 'Base de datos'}
            subtitle={viewing ? 'Consulta, edita y gestiona la tabla' : 'Importa y administra tus tablas de datos'}
            onBack={viewing ? closeViewer : onClose}
          />
        </div>
        <div className="flex-1 w-full max-w-3xl mx-auto px-4 py-4">
          {children}
        </div>
      </div>
    ) : (
      <ModalSurface
        open={open}
        onClose={onClose}
        title={viewing ? viewing.sheetName : 'Documentos a Google Sheets'}
        titleId={titleId}
        size="lg"
      >
        {children}
      </ModalSurface>
    )

  // El cuerpo del modal. Se pasa a Shell como función (NO como <Shell>…</Shell>)
  // para evitar que React remonte todo el árbol en cada render, lo que reseteaba
  // el scroll al inicio ("no deja bajar y vuelve arriba").
  const body = (
    <>
        {/* Botón "atrás" para volver del visor al listado (solo modal). */}
        {viewerBackButton}

        {/* ── Modo visor: verificar una tabla importada dentro de la app ── */}
        {viewing ? (
          <div className="pb-4 space-y-4">
            {/* Resumen compacto de la tabla (el nombre ya está en el encabezado) */}
            <section aria-label="Datos de la tabla" className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-3 space-y-2">
              {!asPage && <h2 className="text-base font-bold text-[var(--color-text)] break-words">{viewing.sheetName}</h2>}
              <div className="flex items-center gap-1.5 flex-wrap">
                {primarySheetId === viewing.id && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                    <Star className="w-3 h-3 fill-amber-500 text-amber-500" aria-hidden="true" /> DATA principal
                  </span>
                )}
                {viewing.sheetUrl ? (
                  <a href={viewing.sheetUrl} target="_blank" rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 hover:underline">
                    <ExternalLink className="w-3 h-3" aria-hidden="true" /> Abrir en Google Sheets
                  </a>
                ) : (
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--color-bg)] text-[var(--color-text-2)] border border-[var(--color-border)]">Solo en la app</span>
                )}
                {viewing.source === 'sheet' && (
                  <span className="text-[11px] text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">En vivo desde Sheets</span>
                )}
              </div>
              <p className="text-xs text-[var(--color-text-2)] break-words">
                <span className="font-semibold text-[var(--color-text)]">{(editing ? editRows.length : viewing.rowCount).toLocaleString('es-CO')}</span> fila(s) · {viewing.headers.length} columna(s) · archivo: {viewing.sourceFileName}
              </p>
            </section>

            {viewing.rowsTruncated && (
              <div className="flex items-start gap-2 p-3 rounded-[var(--radius-lg)] bg-amber-50 border border-amber-200 text-xs text-amber-800">
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                <span>Esta tabla es muy grande; en la app se muestran las primeras {viewing.rows.length} filas. La hoja completa en Google Sheets tiene {viewing.rowCount} filas.</span>
              </div>
            )}

            {error && (
              <ErrorState
                message={error}
                onRetry={() => {
                  const sheet = sheets.find((s) => s.id === viewing.id)
                  if (sheet) void handleView(sheet, viewFilter)
                }}
              />
            )}
            {success && (
              <div className="flex items-start gap-2 p-3 rounded-[var(--radius-lg)] bg-emerald-50 text-emerald-700 text-sm border border-emerald-100">
                <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <span>{success}</span>
              </div>
            )}

            {viewing.headers.length === 0 ? (
              <EmptyState
                icon={<Table2 className="w-8 h-8 mx-auto" />}
                title="Esta hoja no tiene datos para mostrar."
              />
            ) : editing ? (
              <>
                {/* ── Modo edición ── */}
                <div className="border border-[var(--color-border)] rounded-[var(--radius-lg)] overflow-hidden">
                  <div className="overflow-auto max-h-[max(46vh,calc(100dvh-22rem))]">
                    <table className="w-full text-xs border-collapse">
                      <thead className="sticky top-0 z-10 bg-[var(--color-primary)] text-white">
                        <tr>
                          {viewing.headers.map((h, i) => (
                            <th key={i} className="text-left font-semibold px-2.5 py-2 whitespace-nowrap border-r border-white/15 last:border-r-0">
                              {h || `Columna ${i + 1}`}
                            </th>
                          ))}
                          <th className="w-10 px-1 py-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {editRows.map((row, ri) => (
                          <tr key={ri} className={ri % 2 === 0 ? 'bg-[var(--color-surface)]' : 'bg-[var(--color-bg)]/40'}>
                            {viewing.headers.map((_, ci) => (
                              <td key={ci} className="border-r border-[var(--color-border)] p-0">
                                <input
                                  value={row[ci] ?? ''}
                                  onChange={(e) => setCell(ri, ci, e.target.value)}
                                  aria-label={`${viewing.headers[ci] || `Columna ${ci + 1}`}, fila ${ri + 1}`}
                                  className="w-full min-w-[110px] min-h-[44px] px-2.5 py-2 text-sm bg-transparent focus:outline-none focus:bg-[var(--color-success-bg)]"
                                />
                              </td>
                            ))}
                            <td className="px-1 text-center">
                              <button onClick={() => removeRow(ri)} aria-label={`Quitar la fila ${ri + 1}`}
                                className="w-10 h-10 rounded-lg flex items-center justify-center text-[var(--color-danger)] hover:bg-[var(--color-danger-bg)]">
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <button onClick={addRow}
                    className="w-full min-h-[48px] flex items-center justify-center gap-1.5 py-2.5 bg-[var(--color-bg)] border-t border-[var(--color-border)] text-sm font-semibold text-[var(--color-text-2)] hover:bg-[var(--color-border)]/50 transition-colors">
                    <Plus className="w-4 h-4" /> Agregar fila
                  </button>
                </div>

                {/* Guardar / cancelar siempre a la vista */}
                <div ref={editBarRef} className="ui-action-bar sticky bottom-0 z-20 -mx-4 px-4 pt-3 bg-[var(--color-surface)] border-t border-[var(--color-border)] shadow-[0_-6px_16px_-8px_rgba(15,23,42,0.18)] flex items-center gap-2">
                  <Button variant="secondary" onClick={cancelEditing} disabled={savingEdit}>
                    Cancelar
                  </Button>
                  <Button variant="success" fullWidth className="flex-1"
                    onClick={() => void saveEditing()} loading={savingEdit}
                    leftIcon={<Save className="w-4 h-4" />}>
                    Guardar cambios
                  </Button>
                </div>
              </>
            ) : (
              <>
                {/* ── Modo lectura ── */}
                {viewing.syncPending && (
                  <div role="alert" className="flex items-start gap-2 p-3 rounded-[var(--radius-lg)] bg-amber-50 border border-amber-200 text-amber-800 text-xs">
                    <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">Los últimos cambios no llegaron a Google Sheets.</p>
                      <p className="mt-0.5">Están guardados en la app (y en el Excel que descargues), pero la hoja de Google todavía tiene la versión anterior.</p>
                      <Button size="sm" variant="secondary" className="mt-2" onClick={() => void retrySync(viewing.id)} loading={syncingId === viewing.id}
                        leftIcon={<RefreshCw className="w-3.5 h-3.5" />}>
                        Reintentar sincronización
                      </Button>
                    </div>
                  </div>
                )}
                {/* Acciones de la tabla: las frecuentes a la vista, el resto en ⋮ */}
                <div className="flex items-center gap-2">
                  <Button variant="secondary" onClick={startEditing} className="flex-1 sm:flex-none"
                    leftIcon={<Pencil className="w-4 h-4" />}>
                    Editar<span className="sr-only sm:not-sr-only">&nbsp;datos</span>
                  </Button>
                  {/* Descarga el Excel con los cambios guardados y las filas marcadas en verde (y lo envía por WhatsApp) */}
                  {dataExport && (
                  <ActionMenu
                    label="Descargar Excel"
                    title="Descargar Excel"
                    busy={downloadingId === viewing.id}
                    trigger={<><Download className="w-4 h-4" /> Descargar</>}
                    triggerClassName="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[48px] px-3.5 rounded-[var(--radius)] border border-[var(--color-border)] bg-[var(--color-surface)] text-sm font-semibold text-[var(--color-text)] hover:bg-[var(--color-bg)]"
                    items={[
                      { key: 'all', label: 'Toda la tabla', icon: <Download className="w-4 h-4" />, onSelect: () => void downloadViewing('all') },
                      { key: 'marked', label: 'Solo marcados', icon: <CheckCircle2 className="w-4 h-4 text-emerald-600" />, onSelect: () => void downloadViewing('marked') },
                      { key: 'pending', label: 'Solo pendientes', icon: <AlertCircle className="w-4 h-4 text-amber-600" />, onSelect: () => void downloadViewing('pending') },
                      { key: 'filtered', label: 'Lo filtrado en pantalla', icon: <Filter className="w-4 h-4" />, onSelect: () => void downloadViewing('filtered') },
                      ...(canSendWa ? [
                        { key: 'wa-all', label: 'Enviar toda la tabla por WhatsApp', icon: <MessageCircle className="w-4 h-4 text-[var(--color-wa)]" />, onSelect: () => void downloadViewing('all', 'whatsapp'), separatorBefore: true },
                        { key: 'wa-marked', label: 'Enviar marcados por WhatsApp', icon: <MessageCircle className="w-4 h-4 text-[var(--color-wa)]" />, onSelect: () => void downloadViewing('marked', 'whatsapp') },
                        { key: 'wa-pending', label: 'Enviar pendientes por WhatsApp', icon: <MessageCircle className="w-4 h-4 text-[var(--color-wa)]" />, onSelect: () => void downloadViewing('pending', 'whatsapp') },
                        { key: 'wa-filtered', label: 'Enviar lo filtrado por WhatsApp', icon: <MessageCircle className="w-4 h-4 text-[var(--color-wa)]" />, onSelect: () => void downloadViewing('filtered', 'whatsapp') },
                      ] : []),
                      ...(canSendEmail ? [
                        { key: 'mail-all', label: 'Enviar toda la tabla por correo', icon: <Mail className="w-4 h-4 text-sky-600" />, onSelect: () => setEmailAsk({ mode: 'all' }), separatorBefore: true },
                        { key: 'mail-marked', label: 'Enviar marcados por correo', icon: <Mail className="w-4 h-4 text-sky-600" />, onSelect: () => setEmailAsk({ mode: 'marked' }) },
                        { key: 'mail-pending', label: 'Enviar pendientes por correo', icon: <Mail className="w-4 h-4 text-sky-600" />, onSelect: () => setEmailAsk({ mode: 'pending' }) },
                        { key: 'mail-filtered', label: 'Enviar lo filtrado por correo', icon: <Mail className="w-4 h-4 text-sky-600" />, onSelect: () => setEmailAsk({ mode: 'filtered' }) },
                      ] : []),
                    ]}
                  />
                  )}
                  {(viewing.sheetUrl || primarySheetId !== viewing.id) && (
                    <ActionMenu
                      label="Más opciones de la tabla"
                      title={viewing.sheetName}
                      busy={loadingView}
                      triggerClassName="w-12 h-12 flex-shrink-0 inline-flex items-center justify-center rounded-[var(--radius)] border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-2)] hover:bg-[var(--color-bg)]"
                      trigger={<MoreVertical className="w-5 h-5" aria-hidden="true" />}
                      items={[
                        ...(primarySheetId !== viewing.id ? [{
                          key: 'primary', label: 'Usar como DATA principal', icon: <Star className="w-4 h-4 text-amber-500" />,
                          // Guarda las columnas de ESTA tabla (ya se guardan solas al
                          // cambiarlas) y la marca como la DATA principal de la empresa.
                          onSelect: () => {
                            setSheetColumns(companyId, viewing.id, { codeColumn: codeCol, descColumn: descCol, extraColumns: extraCols })
                            setPrimarySheet(companyId, viewing.id, viewing.sheetName)
                            setPrimarySheetIdState(viewing.id)
                            setSuccess(`✓ Columnas guardadas y "${viewing.sheetName}" marcada como DATA principal.`)
                          },
                        }] : []),
                        ...(viewing.sheetUrl ? [{
                          key: 'refresh', label: 'Leer desde Google Sheets', icon: <RefreshCw className="w-4 h-4" />,
                          onSelect: () => void refreshFromSheet(),
                        }] : []),
                      ]}
                    />
                  )}
                </div>
                <DataTable
                  headers={viewing.headers}
                  rows={viewing.rows}
                  markKey={`${companyId}_${viewing.id}`}
                  companyId={companyId}
                  sheetId={viewing.id}
                  codeColumn={codeCol}
                  expectedColumn={getSheetColumns(companyId, viewing.id).expectedColumn}
                  qtyMode={getSheetColumns(companyId, viewing.id).qtyMode}
                  filteredRowsRef={viewFilteredRef}
                  filterSummaryRef={viewFilterSummaryRef}
                  filterActions={dataExport ? {
                    busy: downloadingId === viewing.id,
                    onDownload: () => void downloadViewing('filtered'),
                    ...(canSendWa ? { onWhatsApp: () => void downloadViewing('filtered', 'whatsapp') } : {}),
                    ...(canSendEmail ? { onEmail: () => setEmailAsk({ mode: 'filtered' }) } : {}),
                  } : undefined}
                  initialFilter={viewFilter ?? initialFilter}
                  actions={{
                    codeCol, descCol, extraCols,
                    onCodeColChange: handleCodeColChange,
                    onDescColChange: handleDescColChange,
                    onExtraColsChange: handleExtraColsChange,
                    onOpenExtraColsModal: () => setExtraColsModalOpen(true),
                    onCreateRecord: (row) => void handleCreateRecordFromRow(row),
                    onCreateProduct: (row) => void handleCreateProductFromRow(row),
                    onBringToRecord: (rows) => void handleBringToRecord(rows),
                    primaryLabel: targetTrackingCode ? 'Traer' : 'Registro',
                    busy: bringingBusy,
                  }}
                />
              </>
            )}
          </div>
        ) : loadingView ? (
          /* ── Abriendo una tabla: esqueleto en vez de una pantalla vacía ── */
          <div className="pb-4 space-y-3" aria-live="polite">
            <p className="flex items-center gap-2 text-sm font-semibold text-[var(--color-text-2)] px-1">
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Abriendo la tabla…
            </p>
            <SkeletonList rows={5} label="Abriendo la tabla…" />
          </div>
        ) : (
          /* ── Modo normal: subir + listar ── */
          <div className="pb-4 space-y-5">
            {/* Banner hero principal (solo en modo modal; en página lo cubre el header) */}
            {!asPage && (
              <section
                className="relative overflow-hidden rounded-2xl p-4 sm:p-5 shadow-sm border border-[color:var(--color-border)]"
                style={{
                  backgroundImage: 'linear-gradient(135deg, var(--hero-from) 0%, var(--hero-via) 55%, var(--hero-to) 100%)',
                  color: 'var(--hero-text)',
                }}
              >
                <div className="absolute top-0 right-0 w-36 h-36 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2" style={{ backgroundColor: 'var(--hero-accent-ring)' }} aria-hidden="true" />
                <div className="absolute bottom-0 left-0 w-32 h-32 rounded-full blur-3xl translate-y-1/2 -translate-x-1/2" style={{ backgroundColor: 'var(--hero-accent-ring)' }} aria-hidden="true" />
                <div className="relative">
                  <div className="flex items-center gap-2 mb-2">
                    <FileSpreadsheet className="w-5 h-5" style={{ color: 'var(--hero-chip-text)' }} />
                    <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--hero-chip-text)', opacity: .9 }}>
                      Base de datos
                    </span>
                  </div>
                  <h2 className="text-lg sm:text-xl font-bold">Documentos a Tablas</h2>
                  <p className="text-xs sm:text-sm mt-0.5 max-w-md" style={{ color: 'var(--hero-text-2)' }}>
                    {dataImport ? 'Importa CSV, Excel o PDF para consultar, editar y usar los datos en tus registros de trazabilidad.' : 'Consulta y usa los datos en tus registros de trazabilidad.'}
                  </p>
                </div>
              </section>
            )}

            {/* Mensajes (visibles en cualquier pestaña) */}
            {error && listTab !== 'importar' && <ErrorState message={error} onRetry={() => void loadSheets()} />}
            {success && (
              <div className="flex items-start gap-2 p-3 rounded-[var(--radius-lg)] bg-emerald-50 text-emerald-700 text-sm border border-emerald-100">
                <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <span className="flex-1">{success}</span>
                <button type="button" onClick={() => setSuccess(null)} aria-label="Cerrar aviso" className="text-emerald-700/70">
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* ── DATA principal ⭐: donde busca el gatillo SCAN de la PDA ── */}
            {primarySheet ? (() => {
              const summary = columnSummary(primarySheet)
              return (
                <section aria-label="DATA principal" className="rounded-2xl border border-amber-300 bg-amber-50 p-3.5 space-y-3">
                  <div className="flex items-start gap-3">
                    <div className="w-11 h-11 rounded-xl bg-amber-100 flex items-center justify-center flex-shrink-0">
                      <Star className="w-5 h-5 fill-amber-500 text-amber-500" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800">DATA principal</p>
                      <p className="text-base font-bold leading-snug text-[var(--color-text)] break-words">{primarySheet.sheetName}</p>
                      <p className="mt-0.5 text-xs text-[var(--color-text-2)] flex items-start gap-1">
                        <ScanLine className="w-3.5 h-3.5 flex-shrink-0 mt-px text-amber-700" aria-hidden="true" />
                        <span>{primarySheet.rowCount.toLocaleString('es-CO')} filas · aquí busca el gatillo SCAN desde cualquier pantalla.</span>
                      </p>
                    </div>
                  </div>

                  {/* Columnas configuradas: así se ve al instante si algo cambió */}
                  <div className={`flex items-start gap-2 px-2.5 py-2 rounded-xl text-xs ${summary.ok ? 'bg-[var(--color-surface)] border border-amber-200 text-[var(--color-text-2)]' : 'bg-red-50 border border-red-200 text-red-700 font-semibold'}`}>
                    <SlidersHorizontal className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="flex-1">{summary.text}</span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <Button variant="primary" leftIcon={<Eye className="w-4 h-4" />} onClick={() => void handleView(primarySheet)}>
                      Abrir tabla
                    </Button>
                    <Button variant={summary.ok ? 'secondary' : 'danger'} leftIcon={<SlidersHorizontal className="w-4 h-4" />}
                      onClick={() => void openColumnConfig(primarySheet)}>
                      {summary.ok ? 'Columnas' : 'Configurar columnas'}
                    </Button>
                  </div>
                  <OfflineDataStatus companyId={companyId} sheetId={primarySheet.id} version={colsVersion} />
                </section>
              )
            })() : sheets.length > 0 ? (
              <section className="rounded-2xl border-2 border-dashed border-amber-400 bg-amber-50/60 p-4 flex items-start gap-3">
                <Star className="w-6 h-6 text-amber-500 flex-shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-[15px] font-bold text-[var(--color-text)]">Elige tu DATA principal</p>
                  <p className="text-sm text-[var(--color-text-2)] mt-0.5">
                    Es la tabla donde busca el gatillo SCAN de la PDA. Sin ella, lo que escanees no se encuentra. Toca la ⭐ de una de tus tablas.
                  </p>
                </div>
              </section>
            ) : null}

            {/* Códigos escaneados que no estaban en la DATA (se oculta si no hay) */}
            <NotFoundCodesPanel companyId={companyId} canDownload={dataExport} canAdd={dataImport} onAdded={() => void loadSheets()} />

            {/* Revisión diaria: marcas sin tabla, de filas que ya no existen o sobrantes */}
            <MarksReviewPanel companyId={companyId} sheets={sheets} />

            {/* ── Pestañas: tus tablas / importar un documento ── */}
            {dataImport && (
            <div role="tablist" aria-label="Base de datos" className="grid grid-cols-2 gap-1 p-1 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)]">
              {([
                { id: 'tablas', label: `Mis tablas${sheets.length ? ` (${sheets.length})` : ''}`, icon: <Table2 className="w-4 h-4" /> },
                { id: 'importar', label: 'Importar', icon: <Upload className="w-4 h-4" />, pending: !!preview },
              ] as const).map((t) => (
                <button key={t.id} type="button" role="tab" aria-selected={listTab === t.id}
                  onClick={() => setListTab(t.id)}
                  className={`flex items-center justify-center gap-1.5 min-h-[44px] px-2 rounded-lg text-sm font-semibold transition-colors ${listTab === t.id
                    ? 'bg-[var(--color-surface)] text-[var(--color-primary)] shadow-sm'
                    : 'text-[var(--color-text-2)] hover:text-[var(--color-text)]'}`}>
                  {t.icon} {t.label}
                  {'pending' in t && t.pending && (
                    <span className="w-2 h-2 rounded-full bg-amber-500" aria-label="Importación pendiente de revisar" />
                  )}
                </button>
              ))}
            </div>
            )}

            {dataImport && listTab === 'importar' && (() => {
              const busy = importing || creating || appending
              const step: 1 | 2 | 3 = busy ? 3 : preview && preview.headers.length > 0 ? 2 : 1
              const pickOther = () => { resetUpload(); importInputRef.current?.click() }
              return (<>
            <ImportSteps step={step} />

            {/* ── Paso 1: elegir archivo ── */}
            <section className="space-y-3">
              <input
                ref={importInputRef}
                type="file"
                accept={ACCEPTED}
                className="hidden"
                aria-label="Elegir archivo para importar"
                onChange={(e) => { void handleFile(e.target.files?.[0] ?? null); e.target.value = '' }}
              />
              {file ? (
                <ImportFileChip
                  name={file.name}
                  detail={parsing ? 'Leyendo el documento…'
                    : preview && preview.headers.length > 0
                      ? `${preview.rows.length.toLocaleString('es-CO')} fila(s) · ${preview.headers.length} columna(s)`
                      : undefined}
                  onChange={pickOther}
                  disabled={busy || parsing}
                />
              ) : (
                <button type="button" onClick={() => importInputRef.current?.click()}
                  className="w-full flex flex-col items-center justify-center gap-2 border-2 border-dashed border-[var(--color-border)] rounded-[var(--radius-lg)] p-6 cursor-pointer hover:border-emerald-400 hover:bg-emerald-50/40 transition-colors bg-[var(--color-surface)]">
                  <span className="w-12 h-12 rounded-xl bg-gradient-to-br from-emerald-400 to-green-600 flex items-center justify-center text-white shadow-sm">
                    <Upload className="w-6 h-6" aria-hidden="true" />
                  </span>
                  <span className="text-[15px] font-semibold text-[var(--color-text)]">Elegir archivo</span>
                  <span className="text-xs text-[var(--color-text-3)]">CSV, Excel (.xlsx, .xls) o PDF con tablas. La primera fila debe tener los encabezados.</span>
                </button>
              )}

              {parsing && <LoadingState label="Leyendo el documento…" />}
              {error && (
                <ImportError
                  error={error}
                  fallbackTitle={preview ? 'No se pudo guardar la tabla' : 'No se pudo leer el documento'}
                  onPickOther={busy ? undefined : pickOther}
                />
              )}
            </section>

            {/* ── Paso 2: revisar y elegir destino ── */}
            {preview && picked && preview.headers.length > 0 && (
              <section className="space-y-3">
                {preview.headers.length > 1 && (
                  <ImportColumnPicker headers={preview.headers} order={order} excluded={excludedCols}
                    onChange={(n) => { setColOrder(n.order); setExcludedCols(n.excluded) }} disabled={busy} />
                )}

                {/* Destino: tabla nueva o agregar a una existente */}
                <div role="radiogroup" aria-label="Destino de los datos" className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--color-bg)] border border-[var(--color-border)]">
                  {([['new', 'Tabla nueva'], ['append', 'Agregar a una existente']] as const).map(([id, label]) => (
                    <button key={id} type="button" role="radio" aria-checked={importMode === id}
                      onClick={() => setImportMode(id)}
                      disabled={id === 'append' && sheets.length === 0}
                      className={`min-h-[44px] px-2 rounded-lg text-sm font-semibold disabled:opacity-40 ${importMode === id ? 'bg-[var(--color-surface)] shadow text-[var(--color-text)]' : 'text-[var(--color-text-3)]'}`}>
                      {label}
                    </button>
                  ))}
                </div>

                {importMode === 'new' ? (
                  <Input
                    label="Nombre de la tabla"
                    value={sheetName}
                    onChange={(e) => setSheetName(e.target.value)}
                    placeholder="Ej: Inventario octubre 2024"
                  />
                ) : (() => {
                  const target = sheets.find((s) => s.id === appendTargetId)
                  const match = target ? columnMatch(target.columns ?? [], picked.headers) : null
                  return (
                    <div className="space-y-2.5 p-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)]">
                      <label className="block space-y-1">
                        <span className="text-xs font-semibold text-[var(--color-text-2)]">Tabla a la que agregar las filas</span>
                        <select value={appendTargetId} onChange={(e) => setAppendTargetId(e.target.value)}
                          className="w-full rounded-[var(--radius)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)]">
                          <option value="">Elige una tabla…</option>
                          {sheets.map((s) => (
                            <option key={s.id} value={s.id}>{s.sheetName} · {s.rowCount} fila(s)</option>
                          ))}
                        </select>
                      </label>
                      {match && (
                        <div className="text-[11px] space-y-1">
                          <p className="text-emerald-700">
                            <b>{match.matched.length}</b> columna(s) coinciden por nombre{match.matched.length ? `: ${match.matched.join(', ')}` : ''}.
                          </p>
                          {match.newColumns.length > 0 && (
                            <p className="text-amber-700">
                              <b>{match.newColumns.length}</b> columna(s) no existen en la tabla: {match.newColumns.join(', ')}.
                            </p>
                          )}
                          {match.matched.length === 0 && (
                            <p className="text-red-600">Ninguna columna coincide: revisa que el documento tenga los mismos encabezados.</p>
                          )}
                        </div>
                      )}
                      <label className="flex items-center gap-2 text-xs text-[var(--color-text-2)]">
                        <input type="checkbox" checked={appendSkipDup} onChange={(e) => setAppendSkipDup(e.target.checked)} className="w-4 h-4" />
                        No repetir códigos que ya están en la tabla
                      </label>
                      <label className="flex items-center gap-2 text-xs text-[var(--color-text-2)]">
                        <input type="checkbox" checked={appendAddCols} onChange={(e) => setAppendAddCols(e.target.checked)} className="w-4 h-4" />
                        Agregar las columnas nuevas al final
                      </label>
                      <p className="text-[10px] text-[var(--color-text-3)]">Las filas se agregan al final; las marcas que ya tiene la tabla no cambian.</p>
                    </div>
                  )
                })()}

                {/* Revisión del documento: códigos repetidos o vacíos antes de guardar */}
                {(() => {
                  const target = importMode === 'append' ? sheets.find((s) => s.id === appendTargetId) : undefined
                  let codeIdx = guessCodeColumn(picked.headers)
                  if (target) {
                    const name = target.columns?.[getSheetColumns(companyId, target.id).codeColumn] ?? ''
                    codeIdx = picked.headers.findIndex((h) => normKey(h) === normKey(name))
                  }
                  if (codeIdx < 0) return null
                  const issues = codeColumnIssues(picked.rows, codeIdx)
                  if (issues.duplicates === 0 && issues.empty === 0) return null
                  return (
                    <div role="alert" className="flex items-start gap-2 p-3 rounded-[var(--radius-lg)] bg-amber-50 border border-amber-200 text-amber-800 text-xs">
                      <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <p className="font-semibold">Revisa la columna “{picked.headers[codeIdx] || `Columna ${codeIdx + 1}`}” antes de guardar:</p>
                        {issues.duplicates > 0 && (
                          <p>{issues.duplicates} fila(s) con código repetido{issues.duplicateCodes.length ? ` (${issues.duplicateCodes.join(', ')}${issues.duplicates > issues.duplicateCodes.length ? '…' : ''})` : ''}. Cada fila se marcará por separado.</p>
                        )}
                        {issues.empty > 0 && <p>{issues.empty} fila(s) sin código: no se podrán marcar ni escanear.</p>}
                      </div>
                    </div>
                  )
                })()}

                <div className="flex items-baseline justify-between gap-2 pt-1">
                  <p className="text-sm font-bold text-[var(--color-text)]">Vista previa</p>
                  <p className="text-xs text-[var(--color-text-3)]">
                    {picked.rows.length.toLocaleString('es-CO')} fila(s) · {picked.headers.length} columna(s)
                  </p>
                </div>
                <DataTable headers={picked.headers} rows={picked.rows} />

                {/* ── Paso 3: guardar (barra fija abajo, siempre a la vista) ── */}
                <div ref={importBarRef}
                  className="ui-action-bar sticky bottom-0 z-20 -mx-4 px-4 pt-3 bg-[var(--color-surface)] border-t border-[var(--color-border)] shadow-[0_-6px_16px_-8px_rgba(15,23,42,0.18)] space-y-2">
                {importMode === 'append' ? (<>
                  <Button variant="success" fullWidth
                    onClick={() => void handleAppend()}
                    loading={appending}
                    disabled={!appendTargetId}
                    leftIcon={<Plus className="w-4 h-4" />}>
                    {appending ? 'Agregando filas…' : `Agregar ${picked.rows.length.toLocaleString('es-CO')} fila(s) a la tabla`}
                  </Button>
                  <Button variant="ghost" fullWidth onClick={resetUpload} disabled={appending}
                    className="text-[var(--color-text-3)]">
                    Cancelar
                  </Button>
                </>) : (<>
                  {/* Acción principal: importar y usar los datos dentro de la app */}
                  <Button variant="success" fullWidth
                    onClick={() => void handleImport()}
                    loading={importing}
                    disabled={creating || !sheetName.trim()}
                    leftIcon={<Database className="w-4 h-4" />}>
                    {importing ? 'Guardando tabla…' : 'Importar tabla a la app'}
                  </Button>
                  <div className="grid grid-cols-2 gap-2">
                    <Button variant="ghost" fullWidth
                      onClick={resetUpload}
                      disabled={creating || importing}
                      className="text-[var(--color-text-3)]">
                      Cancelar
                    </Button>
                    {/* Acción secundaria: además crear la Google Sheet en Drive */}
                    <Button variant="secondary" fullWidth
                      onClick={() => void handleCreate()}
                      loading={creating}
                      disabled={importing || !sheetName.trim()}
                      leftIcon={<FileSpreadsheet className="w-4 h-4" />}>
                      Y en Google Sheets
                    </Button>
                  </div>
                </>)}
                </div>

                {importMode === 'new' && (
                <p className="text-xs text-[var(--color-text-3)] text-center">
                  "Importar tabla a la app" guarda los datos para verlos y marcarlos aquí. "Y en Google Sheets" además crea la hoja en tu Drive.
                </p>
                )}
              </section>
            )}

                        </>)
            })()}

            {/* ── Hojas existentes ── */}
            {listTab === 'tablas' && (
            <section className="space-y-3 pt-1">
              <SectionHeader
                eyebrow="Tus tablas"
                title="Tablas importadas"
                subtitle={sheets.length > 0 ? `${sheets.length} tabla(s) · toca una para abrirla, ⭐ para hacerla principal` : undefined}
                actions={(loadingList || loadingView) ? <LoadingState inline size="sm" label="" /> : undefined}
              />

              {/* Buscador de tablas (aparece cuando hay más de una) */}
              {sheets.length > 1 && (
                <SearchField
                  value={sheetSearch}
                  onChange={setSheetSearch}
                  placeholder="Buscar tabla por nombre…"
                  aria-label="Buscar tabla por nombre"
                  clearLabel="Limpiar búsqueda"
                  boxClassName="rounded-xl"
                />
              )}

              {/* Cargando por primera vez: tarjetas de ejemplo en vez de un vacío */}
              {loadingList && sheets.length === 0 && <SkeletonList rows={3} label="Cargando tus tablas…" />}

              {/* No se pudo consultar el servidor */}
              {!loadingList && listFailed && sheets.length === 0 && (
                <ErrorState
                  title="No pudimos cargar tus tablas"
                  message="Revisa la conexión a internet. Si el servidor está iniciando, espera unos segundos y vuelve a intentar."
                  onRetry={() => void loadSheets()}
                />
              )}
              {!loadingList && listFailed && sheets.length > 0 && (
                <div role="status" className="flex items-start gap-2 p-3 rounded-[var(--radius-lg)] bg-amber-50 border border-amber-200 text-amber-900 text-sm">
                  <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
                  <span className="flex-1">Sin conexión con el servidor: solo ves las tablas guardadas en este equipo.</span>
                  <button type="button" onClick={() => void loadSheets()} className="font-semibold underline flex-shrink-0 min-h-[32px]">Reintentar</button>
                </div>
              )}

              {!loadingList && !listFailed && sheets.length === 0 && (
                <div className="space-y-3">
                  <EmptyState
                    icon={<FileText className="w-8 h-8 mx-auto" />}
                    title="Aún no hay tablas importadas"
                    description={dataImport ? 'Importa un CSV, Excel o PDF para consultarlo, marcar productos y traerlos a tus registros.' : 'Todavía no hay tablas para consultar. Cuando el administrador suba un documento, aparecerá aquí.'}
                  />
                  {dataImport ? (
                    <Button variant="primary" fullWidth leftIcon={<Upload className="w-4 h-4" />} onClick={() => setListTab('importar')}>
                      Importar mi primer documento
                    </Button>
                  ) : (
                    <p className="text-xs text-center text-[var(--color-text-2)]">Tu cargo no tiene permitido subir documentos. Pídelo al administrador.</p>
                  )}
                </div>
              )}

              {/* Sin coincidencias de búsqueda (pero sí hay tablas) */}
              {!loadingList && sheets.length > 0 && filteredSheets.length === 0 && (
                <EmptyState
                  icon={<Search className="w-8 h-8" />}
                  title={`Ninguna tabla se llama “${sheetSearch}”`}
                  description="Prueba con otra palabra o borra la búsqueda."
                  action={<Button variant="secondary" onClick={() => setSheetSearch('')}>Borrar búsqueda</Button>}
                />
              )}

              {/* Archivo para "Agregar Excel a esta tabla" (menú ⋮ de cada tabla) */}
              <input ref={appendFileRef} type="file" accept={ACCEPTED} className="hidden"
                onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ''; void onAppendFilePicked(f) }} />
              <div className="space-y-2.5">
                {[...filteredSheets].sort((a, b) => Number(b.id === primarySheetId) - Number(a.id === primarySheetId)).map((s) => {
                  const isPrimary = primarySheetId === s.id
                  const summary = columnSummary(s)
                  const menuItems: ActionMenuItem[] = [
                    { key: 'view', label: 'Abrir tabla', icon: <Eye className="w-4 h-4 text-[var(--color-primary)]" />, onSelect: () => void handleView(s) },
                    { key: 'cols', label: 'Columnas', icon: <SlidersHorizontal className="w-4 h-4 text-[var(--color-primary)]" />, onSelect: () => void openColumnConfig(s) },
                    ...(dataImport ? [{
                      key: 'append',
                      label: 'Agregar Excel a esta tabla',
                      icon: <Upload className="w-4 h-4 text-emerald-600" />,
                      onSelect: () => pickFileToAppend(s.id),
                    }] : []),
                    {
                      key: 'primary',
                      label: isPrimary ? 'Quitar como principal' : 'Hacer principal',
                      icon: <Star className={`w-4 h-4 ${isPrimary ? 'fill-amber-500 text-amber-500' : 'text-amber-500'}`} />,
                      onSelect: () => togglePrimarySheet(s),
                    },
                    ...(s.sheetUrl
                      ? [{ key: 'sheets', label: 'Abrir en Google Sheets', icon: <ExternalLink className="w-4 h-4 text-emerald-600" />, href: s.sheetUrl }]
                      : []),
                    ...(dataExport ? [                    {
                      key: 'download',
                      separatorBefore: true,
                      label: downloadingId === s.id ? 'Descargando…' : 'Descargar Excel',
                      icon: downloadingId === s.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4 text-[var(--color-primary)]" />,
                      onSelect: () => void handleDownload(s),
                      disabled: downloadingId === s.id,
                    },
                    {
                      key: 'download-marked',
                      label: 'Descargar solo marcados',
                      icon: <CheckCircle2 className="w-4 h-4 text-emerald-600" />,
                      onSelect: () => void handleDownload(s, 'marked'),
                      disabled: downloadingId === s.id,
                    },
                    {
                      key: 'download-pending',
                      label: 'Descargar solo pendientes',
                      icon: <AlertCircle className="w-4 h-4 text-amber-600" />,
                      onSelect: () => void handleDownload(s, 'pending'),
                      disabled: downloadingId === s.id,
                    },
                    ...(canSendWa ? [
                      { key: 'wa-all', label: 'Enviar por WhatsApp', icon: <MessageCircle className="w-4 h-4 text-[var(--color-wa)]" />, onSelect: () => void handleDownload(s, 'all', 'whatsapp'), disabled: downloadingId === s.id },
                      { key: 'wa-marked', label: 'Enviar marcados por WhatsApp', icon: <MessageCircle className="w-4 h-4 text-[var(--color-wa)]" />, onSelect: () => void handleDownload(s, 'marked', 'whatsapp'), disabled: downloadingId === s.id },
                      { key: 'wa-pending', label: 'Enviar pendientes por WhatsApp', icon: <MessageCircle className="w-4 h-4 text-[var(--color-wa)]" />, onSelect: () => void handleDownload(s, 'pending', 'whatsapp'), disabled: downloadingId === s.id },
                    ] : []),
                    ...(canSendEmail ? [
                      { key: 'mail-all', label: 'Enviar por correo', icon: <Mail className="w-4 h-4 text-sky-600" />, onSelect: () => setEmailAsk({ mode: 'all', sheet: s }), disabled: downloadingId === s.id },
                      { key: 'mail-marked', label: 'Enviar marcados por correo', icon: <Mail className="w-4 h-4 text-sky-600" />, onSelect: () => setEmailAsk({ mode: 'marked', sheet: s }), disabled: downloadingId === s.id },
                      { key: 'mail-pending', label: 'Enviar pendientes por correo', icon: <Mail className="w-4 h-4 text-sky-600" />, onSelect: () => setEmailAsk({ mode: 'pending', sheet: s }), disabled: downloadingId === s.id },
                    ] : []),
                    ] : []),
                    ...(s.syncPending && s.sheetUrl
                      ? [{
                        key: 'sync',
                        label: syncingId === s.id ? 'Sincronizando…' : 'Reintentar sincronización con Sheets',
                        icon: syncingId === s.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4 text-amber-600" />,
                        onSelect: () => void retrySync(s.id),
                        disabled: syncingId === s.id,
                      }]
                      : []),
                    {
                      key: 'delete',
                      label: deletingId === s.id ? 'Eliminando…' : 'Eliminar tabla',
                      icon: deletingId === s.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />,
                      onSelect: () => void handleDelete(s),
                      danger: true,
                      disabled: deletingId === s.id,
                      separatorBefore: true,
                    },
                  ]
                  return (
                    <SheetListCard
                      key={s.id}
                      sheet={s}
                      companyId={companyId}
                      isPrimary={isPrimary}
                      summary={summary}
                      menuItems={menuItems}
                      menuBusy={downloadingId === s.id || deletingId === s.id}
                      onOpen={() => void handleView(s)}
                      onTogglePrimary={() => togglePrimarySheet(s)}
                    />
                  )
                })}
              </div>
            </section>
            )}
          </div>
        )}
    </>
  )

  return (
    <>
      {Shell({ children: body })}
      {confirmUi}

      {/* ── Modal: destino para traer productos del documento a los registros ── */}
      {bringRows && (
        <div className="ui-overlay fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/55 p-0 sm:p-4">
          <div role="dialog" aria-modal="true"
            className="ui-sheet w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl shadow-2xl pb-[env(safe-area-inset-bottom)] max-h-[88vh] flex flex-col"
            style={{ backgroundColor: 'var(--color-surface)' }}
          >
            <div className="flex items-start gap-3 p-4 border-b border-[var(--color-border)]">
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold text-[var(--color-text-3)] uppercase tracking-wide">
                  Destino de productos
                </p>
                <h3 className="text-base font-bold text-[var(--color-text)] mt-0.5">
                  Traer {bringRows.length} producto(s)
                </h3>
              </div>
              <button onClick={() => setBringRows(null)} aria-label="Cerrar"
                className="flex-shrink-0 inline-flex items-center justify-center w-11 h-11 rounded-lg text-[var(--color-text)] hover:bg-gray-100 focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/40 focus-visible:outline-none transition-colors">
                <X size={20} aria-hidden="true" />
              </button>
            </div>

            <div className="overflow-y-auto px-4 py-4 space-y-4">
              <div className="flex items-start gap-2 p-3 rounded-[var(--radius-lg)] bg-[var(--color-primary-bg)] text-[var(--color-primary-dark)] text-xs border border-[var(--color-primary-bg)]">
                <PackagePlus className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <span>Se crearán los grupos de producto con la información del documento. Solo tendrás que agregar las fotos.</span>
              </div>

              {error && <ErrorState message={error} />}

              {/* Opción A: nuevo registro */}
              <section className="space-y-2.5">
                <h4 className="text-[10px] font-semibold text-[var(--color-text-3)] uppercase tracking-wide">Crear un registro nuevo</h4>
                {/* Select con todos los tipos de operación configurados */}
                <label className="block space-y-1.5">
                  <span className="text-xs font-semibold text-[var(--color-text-2)]">Tipo de operación</span>
                  <select
                    value={bringType}
                    onChange={(e) => setBringType(e.target.value)}
                    className="w-full rounded-[var(--radius)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5 text-sm text-[var(--color-text)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30"
                  >
                    {opTypes.map((t) => (
                      <option key={t.id} value={t.id}>{t.label}</option>
                    ))}
                  </select>
                </label>
                {/* Placa opcional del vehículo */}
                <Input
                  label="Placa del vehículo (opcional)"
                  value={bringPlate}
                  onChange={(e) => setBringPlate(e.target.value.toUpperCase())}
                  placeholder="EJ: ABC123"
                  className="uppercase"
                />
                <Button variant="primary" fullWidth
                  onClick={() => void confirmBring('new')}
                  loading={bringingBusy}
                  leftIcon={<FilePlus className="w-4 h-4" />}>
                  Crear registro con {bringRows.length} producto(s)
                </Button>
              </section>

              {/* Opción B: agregar a un registro existente (en proceso) */}
              {existingOps.length > 0 && (
                <section className="space-y-2.5 pt-3 border-t border-[var(--color-border)]">
                  <h4 className="text-[10px] font-semibold text-[var(--color-text-3)] uppercase tracking-wide">O agregar a un registro en proceso</h4>
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {existingOps.map((op) => (
                      <button key={op.trackingCode} onClick={() => void confirmBring(op.trackingCode)} disabled={bringingBusy}
                        className="w-full flex items-center gap-2.5 p-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] hover:border-[var(--color-primary)] hover:bg-[var(--color-primary-bg)] text-left disabled:opacity-50 transition-colors">
                        <PackagePlus className="w-4 h-4 text-[var(--color-primary)] flex-shrink-0" />
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-[var(--color-text)] truncate">{op.trackingCode}</p>
                          <p className="text-[10px] text-[var(--color-text-3)] truncate">
                            {opTypes.find((t) => t.id === op.operationType)?.label ?? op.operationType} · {op.operatorName}
                            {op.vehiclePlate ? ` · ${op.vehiclePlate}` : ''}
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Modal de selección de columnas adicionales (mobile-friendly) ── */}
      {extraColsModalOpen && viewing && (
        <div className="ui-overlay fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/55 p-0 sm:p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setExtraColsModalOpen(false) }}>
          <div role="dialog" aria-modal="true"
            className="ui-sheet w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl shadow-2xl pb-[env(safe-area-inset-bottom)] flex flex-col"
            style={{ backgroundColor: 'var(--color-surface)', maxHeight: '80vh' }}>
            {/* Cabecera */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--color-border)]">
              <div>
                <p className="text-[10px] font-semibold text-[var(--color-text-3)] uppercase tracking-wide">Mapeo de columnas</p>
                <h3 className="text-sm font-bold text-[var(--color-text)]">Columnas adicionales</h3>
              </div>
              <button onClick={() => setExtraColsModalOpen(false)}
                className="w-8 h-8 rounded-full bg-[var(--color-bg)] flex items-center justify-center text-[var(--color-text-3)] hover:text-[var(--color-text)] transition-colors"
                aria-label="Cerrar">
                <X className="w-4 h-4" />
              </button>
            </div>
            {/* Descripción */}
            <p className="px-4 pt-3 pb-1 text-xs text-[var(--color-text-2)]">
              Selecciona las columnas que se incluirán como información adicional al traer un producto. Puedes marcar varias.
            </p>
            {/* Lista de columnas como checkboxes táctiles */}
            <div className="overflow-y-auto flex-1 px-3 py-2 space-y-1">
              {viewing.headers.map((h, i) => {
                if (i === codeCol || i === descCol) return null
                const checked = extraCols.includes(i)
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      handleExtraColsChange((prev) =>
                        prev.includes(i) ? prev.filter((c) => c !== i) : [...prev, i]
                      )
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl border text-left transition-all ${
                      checked
                        ? 'bg-[var(--color-primary-bg)] border-[var(--color-primary)] text-[var(--color-primary)]'
                        : 'bg-[var(--color-bg)] border-[var(--color-border)] text-[var(--color-text)]'
                    }`}
                  >
                    <div className={`w-5 h-5 rounded-md border-2 flex items-center justify-center flex-shrink-0 transition-all ${
                      checked ? 'bg-[var(--color-primary)] border-[var(--color-primary)]' : 'border-[var(--color-border)]'
                    }`}>
                      {checked && (
                        <svg viewBox="0 0 10 8" className="w-3 h-3 text-white fill-none stroke-current stroke-2">
                          <polyline points="1,4 3.5,7 9,1" />
                        </svg>
                      )}
                    </div>
                    <span className="text-sm font-medium truncate">{h || `Columna ${i + 1}`}</span>
                    {checked && (
                      <span className="ml-auto text-[10px] font-semibold text-[var(--color-primary)] flex-shrink-0">✓</span>
                    )}
                  </button>
                )
              })}
            </div>
            {/* Botón confirmar */}
            <div className="px-4 py-3 border-t border-[var(--color-border)]">
              <Button variant="primary" fullWidth onClick={() => setExtraColsModalOpen(false)}>
                Listo ({extraCols.length} seleccionada{extraCols.length !== 1 ? 's' : ''})
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal GLOBAL: configurar las columnas que se traen de una tabla ── */}
      {colCfg && (
        <div className="ui-overlay fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/55 p-0 sm:p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setColCfg(null) }}>
          <div role="dialog" aria-modal="true"
            className="ui-sheet w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl shadow-2xl pb-[env(safe-area-inset-bottom)] flex flex-col"
            style={{ backgroundColor: 'var(--color-surface)', maxHeight: '85vh' }}>
            <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-[var(--color-border)]">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold text-[var(--color-text-3)] uppercase tracking-wide">Columnas a traer</p>
                <h3 className="text-sm font-bold text-[var(--color-text)] truncate">{colCfg.sheet.sheetName}</h3>
              </div>
              <button onClick={() => setColCfg(null)} aria-label="Cerrar"
                className="flex-shrink-0 w-8 h-8 rounded-full bg-[var(--color-bg)] flex items-center justify-center text-[var(--color-text-3)] hover:text-[var(--color-text)]">
                <X className="w-4 h-4" />
              </button>
            </div>

            {colCfg.loading ? (
              <div className="p-8"><LoadingState label="Cargando columnas…" /></div>
            ) : colCfg.headers.length === 0 ? (
              <div className="p-6 text-center text-sm text-[var(--color-text-3)]">No se pudieron leer las columnas de esta tabla.</div>
            ) : (
              <>
                <div className="overflow-y-auto px-4 py-4 space-y-4">
                  <p className="text-[11px] text-[var(--color-text-2)]">
                    Esta configuración se guarda para esta tabla y se aplica <strong>cada vez</strong> que traigas
                    un producto o item de ella a un registro.
                  </p>

                  {/* Columna del código */}
                  <label className="space-y-1.5 block">
                    <span className="text-xs font-semibold text-[var(--color-text-2)]">Código / Nombre del producto</span>
                    <select value={colCfg.codeCol}
                      onChange={(e) => setColCfg((p) => p && ({ ...p, codeCol: Number(e.target.value), extraCols: p.extraCols.filter((c) => c !== Number(e.target.value)) }))}
                      className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5 text-sm">
                      {colCfg.headers.map((h, i) => <option key={i} value={i}>{h || `Columna ${i + 1}`}</option>)}
                    </select>
                  </label>

                  {/* Columna de descripción */}
                  <label className="space-y-1.5 block">
                    <span className="text-xs font-semibold text-[var(--color-text-2)]">Descripción principal</span>
                    <select value={colCfg.descCol}
                      onChange={(e) => { const v = Number(e.target.value); setColCfg((p) => p && ({ ...p, descCol: v, extraCols: v >= 0 ? p.extraCols.filter((c) => c !== v) : p.extraCols })) }}
                      className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5 text-sm">
                      <option value={-1}>— ninguna —</option>
                      {colCfg.headers.map((h, i) => <option key={i} value={i}>{h || `Columna ${i + 1}`}</option>)}
                    </select>
                  </label>

                  {/* Qué significa el número que se marca en cada producto */}
                  <div className="space-y-1.5" role="radiogroup" aria-label="Qué significa la cantidad marcada">
                    <span className="text-xs font-semibold text-[var(--color-text-2)]">El número que marcas en cada producto es…</span>
                    {([
                      ['pieces', 'Piezas que trae el producto', 'Indicativo: en cuántas piezas o bultos llega. Marcado = recibido. Filtros: Pendientes / Recibidos.'],
                      ['expected', 'Unidades a contar', 'Se compara con una columna de la DATA: incompleto, completo o sobrante.'],
                    ] as Array<[QtyMode, string, string]>).map(([value, title, hint]) => (
                      <button key={value} type="button" role="radio" aria-checked={colCfg.qtyMode === value}
                        onClick={() => setColCfg((p) => p && ({ ...p, qtyMode: value }))}
                        className={`w-full flex items-start gap-2.5 p-2.5 rounded-xl border text-left transition-colors ${colCfg.qtyMode === value
                          ? 'border-[var(--color-primary)] bg-[var(--color-primary-bg)]'
                          : 'border-[var(--color-border)] bg-[var(--color-surface)]'}`}>
                        <span className={`mt-0.5 w-4 h-4 rounded-full border-2 flex-shrink-0 ${colCfg.qtyMode === value ? 'border-[var(--color-primary)] bg-[var(--color-primary)] shadow-[inset_0_0_0_3px_white]' : 'border-[var(--color-border)]'}`} />
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold text-[var(--color-text)]">{title}</span>
                          <span className="block text-[10px] text-[var(--color-text-3)]">{hint}</span>
                        </span>
                      </button>
                    ))}
                  </div>

                  {/* Columna de cantidad esperada: solo cuando se cuentan unidades */}
                  {colCfg.qtyMode === 'expected' && (
                  <label className="space-y-1.5 block">
                    <span className="text-xs font-semibold text-[var(--color-text-2)]">Columna con la cantidad esperada</span>
                    <select value={colCfg.expectedCol}
                      onChange={(e) => { const v = Number(e.target.value); setColCfg((p) => p && ({ ...p, expectedCol: v })) }}
                      className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5 text-sm">
                      <option value={-1}>— ninguna —</option>
                      {colCfg.headers.map((h, i) => <option key={i} value={i}>{h || `Columna ${i + 1}`}</option>)}
                    </select>
                    <span className="block text-[10px] text-[var(--color-text-3)]">
                      Cada producto muestra "marcado X de Y" en verde (completo), amarillo (incompleto) o rojo (sobrante).
                    </span>
                  </label>
                  )}

                  {/* Columnas adicionales */}
                  <div className="space-y-1.5">
                    <span className="text-xs font-semibold text-[var(--color-text-2)]">Columnas adicionales a traer</span>
                    <p className="text-[10px] text-[var(--color-text-3)]">Marca cuáles se añaden como "Encabezado: valor". El número indica el orden.</p>
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {colCfg.headers.map((h, i) => {
                        if (i === colCfg.codeCol || i === colCfg.descCol) return null
                        const selected = colCfg.extraCols.includes(i)
                        const order = colCfg.extraCols.indexOf(i)
                        return (
                          <button key={i} type="button"
                            onClick={() => setColCfg((p) => p && ({
                              ...p,
                              extraCols: p.extraCols.includes(i) ? p.extraCols.filter((c) => c !== i) : [...p.extraCols, i],
                            }))}
                            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors flex items-center gap-1 ${
                              selected ? 'bg-[var(--color-primary)] border-[var(--color-primary)] text-white'
                                : 'bg-[var(--color-surface)] border-[var(--color-border)] text-[var(--color-text-2)] hover:border-[var(--color-primary)]/40'
                            }`}>
                            {selected && <span className="text-[9px] font-bold">{order + 1}</span>}
                            {h || `Columna ${i + 1}`}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </div>
                <div className="px-4 py-3 border-t border-[var(--color-border)] flex items-center gap-2">
                  <Button variant="secondary" onClick={() => setColCfg(null)}>Cancelar</Button>
                  <Button variant="primary" fullWidth className="flex-1" onClick={saveColumnConfig}
                    leftIcon={<Save className="w-4 h-4" />}>
                    Guardar y aplicar
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Enviar el Excel por WhatsApp (solo con descarga y envío de documentos por WhatsApp permitidos) */}
      {waExport && canSendWa && (
        <SendExcelWhatsAppModal prep={waExport.prep} sheetName={waExport.sheetName} modeLabel={waExport.modeLabel} onClose={() => setWaExport(null)} />
      )}
      {/* Enviar la tabla por correo: se escriben uno o varios correos */}
      {canSendEmail && (
        <EmailRecipientsModal open={emailAsk !== null} companyId={companyId ?? ''}
          title={emailAsk ? `Enviar ${emailAsk.mode === 'all' ? 'la tabla' : DOWNLOAD_MODE_LABEL[emailAsk.mode].toLowerCase()} por correo` : 'Enviar por correo'}
          onClose={() => setEmailAsk(null)}
          onSend={(emails) => {
            const ask = emailAsk
            setEmailAsk(null)
            if (!ask) return
            if (ask.sheet) void handleDownload(ask.sheet, ask.mode, 'email', emails)
            else void downloadViewing(ask.mode, 'email', emails)
          }} />
      )}
    </>
  )
}
