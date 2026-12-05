import React from 'react'

export interface EmptyStateProps {
  /** Icono opcional mostrado atenuado sobre el título. */
  icon?: React.ReactNode
  /** Título principal del estado vacío. */
  title: string
  /** Texto secundario opcional que amplía el título. */
  description?: string
  /** Acción opcional (normalmente un `<Button/>`) renderizada bajo el texto. */
  action?: React.ReactNode
}

/**
 * Presentación unificada para resultados vacíos. Centra el contenido con
 * tokens de texto del tema y renderiza `icon`/`description`/`action` solo
 * cuando se proporcionan.
 */
export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="text-center py-12 px-6">
      {icon ? (
        <div className="w-16 h-16 rounded-2xl bg-[var(--color-primary-bg)] text-[var(--color-primary)] mx-auto mb-4 flex items-center justify-center [&>svg]:w-8 [&>svg]:h-8">
          {icon}
        </div>
      ) : null}
      <p className="text-base text-[var(--color-text)] font-semibold">{title}</p>
      {description ? (
        <p className="text-sm text-[var(--color-text-2)] mt-1 max-w-xs mx-auto">{description}</p>
      ) : null}
      {action ? <div className="mt-5 flex justify-center">{action}</div> : null}
    </div>
  )
}

export default EmptyState
