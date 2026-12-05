import { AlertCircle, Check, FileText, RefreshCw } from 'lucide-react'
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
