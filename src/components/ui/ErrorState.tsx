import { AlertCircle } from 'lucide-react'
import { Button } from './Button'

export interface ErrorStateProps {
  /** Mensaje de error a mostrar. */
  message: string
  /** Si existe, se renderiza un control de reintento que lo invoca. */
  onRetry?: () => void
  /** Etiqueta del control de reintento. Por defecto 'Reintentar'. */
  retryLabel?: string
  /** Título opcional en negrita sobre el mensaje (p. ej. "No se pudo cargar"). */
  title?: string
}

/**
 * Estado de error de presentación. Caja tonal roja con `role="alert"` que
 * muestra un icono, el mensaje y, cuando se pasa `onRetry`, un control de
 * reintento construido sobre el `Button` atómico. No contiene lógica de negocio.
 */
export function ErrorState({ message, onRetry, retryLabel = 'Reintentar', title }: ErrorStateProps) {
  return (
    <div
      role="alert"
      className="bg-[var(--color-danger-bg)] text-[var(--color-danger)] border border-red-200 rounded-[var(--radius-lg)] p-3.5 flex flex-col gap-3"
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle size={20} className="shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0">
          {title && <p className="text-sm font-bold">{title}</p>}
          <p className={`text-sm ${title ? 'opacity-90 mt-0.5' : ''}`}>{message}</p>
        </div>
      </div>
      {onRetry && (
        <div>
          <Button variant="secondary" size="md" onClick={onRetry}>
            {retryLabel}
          </Button>
        </div>
      )}
    </div>
  )
}

export default ErrorState
