import { AlertCircle, ArrowDown, ArrowUp, Check, FileText, RefreshCw } from 'lucide-react'
import { Button } from '../ui'
import { friendlyError } from '../../lib/friendly-errors'

/** Indicador de pasos de la importación: 1 Archivo · 2 Revisar · 3 Guardar. */
export function ImportSteps({ step }: { step: 1 | 2 | 3 }) {
  const steps = ['Archivo', 'Revisar', 'Guardar']
  return (
    <ol aria-label="Pasos para importar" className="flex items-center gap-1.5">
      {steps.map((label, i) => {
        const n = i + 1
        const done = n < step
        const current = n === step
        return (
          <li key={label} aria-current={current ? 'step' : undefined}
            className="flex-1 min-w-0 flex items-center gap-1.5">
            <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${done
              ? 'bg-emerald-600 text-white'
              : current ? 'bg-[var(--color-primary)] text-white' : 'bg-[var(--color-bg)] text-[var(--color-text-3)] border border-[var(--color-border)]'}`}>
              {done ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : n}
            </span>
            <span className={`text-xs truncate ${current ? 'font-bold text-[var(--color-text)]' : 'text-[var(--color-text-3)]'}`}>{label}</span>
            {n < steps.length && <span className="flex-1 h-px bg-[var(--color-border)] min-w-2" aria-hidden="true" />}
          </li>
        )
      })}
    </ol>
  )
}

/** Archivo elegido, compacto, con opción de cambiarlo. */
export function ImportFileChip({ name, detail, onChange, disabled }: {
  name: string; detail?: string; onChange: () => void; disabled?: boolean
}) {
  return (
    <div className="flex items-center gap-3 p-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)]">
      <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center flex-shrink-0">
        <FileText className="w-5 h-5" aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-[var(--color-text)] truncate">{name}</p>
        {detail && <p className="text-xs text-[var(--color-text-3)]">{detail}</p>}
      </div>
      <Button variant="ghost" onClick={onChange} disabled={disabled}
        leftIcon={<RefreshCw className="w-4 h-4" />}>
        Cambiar
      </Button>
    </div>
  )
}

/** Error de importación en lenguaje simple, junto al paso donde ocurrió. */
export function ImportError({ error, fallbackTitle, onPickOther, onRetry }: {
  error: string; fallbackTitle: string; onPickOther?: () => void; onRetry?: () => void
}) {
  const f = friendlyError(error, fallbackTitle)
  return (
    <div role="alert" className="p-3.5 rounded-[var(--radius-lg)] border border-red-200 bg-red-50 space-y-2.5">
      <div className="flex items-start gap-2.5">
        <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-sm font-bold text-red-800">{f.title}</p>
          <p className="text-sm text-red-700 mt-0.5">{f.message}</p>
          {f.detail && <p className="text-[11px] text-red-700/70 mt-1 break-words">Detalle: {f.detail}</p>}
        </div>
      </div>
      {(onPickOther || onRetry) && (
        <div className="flex flex-wrap gap-2">
          {onRetry && <Button variant="secondary" onClick={onRetry}>Intentar de nuevo</Button>}
          {onPickOther && <Button variant="secondary" onClick={onPickOther}>Elegir otro archivo</Button>}
        </div>
      )}
    </div>
  )
}

/**
 * Elegir qué columnas del documento se importan y en qué posición.
 * `order` es el orden de TODAS las columnas (índices del documento);
 * `excluded` las que el usuario quitó (vacío = todas). Al menos una queda.
 */
export function ImportColumnPicker({ headers, order, excluded, onChange, disabled }: {
  headers: string[]; order: number[]; excluded: Set<number>
  onChange: (next: { order: number[]; excluded: Set<number> }) => void; disabled?: boolean
}) {
  const total = headers.length
  const selected = total - excluded.size
  const reordered = order.some((c, i) => c !== i)
  const name = (c: number) => headers[c]?.trim() || `Columna ${c + 1}`
  const toggle = (c: number) => {
    const next = new Set(excluded)
    if (next.has(c)) next.delete(c)
    else if (selected > 1) next.add(c)
    onChange({ order, excluded: next })
  }
  const move = (pos: number, delta: number) => {
    const to = pos + delta
    if (to < 0 || to >= order.length) return
    const next = [...order]
    ;[next[pos], next[to]] = [next[to], next[pos]]
    onChange({ order: next, excluded })
  }
  const arrow = 'w-9 h-9 rounded-lg flex items-center justify-center text-[var(--color-text-2)] hover:bg-[var(--color-bg)] disabled:opacity-25'
  return (
    <fieldset className="p-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] space-y-2.5" disabled={disabled}>
      <div className="flex items-center justify-between gap-2">
        <legend className="text-sm font-bold text-[var(--color-text)] float-left">Columnas a importar</legend>
        <span className="text-xs text-[var(--color-text-3)]" aria-live="polite">{selected} de {total}</span>
      </div>
      <p className="text-xs text-[var(--color-text-3)] clear-both">Marca las columnas que quieres guardar y usa las flechas para cambiar su posición.</p>
      <ol className="max-h-80 overflow-y-auto rounded-lg border border-[var(--color-border)] divide-y divide-[var(--color-border)]">
        {order.map((c, pos) => {
          const on = !excluded.has(c)
          return (
            <li key={c} className={`flex items-center gap-1 pl-2 pr-1 min-h-[48px] ${on ? '' : 'bg-[var(--color-bg)]'}`}>
              <span className="w-5 text-[11px] text-right text-[var(--color-text-3)] tabular-nums flex-shrink-0">{pos + 1}</span>
              <button type="button" role="checkbox" aria-checked={on} onClick={() => toggle(c)}
                title={on && selected === 1 ? 'Debe quedar al menos una columna' : undefined}
                className="flex-1 min-w-0 flex items-center gap-2 min-h-[44px] px-1.5 text-left">
                <span className={`w-5 h-5 rounded-md flex items-center justify-center flex-shrink-0 border ${on ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-[var(--color-border)] bg-[var(--color-surface)]'}`}>
                  {on && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                </span>
                <span className={`truncate text-sm ${on ? 'font-medium text-[var(--color-text)]' : 'text-[var(--color-text-3)] line-through'}`}>{name(c)}</span>
              </button>
              <button type="button" className={arrow} onClick={() => move(pos, -1)} disabled={pos === 0} aria-label={`Subir ${name(c)}`}>
                <ArrowUp className="w-4 h-4" aria-hidden="true" />
              </button>
              <button type="button" className={arrow} onClick={() => move(pos, 1)} disabled={pos === order.length - 1} aria-label={`Bajar ${name(c)}`}>
                <ArrowDown className="w-4 h-4" aria-hidden="true" />
              </button>
            </li>
          )
        })}
      </ol>
      {(excluded.size > 0 || reordered) && (
        <div className="flex flex-wrap gap-2">
          {excluded.size > 0 && <Button variant="ghost" onClick={() => onChange({ order, excluded: new Set() })}>Incluir todas</Button>}
          {reordered && <Button variant="ghost" onClick={() => onChange({ order: headers.map((_, i) => i), excluded })}>Orden original</Button>}
        </div>
      )}
    </fieldset>
  )
}
