/**
 * Soporte de "modo demo / sin backend" para la herramienta de tablas.
 *
 * - Parseo de CSV y Excel en el navegador (para previsualizar aunque el backend
 *   no esté disponible).
 * - Persistencia de tablas importadas en localStorage, para poder importarlas y
 *   visualizarlas desde la app sin servidor (útil para pruebas).
 *
 * CSV, Excel y PDF (de texto) se parsean en el navegador. Los PDF escaneados
 * (imágenes) no tienen texto extraíble y requieren otro flujo.
 */

import * as XLSX from 'xlsx'
import type { CompanySheet, ParsedTable, SheetData, SheetLookupResult, SheetSearchItem, SheetSearchResult } from './api'

const STORAGE_KEY = 'ommex_local_tables_v1'
const SNAPSHOT_KEY = 'ommex_sheet_snapshots_v1'

export function isPdf(fileName: string, mimeType?: string): boolean {
  return fileName.toLowerCase().endsWith('.pdf') || (mimeType ?? '').includes('pdf')
}

/**
 * Parsea un PDF de texto en el navegador usando pdfjs-dist.
 * Extrae los items con coordenadas, agrupa por fila (misma Y) y asigna
 * columnas por la posición X de la fila con más celdas.
 */
export async function parsePdfLocally(file: File): Promise<ParsedTable> {
  const pdfjs = await import('pdfjs-dist')
  // Worker servido por Vite a partir del paquete (sin CDN externo).
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

  const data = new Uint8Array(await file.arrayBuffer())
  const pdf = await pdfjs.getDocument({ data }).promise

  interface Item { str: string; x: number; y: number }
  const allRows: Item[][] = []

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p)
    const content = await page.getTextContent()
    const items: Item[] = []
    for (const it of content.items as Array<{ str?: string; transform?: number[] }>) {
      const text = (it.str ?? '').trim()
      if (!text || !it.transform) continue
      items.push({ str: text, x: it.transform[4], y: it.transform[5] })
    }
    const Y_TOL = 3
    items.sort((a, b) => b.y - a.y || a.x - b.x)
    const rows: Item[][] = []
    for (const it of items) {
      const last = rows[rows.length - 1]
      if (last && Math.abs(last[0].y - it.y) <= Y_TOL) last.push(it)
      else rows.push([it])
    }
    for (const r of rows) { r.sort((a, b) => a.x - b.x); allRows.push(r) }
  }

  if (allRows.length === 0) {
    throw new Error('El PDF no contiene texto extraíble. Si es escaneado, usa CSV o Excel.')
  }

  const template = allRows.reduce((best, r) => (r.length > best.length ? r : best), allRows[0])
  const colStarts = template.map((c) => c.x)
  const assign = (x: number) => {
    let bi = 0, bd = Infinity
    for (let i = 0; i < colStarts.length; i++) {
      const d = Math.abs(colStarts[i] - x)
      if (d < bd) { bd = d; bi = i }
    }
    return bi
  }
  const numCols = Math.max(colStarts.length, 1)
  const matrix: string[][] = allRows.map((row) => {
    const cells = new Array<string>(numCols).fill('')
    for (const it of row) {
      const c = assign(it.x)
      cells[c] = cells[c] ? `${cells[c]} ${it.str}` : it.str
    }
    return cells
  })

  const cleaned = matrix.filter((r) => r.some((c) => c !== ''))
  if (cleaned.length === 0) return { headers: [], rows: [] }
  const headers = cleaned[0]
  const rows = cleaned.slice(1)
  const width = Math.max(headers.length, ...rows.map((r) => r.length))
  const pad = (r: string[]) => {
    const out = r.slice(0, width)
    while (out.length < width) out.push('')
    return out
  }
  return { headers: pad(headers), rows: rows.map(pad) }
}

/** Parsea un archivo CSV/XLSX en el navegador a { headers, rows }. */
/**
 * Texto de un CSV respetando tildes y eñes: UTF-8 (con o sin BOM) y, si no es
 * UTF-8 válido, Windows-1252 (el «CSV» clásico de Excel en español).
 */
