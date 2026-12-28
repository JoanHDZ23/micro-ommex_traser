/**
 * Búsqueda de un dato en TODAS las tablas registradas (Base de datos).
 * Dice dónde está: tabla, fila y columna(s) donde aparece, resaltando el dato.
 * Funciona sin conexión con las copias guardadas en el dispositivo.
 */
import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronUp, Database, Loader2, MapPin, Search, WifiOff } from 'lucide-react'
import { searchAllTables, type SearchAllResult } from '../lib/api'

type Hit = SearchAllResult['results'][number]

function Highlight({ value, q }: { value: string; q: string }) {
  const i = value.toLowerCase().indexOf(q.trim().toLowerCase())
  if (i < 0 || !q.trim()) return <>{value}</>
  const n = q.trim().length
  return <>{value.slice(0, i)}<mark className="bg-yellow-200 text-gray-900 rounded px-0.5">{value.slice(i, i + n)}</mark>{value.slice(i + n)}</>
}

export function AllTablesSearch({ companyId, query, primaryId, autoRun = false, title }: {
  companyId: string
  query: string
  /** DATA principal ⭐ (sus resultados van primero). */
  primaryId?: string
  /** Buscar apenas se monta (p. ej. cuando no está en la DATA principal). */
  autoRun?: boolean
  title?: string
}) {
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'error'>(autoRun ? 'loading' : 'idle')
  const [res, setRes] = useState<SearchAllResult | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)

  const run = useCallback(async () => {
    const q = query.trim()
    if (!q || !companyId) return
    setState('loading'); setError('')
    try {
      setRes(await searchAllTables(companyId, q, primaryId))
      setState('done')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo buscar en las tablas.')
      setState('error')
    }
  }, [companyId, query, primaryId])

  // Nueva búsqueda cuando cambia el dato.
  useEffect(() => {
    setRes(null); setOpen(null)
    if (autoRun) void run(); else setState('idle')
  }, [query, autoRun, run])

  if (!query.trim()) return null

  if (state === 'idle') {
    return (
      <button type="button" onClick={() => void run()}
        className="w-full min-h-[44px] rounded-xl border border-dashed border-[var(--color-primary)]/50 text-[var(--color-primary)] text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.99]">
        <Search className="w-4 h-4" aria-hidden="true" /> Buscar “{query.trim()}” en todas las tablas
      </button>
    )
  }

  const key = (h: Hit) => `${h.sheetId}:${h.rowIndex}`
  return (
    <section className="rounded-xl border border-gray-200 p-3 space-y-2" aria-live="polite">
      <div className="flex items-center gap-2">
        <Database className="w-4 h-4 text-[var(--color-primary)]" aria-hidden="true" />
        <h4 className="text-xs font-bold text-gray-700 uppercase flex-1">{title ?? 'En todas las tablas'}</h4>
        {res?.offline && <span className="text-[10px] text-amber-700 flex items-center gap-1"><WifiOff className="w-3 h-3" /> copias del dispositivo</span>}
      </div>

      {state === 'loading' && <p className="text-xs text-gray-500 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Buscando en todas las tablas…</p>}
      {state === 'error' && (
        <p className="text-xs text-red-700">{error} <button type="button" className="underline font-semibold" onClick={() => void run()}>Reintentar</button></p>
      )}

      {state === 'done' && res && (
        res.total === 0 ? (
          <p className="text-xs text-gray-600">
            “{query.trim()}” no está en ninguna de las {res.searchedSheets} tabla(s){res.offline ? ' guardadas en este dispositivo' : ''}.
          </p>
        ) : (
          <>
            <p className="text-xs text-gray-600">
              Está en <strong>{res.sheets.length}</strong> de {res.searchedSheets} tabla(s), {res.total} fila(s):
            </p>
            <div className="flex flex-wrap gap-1">
              {res.sheets.map((s) => (
                <span key={s.sheetId} className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${s.primary ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-gray-50 border-gray-200 text-gray-700'}`}>
                  {s.primary ? '⭐ ' : ''}{s.sheetName} · {s.matches}
                </span>
              ))}
            </div>
            <ul className="space-y-1.5">
              {res.results.map((h) => {
                const isOpen = open === key(h)
                return (
                  <li key={key(h)} className="rounded-lg border border-gray-100">
                    <button type="button" onClick={() => setOpen(isOpen ? null : key(h))} aria-expanded={isOpen}
                      className="w-full text-left px-2.5 py-2 flex items-start gap-2">
                      <MapPin className="w-3.5 h-3.5 mt-0.5 text-rose-500 flex-shrink-0" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-semibold text-gray-800">
                          {h.sheetName} · fila {h.rowIndex + 1}
                          {h.score < 2 && <span className="ml-1 text-[9px] font-bold text-emerald-700">EXACTO</span>}
                        </span>
                        {h.cells.slice(0, 3).map((c) => (
                          <span key={c.columnIndex} className="block text-[11px] text-gray-600 break-words">
                            <span className="text-gray-400">{c.column}:</span> <Highlight value={c.value} q={query} />
                          </span>
                        ))}
                      </span>
                      {isOpen ? <ChevronUp className="w-4 h-4 text-gray-400" /> : <ChevronDown className="w-4 h-4 text-gray-400" />}
                    </button>
                    {isOpen && (
                      <dl className="px-3 pb-2.5 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[11px]">
                        {Object.entries(h.data).filter(([, v]) => String(v).trim()).map(([k, v]) => (
                          <div key={k} className="contents">
                            <dt className="text-gray-400">{k}</dt>
                            <dd className="text-gray-800 break-words"><Highlight value={String(v)} q={query} /></dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </li>
                )
              })}
            </ul>
            {res.total > res.results.length && <p className="text-[10px] text-gray-500">Se muestran {res.results.length} de {res.total} filas.</p>}
          </>
        )
      )}
    </section>
  )
}
