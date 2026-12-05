import { cn } from './cn'

export interface SkeletonProps {
  /** Clases de tamaño/forma (p. ej. `h-4 w-32`, `h-12 w-12 rounded-full`). */
  className?: string
}

/** Bloque de carga con brillo (respeta prefers-reduced-motion). Solo presentación. */
export function Skeleton({ className }: SkeletonProps) {
  return <span aria-hidden="true" className={cn('ui-skeleton block', className)} />
}

export interface SkeletonListProps {
  /** Cantidad de filas de ejemplo. Por defecto 4. */
  rows?: number
  /** Texto para lectores de pantalla. */
  label?: string
}

/**
 * Lista de carga tipo "tarjeta con avatar + dos líneas", para historiales y
 * listados mientras llegan los datos (en vez de un spinner centrado).
 */
export function SkeletonList({ rows = 4, label = 'Cargando…' }: SkeletonListProps) {
  return (
    <div role="status" aria-busy="true" className="rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] divide-y divide-[var(--color-border)] overflow-hidden">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 p-4">
          <Skeleton className="w-12 h-12 rounded-full flex-shrink-0" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-3 w-4/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  )
}

export default Skeleton