export function decodeCsv(bytes: Uint8Array): string {
  let u = bytes
  if (u[0] === 0xef && u[1] === 0xbb && u[2] === 0xbf) u = u.subarray(3)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(u)
  } catch {
    return new TextDecoder('windows-1252').decode(u)
  }
}

export async function parseFileLocally(file: File): Promise<ParsedTable> {
  const buffer = await file.arrayBuffer()
  // SheetJS lee los bytes de un CSV como Latin-1 y rompe el UTF-8 («CÃ³digo»).
  const isCsv = /\.(csv|txt)$/i.test(file.name) || /csv|text\/plain/i.test(file.type)
  const wb = isCsv
    ? XLSX.read(decodeCsv(new Uint8Array(buffer)), { type: 'string' })
    : XLSX.read(buffer, { type: 'array' })
  const firstSheet = wb.SheetNames[0]
  if (!firstSheet) return { headers: [], rows: [] }
  const sheet = wb.Sheets[firstSheet]
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: false, defval: '' })

  const cleaned = matrix
    .map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c)).trim()))
    .filter((r) => r.some((c) => c !== ''))

  if (cleaned.length === 0) return { headers: [], rows: [] }
  const headers = cleaned[0]
  const rows = cleaned.slice(1)
  const width = Math.max(headers.length, ...rows.map((r) => r.length))
  const pad = (r: string[]) => {
    const out = r.slice(0, width)
    while (out.length < width) out.push('')
    return out
  }
  return { headers: pad(headers), rows: rows.map(pad) }
}

interface LocalTable {
  id: string
  companyId: string
  sheetName: string
  sourceFileName: string
  columns: string[]
  rows: string[][]
  rowCount: number
  rowsTruncated: boolean
  createdAt: string
}

interface CachedSheetSnapshot {
  id: string
  companyId: string
  sheetName: string
  sourceFileName: string
  headers: string[]
  rows: string[][]
  rowCount: number
  rowsTruncated: boolean
  createdAt: string
  cachedAt: string
}

function readAll(): LocalTable[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as LocalTable[]) : []
  } catch { return [] }
}

function writeAll(tables: LocalTable[]) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(tables)) } catch { /* cuota llena */ }
}

function readSnapshots(): CachedSheetSnapshot[] {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY)
    return raw ? (JSON.parse(raw) as CachedSheetSnapshot[]) : []
  } catch { return [] }
}

function writeSnapshots(items: CachedSheetSnapshot[]): boolean {
  try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(items)); return true } catch { return false /* cuota llena */ }
}

const genId = () => Math.random().toString(36).slice(2, 12)

/** Guarda una tabla localmente y devuelve su metadata (como CompanySheet). */
export function saveLocalTable(
  companyId: string,
  sheetName: string,
  sourceFileName: string,
  table: ParsedTable,
): CompanySheet {
  const all = readAll()
  const record: LocalTable = {
    id: genId(),
    companyId,
    sheetName,
    sourceFileName,
    columns: table.headers,
    rows: table.rows,
    rowCount: table.rows.length,
    rowsTruncated: false,
    createdAt: new Date().toISOString(),
  }
  writeAll([record, ...all])
  const { rows: _omit, ...meta } = record
  return meta as CompanySheet
}

/** Lista las tablas locales de una empresa (metadata, sin filas). */
export function listLocalTables(companyId: string): CompanySheet[] {
  return readAll()
    .filter((t) => t.companyId === companyId)
    .map(({ rows: _omit, ...meta }) => meta as CompanySheet)
}

/** Devuelve los datos completos de una tabla local. */
export function getLocalTable(companyId: string, id: string): SheetData | null {
  const t = readAll().find((x) => x.id === id && x.companyId === companyId)
  if (!t) return null
  return {
    id: t.id,
    sheetName: t.sheetName,
    sourceFileName: t.sourceFileName,
    headers: t.columns,
    rows: t.rows,
    rowCount: t.rowCount,
    rowsTruncated: t.rowsTruncated,
    createdAt: t.createdAt,
  }
}

