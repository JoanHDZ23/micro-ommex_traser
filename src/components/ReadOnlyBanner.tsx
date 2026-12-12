import { useSyncExternalStore } from 'react'
import { Eye } from 'lucide-react'
import { ACCESS_CHANGED_EVENT, isReadOnly } from '../lib/access-level'

function subscribe(cb: () => void) {
  window.addEventListener(ACCESS_CHANGED_EVENT, cb)
  return () => window.removeEventListener(ACCESS_CHANGED_EVENT, cb)
}

/** Hook: true si el usuario solo puede consultar. */
export function useReadOnly(): boolean {
  return useSyncExternalStore(subscribe, isReadOnly, () => false)
}

/** Aviso fijo "Solo lectura" (no aparece para quien puede editar). */
export function ReadOnlyBanner() {
  const readOnly = useReadOnly()
  if (!readOnly) return null
  return (
    <div role="status" className="flex items-center gap-2 px-3 py-2 text-sm font-semibold bg-amber-100 text-amber-900 border-b border-amber-300">
      <Eye className="w-4 h-4 shrink-0" aria-hidden="true" />
      <span>Solo lectura. Puedes consultar, pero no guardar cambios.</span>
    </div>
  )
}
