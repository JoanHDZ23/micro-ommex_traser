/**
 * Traduce errores técnicos (a veces en inglés, de librerías o del servidor) a
 * mensajes en lenguaje simple para el operario. Solo presentación: el error
 * original se conserva para mostrarlo pequeño como "detalle".
 */
export interface FriendlyError {
  title: string
  message: string
  /** Mensaje original, si se tradujo (para "Detalle"). */
  detail?: string
}

const RULES: Array<{ test: RegExp; title: string; message: string }> = [
  {
    test: /invalid pdf|pdf structure|password|encrypted/i,
    title: 'No pudimos leer este PDF',
    message: 'Puede estar dañado, protegido o ser una foto escaneada sin texto. Prueba con el Excel o CSV original.',
  },
  {
    test: /ninguna tabla|no table|sin datos|empty/i,
    title: 'No encontramos una tabla en el documento',
    message: 'Revisa que la primera fila tenga los encabezados (Código, Descripción…) y que haya datos debajo.',
  },
  {
    test: /unsupported|not supported|formato no|tipo de archivo/i,
    title: 'Ese tipo de archivo no se puede leer',
    message: 'Usa un archivo CSV, Excel (.xlsx o .xls) o un PDF que tenga tablas.',
  },
  {
    test: /failed to fetch|network|sin conexi[oó]n|conexi[oó]n estable/i,
    title: 'Sin conexión con el servidor',
    message: 'Revisa la conexión a internet e inténtalo de nuevo.',
  },
  {
    test: /\b5\d\d\b|servidor|timeout|tiempo de espera/i,
    title: 'El servidor no respondió',
    message: 'Puede estar iniciando. Espera unos segundos e inténtalo de nuevo.',
  },
  {
    test: /habilitada|\b403\b/i,
    title: 'La función no está activa para tu empresa',
    message: 'Pídele al administrador que active "Documentos a Sheets" en Configuración.',
  },
]

export function friendlyError(raw: string | null | undefined, fallbackTitle = 'Algo salió mal'): FriendlyError {
  const msg = (raw ?? '').trim()
  for (const r of RULES) {
    if (r.test.test(msg)) return { title: r.title, message: r.message, detail: msg || undefined }
  }
  return { title: fallbackTitle, message: msg || 'Inténtalo de nuevo.' }
}