/** Guarda una copia local utilizable de una tabla remota para búsquedas offline. */
export function cacheSheetData(companyId: string, data: SheetData): boolean {
  const all = readSnapshots().filter((x) => !(x.companyId === companyId && x.id === data.id))
  const record: CachedSheetSnapshot = {
    id: data.id,
    companyId,
    sheetName: data.sheetName,
    sourceFileName: data.sourceFileName,
    headers: data.headers ?? [],
    rows: data.rows ?? [],
    rowCount: data.rowCount ?? (data.rows ?? []).length,
    rowsTruncated: data.rowsTruncated === true,
    createdAt: data.createdAt,
    cachedAt: new Date().toISOString(),
  }
  // Si el almacenamiento del navegador se llena, se conservan menos copias
  // (la recién guardada primero) en vez de no guardar ninguna.
  for (const keep of [25, 5, 1]) {
    if (writeSnapshots([record, ...all].slice(0, keep))) return true
  }
  return false
}

/** Fecha y tamaño de la copia sin conexión de una tabla (null si no hay). */
export function getSnapshotInfo(companyId: string, id: string): { cachedAt: string; rowCount: number; rows: number } | null {
  const s = readSnapshots().find((x) => x.companyId === companyId && x.id === id)
  return s ? { cachedAt: s.cachedAt, rowCount: s.rowCount, rows: s.rows.length } : null
}

/** Devuelve una tabla utilizable offline: primero local, luego snapshot remoto cacheado. */
export function getOfflineSheetData(companyId: string, id: string): SheetData | null {
  const local = getLocalTable(companyId, id)
  if (local) return local
  const cached = readSnapshots().find((x) => x.companyId === companyId && x.id === id)
  if (!cached) return null
  return {
    id: cached.id,
    sheetName: cached.sheetName,
    sourceFileName: cached.sourceFileName,
    headers: cached.headers,
    rows: cached.rows,
    rowCount: cached.rowCount,
    rowsTruncated: cached.rowsTruncated,
    createdAt: cached.createdAt,
    source: 'stored',
  }
}

function normalize(value: string): string {
  return (value ?? '').trim().toLowerCase()
}

function buildItem(row: string[], headers: string[], rowIndex: number, codeColumn: number, descColumn: number): SheetSearchItem {
  const data: Record<string, string> = {}
  headers.forEach((header, index) => {
    data[header || `Columna ${index + 1}`] = row[index] ?? ''
  })
  return {
    rowIndex,
    code: row[codeColumn] ?? '',
    descripcion: descColumn >= 0 ? (row[descColumn] ?? '') : '',
    row,
    data,
  }
}

/** Busca en la copia offline de una tabla (local o cacheada desde servidor). */
export function searchOfflineSheet(params: {
  companyId: string
  sheetId: string
  q: string
  codeColumn?: number
  descColumn?: number
  limit?: number
  /** Buscar SOLO en esta columna (índice); sin valor o -1 = código, descripción y resto. */
  column?: number
}): SheetSearchResult | null {
  const sheet = getOfflineSheetData(params.companyId, params.sheetId)
  if (!sheet) return null
  const onlyCol = typeof params.column === 'number' && params.column >= 0 ? params.column : -1

  const q = normalize(params.q)
  const codeColumn = params.codeColumn ?? 0
  const descColumn = params.descColumn ?? -1
  const limit = Math.max(1, params.limit ?? 25)
  if (!q) {
    return { results: [], total: 0, headers: sheet.headers ?? [], sheetName: sheet.sheetName }
  }

  // Recorrido eficiente para no congelar el hilo principal con tablas grandes
  // (móvil): se calcula el score con el mínimo trabajo por fila y el costoso
  // `row.join(' ')` solo se hace como ÚLTIMO recurso (cuando no hubo match por
  // código ni descripción). Antes se unía toda la fila SIEMPRE, lo que con
  // miles de filas bloqueaba la app al teclear/vincular.
  const rows = sheet.rows ?? []
  const headers = sheet.headers ?? []
  const ranked: Array<{ score: number; rowIndex: number; row: string[] }> = []

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex]
    const code = normalize(row[codeColumn] ?? '')
    const desc = descColumn >= 0 ? normalize(row[descColumn] ?? '') : ''
    let score = 0

    if (onlyCol >= 0) {
      // Búsqueda en una columna elegida: solo cuenta esa celda.
      const v = normalize(row[onlyCol] ?? '')
      score = v === q ? 1000 : v.startsWith(q) ? 700 : v.includes(q) ? 500 : 0
    } else if (code === q) score = 1000
    else if (code.startsWith(q)) score = 700
    else if (code.includes(q)) score = 500
    else if (desc.startsWith(q)) score = 350
    else if (desc.includes(q)) score = 250
    else {
      // Último recurso: buscar en el resto de columnas sin crear un string
      // gigante (some + includes corta en el primer match).
      for (let c = 0; c < row.length; c++) {
        if (c === codeColumn || c === descColumn) continue
        if (normalize(row[c] ?? '').includes(q)) { score = 100; break }
      }
    }

    if (score > 0) ranked.push({ score, rowIndex, row })
  }

  ranked.sort((a, b) => b.score - a.score || a.rowIndex - b.rowIndex)
  // `buildItem` (crea el objeto `data` con todas las columnas) solo para los
  // resultados que se devuelven, no para todas las coincidencias.
  return {
    results: ranked.slice(0, limit).map((entry) => buildItem(entry.row, headers, entry.rowIndex, codeColumn, descColumn)),
    total: ranked.length,
    headers,
    sheetName: sheet.sheetName,
  }
}

