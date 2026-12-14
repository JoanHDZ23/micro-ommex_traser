/**
 * Estado del historial (página y filtros) que se conserva al entrar a una operación y volver.
 *
 * Se guarda en la URL (?pagina=2&tipo=…) para que el botón "atrás" del navegador y un enlace
 * copiado lo mantengan, y en sessionStorage (por empresa) para que "Volver al historial", que
 * navega a /history sin parámetros, también lo recupere. Al cerrar la pestaña se olvida.
 */
export type HistoryState = {
  page: number
  type: string
  date: string
  operator: string
  product: string
  /** Última operación abierta, para volver a mostrarla en pantalla. */
  lastOpened?: string
}

export const EMPTY_HISTORY_STATE: HistoryState = { page: 1, type: '', date: '', operator: '', product: '' }

const KEY = (companyId: string) => `tracer.history.${companyId || 'demo'}`

const URL_KEYS = { page: 'pagina', type: 'tipo', date: 'fecha', operator: 'operador', product: 'producto' } as const

function clean(v: unknown, max = 120): string {
  return typeof v === 'string' ? v.slice(0, max) : ''
}

function cleanPage(v: unknown): number {
  const n = Math.floor(Number(v))
  return Number.isFinite(n) && n >= 1 && n <= 100_000 ? n : 1
}

function normalize(raw: Partial<Record<keyof HistoryState, unknown>>): HistoryState {
  const s: HistoryState = {
    page: cleanPage(raw.page),
    type: clean(raw.type),
    date: /^\d{4}-\d{2}-\d{2}$/.test(clean(raw.date)) ? clean(raw.date) : '',
    operator: clean(raw.operator),
    product: clean(raw.product),
  }
  const last = clean(raw.lastOpened, 80)
  if (last) s.lastOpened = last
  return s
}

/** true si la URL trae algún dato del historial. */
export function urlHasState(params: URLSearchParams): boolean {
  return Object.values(URL_KEYS).some((k) => params.has(k))
}

export function fromUrl(params: URLSearchParams): HistoryState {
  return normalize({
    page: params.get(URL_KEYS.page) ?? 1,
    type: params.get(URL_KEYS.type) ?? '',
    date: params.get(URL_KEYS.date) ?? '',
    operator: params.get(URL_KEYS.operator) ?? '',
    product: params.get(URL_KEYS.product) ?? '',
  })
}

/** Parámetros de URL del estado (solo los que tienen valor; la página 1 no se escribe). */
export function toUrl(s: HistoryState): URLSearchParams {
  const p = new URLSearchParams()
  if (s.page > 1) p.set(URL_KEYS.page, String(s.page))
  if (s.type) p.set(URL_KEYS.type, s.type)
  if (s.date) p.set(URL_KEYS.date, s.date)
  if (s.operator) p.set(URL_KEYS.operator, s.operator)
  if (s.product) p.set(URL_KEYS.product, s.product)
  return p
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

function storage(): StorageLike | null {
  try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null } catch { return null }
}

export function loadSaved(companyId: string, store: StorageLike | null = storage()): HistoryState | null {
  try {
    const raw = store?.getItem(KEY(companyId))
    return raw ? normalize(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

export function save(companyId: string, s: HistoryState, store: StorageLike | null = storage()): void {
  try { store?.setItem(KEY(companyId), JSON.stringify(s)) } catch { /* sin almacenamiento: solo la URL */ }
}

/** Estado inicial: manda la URL; si no trae nada, lo guardado en la pestaña. */
export function initialState(params: URLSearchParams, companyId: string, store: StorageLike | null = storage()): HistoryState {
  if (urlHasState(params)) {
    const fromStore = loadSaved(companyId, store)
    return { ...fromUrl(params), ...(fromStore?.lastOpened ? { lastOpened: fromStore.lastOpened } : {}) }
  }
  return loadSaved(companyId, store) ?? { ...EMPTY_HISTORY_STATE }
}
