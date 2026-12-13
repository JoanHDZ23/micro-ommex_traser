/**
 * Lógica pura (sin red ni React) para enviar un Excel por WhatsApp: selección de columnas
 * (privacidad, Ley 1581), nombre del archivo, tope de tamaño, base64 y mensajes de error claros.
 */

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
/** Tope del servidor para el archivo (10 MB). */
export const MAX_FILE_BYTES = 10 * 1024 * 1024
/** Tope de caracteres del mensaje que acompaña al archivo. */
export const MAX_CAPTION = 1000

/** Tabla ya armada para exportar (la misma que se descarga), antes de generar el .xlsx. */
export interface ExportPrep {
  headers: string[]
  rows: string[][]
  /** Índices (en `rows`) de las filas marcadas. */
  markedRows: Set<number>
  /** Columna de "Cantidad marcada" (en negrita en las filas marcadas). */
  boldMarkedColumn: number
  /** Columnas que siempre van como texto (p. ej. el código). */
  textColumns?: Set<number>
  /** Nombre base del archivo, sin extensión. */
  baseName: string
  /** Cuántas columnas son del documento original (las demás son de la app: cantidad, estado…). */
  originalWidth: number
}

/** Entrada lista para `buildStyledXlsx` con solo las columnas elegidas (en su orden original). */
export interface SelectedExport {
  headers: string[]
  rows: string[][]
  markedRows: Set<number>
  boldMarkedColumn?: number
  textColumns?: Set<number>
}

export function selectColumns(prep: ExportPrep, include: readonly number[]): SelectedExport {
  const keep = [...new Set(include)].filter((i) => i >= 0 && i < prep.headers.length).sort((a, b) => a - b)
  const remap = new Map(keep.map((old, i) => [old, i]))
  const text = prep.textColumns ? new Set([...prep.textColumns].filter((c) => remap.has(c)).map((c) => remap.get(c)!)) : undefined
  return {
    headers: keep.map((i) => prep.headers[i]),
    rows: prep.rows.map((r) => keep.map((i) => r[i] ?? '')),
    markedRows: prep.markedRows,
    boldMarkedColumn: remap.get(prep.boldMarkedColumn),
    textColumns: text && text.size ? text : undefined,
  }
}

/** Nombre de archivo seguro y con extensión .xlsx (máx. 80 caracteres sin la extensión). */
export function sanitizeFileName(name: string, fallback = 'documento'): string {
  const base = name.trim().replace(/\.xlsx$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80)
  return `${base || fallback}.xlsx`
}

/** Tamaño aproximado que tendrá el JSON en base64 a partir de los bytes del archivo. */
export const base64Size = (bytes: number) => Math.ceil(bytes / 3) * 4

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** Convierte un Blob en base64 (sin el prefijo data:). Por trozos para no desbordar la pila. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  return btoa(bin)
}

export function defaultCaption(sheetName: string, modeLabel: string, rowCount: number): string {
  const filas = `${rowCount.toLocaleString('es-CO')} fila${rowCount === 1 ? '' : 's'}`
  const parte = modeLabel && modeLabel !== 'Todo' ? ` (${modeLabel.toLowerCase()})` : ''
  return `Tabla "${sheetName}"${parte}: ${filas}.`
}

export type SendErrorKind =
  | 'no-destination' | 'send-failed' | 'unavailable' | 'disconnected' | 'too-large' | 'unsupported' | 'forbidden' | 'rate-limit' | 'not-deployed' | 'network' | 'unconfirmed' | 'other'

export interface SendErrorView {
  kind: SendErrorKind
  message: string
  /** Se puede volver a pulsar "Enviar" sin riesgo de duplicar (el servidor no llegó a enviar). */
  retry: boolean
  /** No se sabe si llegó: hay que revisar el chat antes de reenviar. */
  ambiguous: boolean
}

type Failure = { status?: number; httpStatus?: number; code?: string; message?: string; details?: { retryAfterSeconds?: number } | null; result?: { code?: string; message?: string; details?: { retryAfterSeconds?: number } | null } | null; name?: string }

