import { AlertCircle, Cloud, FileSpreadsheet, Lock, LockOpen, SlidersHorizontal, Star } from 'lucide-react'
import type { CompanySheet } from '../../lib/api'
import { useCountSession } from '../../lib/count-sessions'
import { ActionMenu, type ActionMenuItem } from '../ActionMenu'
import { Card } from '../ui'

export interface SheetListCardProps {
  sheet: CompanySheet
  companyId: string
  isPrimary: boolean
  /** Resumen de columnas configuradas (`ok=false` = falta configurarlas). */
  summary: { ok: boolean; short: string }
  menuItems: ActionMenuItem[]
  menuBusy?: boolean
  onOpen: () => void
  onTogglePrimary: () => void
}

const fmt = (n: number) => n.toLocaleString('es-CO')

/**
 * Tarjeta de una tabla en "Mis tablas". Solo presentación: el nombre se lee
 * completo (hasta 2 líneas), debajo van los estados que le importan al
 * operario (DATA principal, conteo abierto/cerrado, Google Sheets, sin
 * sincronizar) y las acciones rápidas ⭐ y ⋮ con área táctil de 44 px.
 */
export function SheetListCard({ sheet: s, companyId, isPrimary, summary, menuItems, menuBusy, onOpen, onTogglePrimary }: SheetListCardProps) {
  const session = useCountSession(companyId, s.id)
  const created = new Date(s.createdAt)
  return (
    <Card padding="none" className={`overflow-hidden transition-shadow hover:shadow-md ${isPrimary ? 'border-amber-300 ring-1 ring-amber-200' : ''}`}>
      <div className="flex items-start gap-1 pr-1.5 pt-1.5">
        {/* Cuerpo: tocar abre la tabla */}
        <button type="button" onClick={onOpen}
          className="flex-1 min-w-0 flex items-start gap-3 p-2.5 pb-3 text-left rounded-xl">
          <span className={`w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 ${isPrimary ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>
            {isPrimary ? <Star className="w-5 h-5 fill-amber-500 text-amber-500" aria-hidden="true" /> : <FileSpreadsheet className="w-5 h-5" aria-hidden="true" />}
          </span>
          <span className="min-w-0 flex-1 block">
            <span className="block text-[15px] font-bold leading-snug text-[var(--color-text)] break-words line-clamp-2">{s.sheetName}</span>
            <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {isPrimary && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold">
                  <Star className="w-3 h-3 fill-amber-500 text-amber-500" aria-hidden="true" /> DATA principal
                </span>
              )}
              {session?.status === 'closed' ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 text-red-700 text-[11px] font-bold">
                  <Lock className="w-3 h-3" aria-hidden="true" /> Conteo cerrado
                </span>
              ) : session?.status === 'open' ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-bold">
                  <LockOpen className="w-3 h-3" aria-hidden="true" /> Conteo abierto
                </span>
              ) : null}
              {s.sheetUrl && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--color-bg)] text-[var(--color-text-2)] text-[11px] font-semibold">
                  <Cloud className="w-3 h-3" aria-hidden="true" /> Google Sheets
                </span>
              )}
              {s.syncPending && s.sheetUrl && (
                <span title="Los últimos cambios no llegaron a Google Sheets (menú ⋮ → Reintentar)"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold">
                  <AlertCircle className="w-3 h-3" aria-hidden="true" /> Sin sincronizar
                </span>
              )}
            </span>
            <span className="mt-1.5 block text-xs text-[var(--color-text-2)]">
              {fmt(s.rowCount)} filas · {s.columns.length} columnas · {created.toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' })}
            </span>
            <span className={`mt-1 flex items-center gap-1 text-xs ${summary.ok ? 'text-[var(--color-text-3)]' : 'text-red-700 font-semibold'}`}>
              <SlidersHorizontal className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
              <span className="truncate">{summary.ok ? summary.short : 'Falta elegir las columnas (código y descripción)'}</span>
            </span>
          </span>
        </button>

        {/* ⭐ directa: hacer / quitar DATA principal sin abrir el menú */}
        <button type="button" onClick={onTogglePrimary}
          aria-label={isPrimary ? `Quitar ${s.sheetName} como DATA principal` : `Hacer ${s.sheetName} la DATA principal`}
          aria-pressed={isPrimary}
          title={isPrimary ? 'Quitar como principal' : 'Hacer principal'}
          className="w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 hover:bg-amber-50 active:bg-amber-100 transition-colors">
          <Star className={`w-5 h-5 ${isPrimary ? 'fill-amber-500 text-amber-500' : 'text-[var(--color-text-3)]'}`} aria-hidden="true" />
        </button>

        {/* Opciones secundarias (⋮): hoja inferior en el celular */}
        <ActionMenu label={`Opciones de ${s.sheetName}`} title={s.sheetName} busy={menuBusy} items={menuItems} />
      </div>
    </Card>
  )
}
