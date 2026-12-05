import React from 'react'
import { X } from 'lucide-react'
import { cn } from './cn'
import { useModalA11y } from './useModalA11y'

export interface ModalProps {
  /** Controla la visibilidad. Si es `false`, no renderiza nada. */
  open: boolean
  /** Callback al solicitar cierre (overlay, botón X o Escape). */
  onClose: () => void
  /** Título visible en la cabecera. */
  title?: string
  /** Icono opcional a la izquierda del título. */
  icon?: React.ReactNode
  /** Ancho del panel. Por defecto `'md'`. */
  size?: 'sm' | 'md' | 'lg'
  /** Contenido del cuerpo desplazable. */
  children: React.ReactNode
  /** Pie opcional (botones de acción). */
  footer?: React.ReactNode
  /** `z-index` del overlay (algunas vistas apilan modales). Por defecto 95. */
  z?: number
  /** Cerrar al hacer clic en el overlay. Por defecto `true`. */
  closeOnOverlayClick?: boolean
}

const SIZE: Record<NonNullable<ModalProps['size']>, string> = {
  sm: 'sm:max-w-sm',
  md: 'sm:max-w-md',
  lg: 'sm:max-w-lg',
}

/**
 * Modal estilo WhatsApp/bottom-sheet: ocupa el ancho completo pegado abajo en
 * móvil y se centra como tarjeta en escritorio. Molécula de presentación pura
 * con accesibilidad (role=dialog, foco atrapado y cierre con Escape vía
 * `useModalA11y`). Reemplaza los overlays `fixed inset-0 bg-black/50` repetidos.
 */
export function Modal({
  open, onClose, title, icon, size = 'md', children, footer, z = 95, closeOnOverlayClick = true,
}: ModalProps) {
  const panelRef = useModalA11y({ open, onClose, closeOnEscape: true })
  if (!open) return null

  const onOverlay = (e: React.MouseEvent<HTMLDivElement>) => {
    if (closeOnOverlayClick && e.target === e.currentTarget) onClose()
  }

  return (
    <div
      className="ui-overlay fixed inset-0 bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4"
      style={{ zIndex: z }}
      onClick={onOverlay}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title ?? 'Diálogo'}
        tabIndex={-1}
        className={cn(
          'ui-sheet w-full bg-[var(--color-surface)] text-[var(--color-text)] rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92dvh] sm:max-h-[90vh] flex flex-col focus:outline-none',
          SIZE[size],
        )}
      >
        {/* Asa del bottom sheet (solo móvil): indica que es una hoja inferior. */}
        <div className="sm:hidden flex justify-center pt-2" aria-hidden="true">
          <span className="w-10 h-1.5 rounded-full bg-[var(--color-border-strong)]" />
        </div>
        {(title || icon) && (
          <div className="flex items-center justify-between gap-2 pl-4 pr-2 py-2 border-b border-[var(--color-border)]">
            <h3 className="text-base font-bold text-[var(--color-text)] flex items-center gap-2 min-w-0">
              {icon}
              {title && <span className="truncate">{title}</span>}
            </h3>
            <button type="button" onClick={onClose} aria-label="Cerrar"
              className="w-11 h-11 rounded-full hover:bg-[var(--color-bg)] active:bg-[var(--color-border)] flex items-center justify-center flex-shrink-0 transition-colors">
              <X className="w-5 h-5 text-[var(--color-text-2)]" aria-hidden="true" />
            </button>
          </div>
        )}
        <div className="ui-scroll overflow-y-auto p-4 flex-1 min-h-0">{children}</div>
        {footer && (
          <div className="ui-action-bar px-4 pt-3 border-t border-[var(--color-border)] bg-[var(--color-surface)] rounded-b-none sm:rounded-b-2xl">
            {footer}
          </div>
        )}
      </div>
    </div>
  )
}

export default Modal