/** Mensaje claro (sin errores técnicos) para cada fallo del envío de un archivo por WhatsApp. */
export function describeSendError(err: unknown): SendErrorView {
  const e = (err ?? {}) as Failure
  const status = e.httpStatus ?? e.status
  const code = e.code ?? e.result?.code
  const msg = e.message ?? ''
  if (e.name === 'NetworkError' || (status === undefined && /sin señal|sin conexi[oó]n|network|failed to fetch/i.test(msg))) {
    return { kind: 'network', message: 'Sin conexión: no se pudo enviar. Revisa tu señal e inténtalo de nuevo.', retry: true, ambiguous: false }
  }
  if (status === 404 && !code) {
    return { kind: 'not-deployed', message: 'Este servidor todavía no permite enviar archivos por WhatsApp. Puedes descargar el Excel y compartirlo desde tu teléfono.', retry: false, ambiguous: false }
  }
  if (status === 413 || code === 'FILE_TOO_LARGE') {
    return { kind: 'too-large', message: 'El archivo es demasiado grande (máximo 10 MB). Quita columnas o envía solo los marcados, los pendientes o lo filtrado.', retry: false, ambiguous: false }
  }
  if (status === 415 || code === 'UNSUPPORTED_FILE') {
    return { kind: 'unsupported', message: 'WhatsApp solo admite archivos Excel, CSV o PDF. Vuelve a generar el archivo.', retry: false, ambiguous: false }
  }
  if (code === 'DESTINATION_NOT_ALLOWED') {
    return { kind: 'no-destination', message: 'Ese destino no está permitido. Elige uno de los destinos guardados de la empresa.', retry: false, ambiguous: false }
  }
  if (code === 'NO_DESTINATION') {
    return { kind: 'no-destination', message: 'La empresa no tiene un destino de WhatsApp configurado. Pide al administrador que lo configure.', retry: false, ambiguous: false }
  }
  if (status === 502 || code === 'WHATSAPP_SEND_FAILED') {
    return { kind: 'send-failed', message: 'WhatsApp no pudo entregar el archivo. Revisa que tu WhatsApp siga conectado e inténtalo de nuevo.', retry: true, ambiguous: false }
  }
  if (status === 503 || code === 'SETTINGS_UNAVAILABLE') {
    return { kind: 'unavailable', message: 'El servidor no pudo comprobar los permisos de la empresa. Inténtalo de nuevo en unos minutos.', retry: true, ambiguous: false }
  }
  if (status === 403 || code === 'FEATURE_DISABLED') {
    return { kind: 'forbidden', message: 'Tu cargo o tu empresa no tienen permitido enviar documentos por WhatsApp. Pídelo al administrador.', retry: false, ambiguous: false }
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    const secs = e.details?.retryAfterSeconds ?? e.result?.details?.retryAfterSeconds
    const when = typeof secs === 'number' && secs > 0 ? ` Podrás volver a enviar en unos ${Math.max(1, Math.ceil(secs / 60))} min.` : ' Inténtalo más tarde.'
    return { kind: 'rate-limit', message: `Llegaste al límite de 10 envíos de archivos por hora.${when}`, retry: false, ambiguous: false }
  }
  if (status === 409 || code === 'WHATSAPP_DISCONNECTED' || /desconect|no est[aá] vinculad|no conectad/i.test(msg)) {
    return { kind: 'disconnected', message: 'Tu WhatsApp está desconectado. Vincúlalo en Configuración y vuelve a enviar.', retry: true, ambiguous: false }
  }
  if (/revisa el chat|tardando m[aá]s|no se pudo confirmar/i.test(msg)) {
    return { kind: 'unconfirmed', message: 'No se pudo confirmar el envío. Revisa el chat de WhatsApp antes de reenviar para no duplicarlo.', retry: false, ambiguous: true }
  }
  return { kind: 'other', message: 'No se pudo enviar el archivo. Inténtalo de nuevo en unos minutos.', retry: true, ambiguous: false }
}

/** Destino elegido: un destino guardado de la empresa o un número escrito. Vacío = destino por defecto del servidor. */
export function resolveDestination(selected: string, typed: string, normalize: (s: string) => string): { to?: string; error?: string } {
  if (typed.trim()) {
    const n = normalize(typed)
    if (!n) return { error: 'El número no es válido. Escríbelo con el código de país o como celular de 10 dígitos.' }
    return { to: n }
  }
  return selected ? { to: selected } : {}
}
