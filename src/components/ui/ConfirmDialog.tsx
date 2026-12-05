import { useCallback, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Modal } from './Modal'
import { Button } from './Button'

export interface ConfirmOptions {
  /** Pregunta principal, corta (p. ej. "¿Eliminar la tabla “Pedido 7781”?"). */
  title: string
  /** Explicación de las consecuencias en lenguaje simple. */
  message?: ReactNode
  /** Texto del botón que confirma. Por defecto "Confirmar". */
  confirmLabel?: string
  /** Texto del botón que cancela. Por defecto "Cancelar". */
  cancelLabel?: string
  /** `danger` pinta el botón de rojo (acciones que borran o bloquean). */
  tone?: 'danger' | 'primary'
}

/**
 * Confirmación propia (hoja inferior en el celular, tarjeta en escritorio) en
 * lugar de `window.confirm`: se lee bien en la PDA, explica qué pasa y separa
 * claramente la acción destructiva. Devuelve una promesa con la respuesta,
 * igual que `confirm()` devolvía true/false.
 *
 * Uso: `const [confirmUi, ask] = useConfirm()` → `if (!(await ask({...}))) return`
 * y renderizar `{confirmUi}` en el árbol.
 */
export function useConfirm(): [ReactNode, (opts: ConfirmOptions) => Promise<boolean>] {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null)
  const resolver = useRef<((v: boolean) => void) | null>(null)

  const ask = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => {
    resolver.current?.(false)
    resolver.current = resolve
    setOpts(o)
  }), [])

  const answer = (v: boolean) => {
    resolver.current?.(v)
    resolver.current = null
    setOpts(null)
  }

  const danger = (opts?.tone ?? 'danger') === 'danger'
  const ui = (
    <Modal
      open={opts !== null}
      onClose={() => answer(false)}
      z={10050}
      size="sm"
      footer={opts ? (
        <div className="flex flex-col-reverse sm:flex-row gap-2 pb-1">
          <Button variant="secondary" fullWidth onClick={() => answer(false)}>
            {opts.cancelLabel ?? 'Cancelar'}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} fullWidth onClick={() => answer(true)}>
            {opts.confirmLabel ?? 'Confirmar'}
          </Button>
        </div>
      ) : undefined}
    >
      {opts && (
        <div className="flex items-start gap-3" role="alertdialog" aria-label={opts.title}>
          <span className={`w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 ${danger ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger)]' : 'bg-[var(--color-primary-bg)] text-[var(--color-primary)]'}`}>
            <AlertTriangle className="w-5 h-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 pt-0.5">
            <p className="text-base font-bold text-[var(--color-text)] break-words">{opts.title}</p>
            {opts.message && <div className="mt-1.5 text-sm text-[var(--color-text-2)] space-y-1">{opts.message}</div>}
          </div>
        </div>
      )}
    </Modal>
  )
  return [ui, ask]
}