/** Busca coincidencia exacta en la copia offline de una tabla. */
export function lookupOfflineSheet(params: {
  companyId: string
  sheetId: string
  code: string
  codeColumn?: number
  descColumn?: number
}): SheetLookupResult | null {
  const sheet = getOfflineSheetData(params.companyId, params.sheetId)
  if (!sheet) return null

  const codeColumn = params.codeColumn ?? 0
  const descColumn = params.descColumn ?? -1
  const target = normalize(params.code)
  const row = (sheet.rows ?? []).find((item) => normalize(item[codeColumn] ?? '') === target)
  if (!row) {
    return {
      found: false,
      sheetName: sheet.sheetName,
      headers: sheet.headers ?? [],
    }
  }

  const data: Record<string, string> = {}
  ;(sheet.headers ?? []).forEach((header, index) => {
    data[header || `Columna ${index + 1}`] = row[index] ?? ''
  })
  return {
    found: true,
    sheetName: sheet.sheetName,
    headers: sheet.headers ?? [],
    row,
    code: row[codeColumn] ?? '',
    descripcion: descColumn >= 0 ? (row[descColumn] ?? '') : '',
    data,
  }
}

/** Actualiza las filas de una tabla local. */
export function updateLocalTableRows(companyId: string, id: string, rows: string[][], headers?: string[]): boolean {
  const all = readAll()
  const idx = all.findIndex((x) => x.id === id && x.companyId === companyId)
  if (idx === -1) return false
  all[idx].rows = rows
  all[idx].rowCount = rows.length
  if (headers) all[idx].columns = headers
  writeAll(all)
  return true
}

/** Elimina una tabla local. Devuelve true si existía. */
export function deleteLocalTable(companyId: string, id: string): boolean {
  const all = readAll()
  const next = all.filter((x) => !(x.id === id && x.companyId === companyId))
  if (next.length === all.length) return false
  writeAll(next)
  return true
}

/** Todas las tablas consultables sin conexión de la empresa (del dispositivo y copias guardadas). */
export function listOfflineTables(companyId: string): Array<SheetData & { deviceOnly: boolean }> {
  const out: Array<SheetData & { deviceOnly: boolean }> = []
  const seen = new Set<string>()
  for (const t of listLocalTables(companyId)) {
    const d = getLocalTable(companyId, t.id)
    if (d) { out.push({ ...d, deviceOnly: true }); seen.add(d.id) }
  }
  for (const c of readSnapshots()) {
    if (c.companyId !== companyId || seen.has(c.id)) continue
    const d = getOfflineSheetData(companyId, c.id)
    if (d) out.push({ ...d, deviceOnly: false })
  }
  return out
}
