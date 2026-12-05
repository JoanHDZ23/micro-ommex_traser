import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Calendar, Camera, CheckCircle2, Clock, FileText, Link as LinkIcon, MapPin, Package, ShieldCheck, Truck, User } from 'lucide-react'
import { apiRequest, type Operation, type PhotoRecord } from '../lib/api'
import { Badge, Card, Skeleton, operationStatusLabel } from '../components/ui'
import { OPERATION_LABELS } from '../lib/constants'

/** Devuelve una URL directa de imagen si la foto NO es de Google Drive (R2/GitHub). */
function getDirectUrl(photo: PhotoRecord): string | null {
  const { driveUrl } = photo
  if (!driveUrl || driveUrl === 'pending-verification') return null
  if (/^https?:\/\//.test(driveUrl) && !/google\.com|googleusercontent\.com/.test(driveUrl)) return driveUrl
  return null
}

/** fileId real de una foto (o null si nota/pendiente). */
function getRealFileId(photo: PhotoRecord): string | null {
  const { driveUrl, fileId } = photo
  if (fileId && fileId !== 'pending' && fileId !== 'note') return fileId
  if (driveUrl && driveUrl !== 'pending-verification') {
    const match = driveUrl.match(/\/d\/([a-zA-Z0-9_-]+)/)
    if (match?.[1]) return match[1]
  }
  return null
}

/** True si la foto es una nota de solo texto (sin imagen). */
function isTextNote(photo: PhotoRecord): boolean {
  if (getDirectUrl(photo)) return false
  return photo.fileId === 'note' || (getRealFileId(photo) === null && !!photo.comment)
}

/**
 * Página pública del enlace del registro.
 *
 * Nota: por decisión de producto NO se muestran las fotos aquí (se quitó la
 * galería y el formato de carga de imágenes del link). Esta vista solo resume
 * los datos del registro: operador, fecha/hora, notas y la lista de productos
 * con su información. El envío de fotos se hace por el WhatsApp configurado.
 */
export function SharePage() {
  const { trackingCode } = useParams<{ trackingCode: string }>()
  const [operation, setOperation] = useState<Operation | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!trackingCode) return
    setLoading(true)
    setError(null)
    try {
      // Enlace público firmado (?s=...): no requiere sesión. Sin firma se usa la
      // ruta protegida (funciona solo con una sesión de Tracer abierta).
      const signature = new URLSearchParams(window.location.search).get('s')
      const op = signature
        ? await apiRequest<Operation>(`/public/share/${encodeURIComponent(trackingCode)}?s=${encodeURIComponent(signature)}`)
        : await apiRequest<Operation>(`/operations/${trackingCode}`)
      setOperation(op)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operación no encontrada')
    } finally {
      setLoading(false)
    }
  }, [trackingCode])

  useEffect(() => { void load() }, [load])

  if (loading) {
    return (
      <div className="min-h-[100dvh] bg-[var(--color-bg)]" role="status" aria-busy="true">
        <span className="sr-only">Cargando registro…</span>
        <div className="bg-[var(--color-primary)] h-40" />
        <div className="max-w-2xl mx-auto px-4 -mt-10 space-y-3">
          <Skeleton className="h-24 w-full rounded-2xl" />
          <Skeleton className="h-40 w-full rounded-2xl" />
          <Skeleton className="h-28 w-full rounded-2xl" />
        </div>
      </div>
    )
  }

  if (error || !operation) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-[var(--color-bg)] p-6">
        <div role="alert" className="w-full max-w-md bg-[var(--color-surface)] rounded-2xl border border-[var(--color-border)] shadow-sm p-6 text-center">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[var(--color-danger-bg)] text-[var(--color-danger)] flex items-center justify-center">
            <LinkIcon className="w-7 h-7" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-lg font-bold text-[var(--color-text)]">No pudimos abrir este registro</h1>
          <p className="mt-1.5 text-sm text-[var(--color-text-2)]">
            El enlace puede haber vencido o estar incompleto. Pide a quien te lo envió que lo comparta de nuevo.
          </p>
          {error && <p className="mt-3 text-xs text-[var(--color-text-3)]">Detalle: {error}</p>}
          <button type="button" onClick={() => void load()}
            className="mt-5 w-full min-h-[48px] rounded-xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-dark)] text-white text-sm font-semibold transition-colors">
            Reintentar
          </button>
          <p className="mt-6 text-[11px] text-[var(--color-text-3)]">Ommex Tracer · Trazabilidad logística</p>
        </div>
      </div>
    )
  }

  const date = new Date(operation.createdAt)
  const notes = operation.photos.filter((p) => isTextNote(p))
  const products = operation.lineaBlanca ?? []
  const totalPhotos = operation.photos.length + products.reduce((s, p) => s + p.photos.length, 0)
  const place = operation.isTransfer && operation.origin
    ? `${operation.origin.name} → ${operation.destination?.name ?? operation.locationName ?? ''}`
    : (operation.destination?.name ?? operation.locationName)
  const completed = operation.status === 'COMPLETADO'

  return (
    <div className="min-h-[100dvh] bg-[var(--color-bg)]">
      {/* Cabecera de marca: lo primero que ve el cliente final */}
      <header className="bg-[var(--color-primary)] text-white px-4 pt-5 pb-16">
        <div className="max-w-2xl mx-auto">
          <div className="flex items-center gap-2 text-xs font-semibold text-white/85">
            <span className="w-7 h-7 rounded-lg bg-white/15 flex items-center justify-center">
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            </span>
            Ommex Tracer
            <span className="ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/15 text-[11px]">
              {completed ? <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> : <Clock className="w-3.5 h-3.5" aria-hidden="true" />}
              {operationStatusLabel(operation.status)}
            </span>
          </div>
          <p className="mt-5 text-xs uppercase tracking-wider text-white/75">{typeLabel(operation.operationType)}</p>
          <h1 className="text-2xl font-bold mt-1 break-all">{operation.trackingCode}</h1>
          <p className="text-sm text-white/85 mt-1">
            {date.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
          </p>
        </div>
      </header>

      <main className="px-4 -mt-10 pb-8 space-y-4 max-w-2xl mx-auto">
        {/* Resumen en cifras */}
        <section aria-label="Resumen" className="grid grid-cols-3 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-border)] shadow-md divide-x divide-[var(--color-border)]">
          <Stat icon={Camera} value={totalPhotos} label="Fotos" />
          <Stat icon={Package} value={products.length} label="Productos" />
          <Stat icon={FileText} value={notes.length} label="Notas" />
        </section>

        {/* Datos del registro */}
        <Card padding="none" as="section" aria-label="Datos del registro" className="overflow-hidden">
          <dl className="divide-y divide-[var(--color-border)]">
            <InfoRow icon={User} label="Responsable" value={operation.operatorName} />
            <InfoRow icon={Calendar} label="Fecha" value={date.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' })} />
            <InfoRow icon={Clock} label="Hora de inicio" value={date.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })} />
            {operation.vehiclePlate && <InfoRow icon={Truck} label="Placa / detalle" value={operation.vehiclePlate} />}
            {place && <InfoRow icon={MapPin} label={operation.isTransfer ? 'Recorrido' : 'Lugar'} value={place} />}
            {operation.completedAt && (
              <InfoRow icon={CheckCircle2} label="Finalizado"
                value={new Date(operation.completedAt).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} />
            )}
          </dl>
        </Card>

        {/* Notas */}
        {notes.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-sm font-bold text-[var(--color-text)] flex items-center gap-2">
              <FileText className="w-4 h-4 text-[var(--color-primary)]" aria-hidden="true" />
              Notas ({notes.length})
            </h2>
            {notes.map((note, i) => (
              <Card key={i} padding="sm" className="border-l-4 border-l-[var(--color-primary)]">
                <p className="text-sm text-[var(--color-text)] whitespace-pre-line">{note.comment}</p>
                <p className="text-xs text-[var(--color-text-3)] mt-1.5">
                  {new Date(note.timestamp).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}
                </p>
              </Card>
            ))}
          </section>
        )}

        {/* Productos (solo información, sin fotos) */}
        {products.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-sm font-bold text-[var(--color-text)] flex items-center gap-2">
              <Package className="w-4 h-4 text-[var(--color-primary)]" aria-hidden="true" />
              Productos ({products.length})
            </h2>
            {products.map((product) => {
              const ld = product.labelData
              const extra: Array<[string, string | undefined]> = [
                ['SKU', ld?.sku], ['SSCC', ld?.sscc], ['Orden de compra', ld?.poNumber],
                ['Transportadora', ld?.transportadora], ['Destinatario', ld?.destinatario],
              ]
              const shown = extra.filter(([, v]) => v)
              return (
                <Card key={product.productCode} padding="none" className="p-4">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      {ld?.descripcion && <p className="text-[15px] font-semibold text-[var(--color-text)]">{ld.descripcion}</p>}
                      <p className={`font-mono break-all ${ld?.descripcion ? 'text-xs text-[var(--color-text-2)] mt-0.5' : 'text-sm font-semibold text-[var(--color-text)]'}`}>
                        {product.productCode}
                      </p>
                    </div>
                    {product.isLineaBlanca && <Badge tone="primary">Línea blanca</Badge>}
                    <span className="flex-shrink-0 inline-flex items-center gap-1 text-xs text-[var(--color-text-2)] bg-[var(--color-bg)] rounded-full px-2 py-1">
                      <Camera className="w-3.5 h-3.5" aria-hidden="true" />{product.photos.length}
                    </span>
                  </div>
                  {shown.length > 0 && (
                    <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                      {shown.map(([k, v]) => (
                        <div key={k} className="flex gap-1.5 min-w-0">
                          <dt className="text-[var(--color-text-3)] flex-shrink-0">{k}:</dt>
                          <dd className="text-[var(--color-text)] font-medium break-all">{v}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </Card>
              )
            })}
          </section>
        )}

        <footer className="text-center pt-4 pb-2 space-y-1">
          <p className="text-xs font-semibold text-[var(--color-text-2)]">Ommex Tracer · Trazabilidad logística</p>
          <p className="text-[11px] text-[var(--color-text-3)]">Vista de solo lectura del registro. Las fotos se comparten por WhatsApp.</p>
        </footer>
      </main>
    </div>
  )
}

/** Etiqueta legible del tipo (los personalizados llegan como id: se humanizan). */
function typeLabel(type: string): string {
  if (type in OPERATION_LABELS) return OPERATION_LABELS[type as keyof typeof OPERATION_LABELS]
  const t = String(type).replace(/_/g, ' ').toLowerCase()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

function Stat({ icon: Icon, value, label }: { icon: React.ComponentType<{ className?: string }>; value: number; label: string }) {
  return (
    <div className="py-3 px-2 text-center">
      <Icon className="w-4 h-4 mx-auto text-[var(--color-primary)]" />
      <p className="text-xl font-bold text-[var(--color-text)] mt-1 leading-none">{value}</p>
      <p className="text-[11px] text-[var(--color-text-2)] mt-1">{label}</p>
    </div>
  )
}

function InfoRow({ icon: Icon, label, value }: { icon: React.ComponentType<{ className?: string }>; label: string; value: string }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="w-9 h-9 rounded-xl bg-[var(--color-primary-bg)] text-[var(--color-primary)] flex items-center justify-center flex-shrink-0">
        <Icon className="w-[18px] h-[18px]" />
      </span>
      <dt className="text-sm text-[var(--color-text-2)] flex-1">{label}</dt>
      <dd className="text-sm font-semibold text-[var(--color-text)] text-right min-w-0 break-words">{value}</dd>
    </div>
  )
}
