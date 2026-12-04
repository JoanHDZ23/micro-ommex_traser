/**
 * Lógica pura del envío por WhatsApp como trabajo (sin red ni React), para
 * poder probarla: crear el trabajo, consultar su estado y verificar que la
 * cuenta de WhatsApp esté conectada antes de enviar.
 */

export type WaStatus = 'disconnected' | 'connecting' | 'qr' | 'open'

export interface JobView {
  jobId?: string
  /** 'queued' = lo hará el otro servidor (el que tiene WhatsApp conectado). */
  state?: 'queued' | 'running' | 'done' | 'error'
  httpStatus?: number
  result?: unknown
}

export interface JobDeps {
  post: () => Promise<unknown>
  poll: (jobId: string) => Promise<JobView>
  sleep: (ms: number) => Promise<void>
  now: () => number
  /** Error de red/timeout (la consulta se repite; el envío sigue en el servidor). */
  isNetworkError: (err: unknown) => boolean
  /** Error HTTP 404 (trabajo no encontrado). */
  isNotFound: (err: unknown) => boolean
}

/** Error de envío con el código HTTP del servidor (si lo hubo). */
export class WaSendError extends Error {
  /** Respuesta del servidor (p. ej. `missing`: fotos que faltaron por reenviar). */
  readonly result?: unknown
  constructor(message: string, readonly httpStatus?: number, result?: unknown) {
    super(message)
    this.name = 'WaSendError'
    this.result = result
  }
}

const MAX_WAIT_MS = 20 * 60 * 1000

/** Texto que indica que la cuenta de WhatsApp no está conectada/vinculada. */
export function looksDisconnected(message: string): boolean {
  return /no (est[aá] )?conectad|desconectad|vincul|escanea|c[oó]digo qr|sesi[oó]n de whatsapp|not connected|connection closed/i.test(message)
}

function messageOf(result: unknown, fallback: string): string {
  const m = (result as { message?: unknown } | null)?.message
  return typeof m === 'string' && m.trim() ? m : fallback
}

/**
 * Crea el trabajo y espera su resultado consultando cada 2–4 s. Si el teléfono
 * pierde la señal mientras tanto, sigue consultando: el envío no se detiene.
 * Un servidor antiguo que responde directo (sin jobId) se toma como resultado.
 */
export async function runWaJob<T>(deps: JobDeps): Promise<T> {
  const first = await deps.post() as JobView
  if (!first || typeof first !== 'object' || !first.jobId) return first as T

  const start = deps.now()
  let delay = 2000
  let notFound = 0
  while (deps.now() - start < MAX_WAIT_MS) {
    await deps.sleep(delay)
    delay = Math.min(4000, delay + 500)
    let view: JobView
    try {
      view = await deps.poll(first.jobId)
    } catch (err) {
      if (deps.isNotFound(err)) {
        // Puede caer un instante en el otro servidor: se tolera un par de veces.
        if (++notFound >= 3) throw new WaSendError('No se pudo confirmar el envío. Revisa el chat de WhatsApp antes de reenviar.')
        continue
      }
      if (deps.isNetworkError(err)) continue
      throw err
    }
    notFound = 0
    if (view.state === 'done') return view.result as T
    if (view.state === 'error') throw new WaSendError(messageOf(view.result, `Error ${view.httpStatus ?? ''}`.trim()), view.httpStatus, view.result)
  }
  throw new WaSendError('El envío está tardando más de lo normal. Revisa el chat de WhatsApp antes de reenviar.')
}

export interface ReadyDeps {
  status: () => Promise<WaStatus>
  start: () => Promise<void>
  sleep: (ms: number) => Promise<void>
  /** Pide al usuario vincular (QR o código). true = quedó conectado. */
  requestLink: () => Promise<boolean>
}

/**
 * ¿Está conectado el WhatsApp del usuario? Si no, intenta reconectar con la
 * sesión guardada (hasta ~12 s) y, si sigue sin conectar, pide vincularlo.
 */
export async function ensureReady(deps: ReadyDeps): Promise<boolean> {
  let s = await deps.status()
  if (s === 'open') return true
  if (s !== 'qr') {
    await deps.start().catch(() => { /* se revisa abajo */ })
    for (let i = 0; i < 8; i++) {
      await deps.sleep(1500)
      s = await deps.status().catch(() => s)
      if (s === 'open') return true
      if (s === 'qr') break // no hay sesión guardada: hay que vincular
    }
  }
  return deps.requestLink()
}
