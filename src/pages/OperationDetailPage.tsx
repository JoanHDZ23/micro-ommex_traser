import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { AlertTriangle, ArrowLeft, Calendar, Camera, CheckCircle2, Clock, Edit3, ExternalLink, FileText, Mail, MapPin, MessageCircle, MessageSquare, Mic, Package, RefreshCw, Send, Share2, ShieldCheck, Trash2, User, X } from 'lucide-react'
import { apiRequest, type Operation, type PhotoRecord } from '../lib/api'
import { sendOperationEmailInBackground, sendOperationWhatsAppInBackground } from '../lib/operation-share'
import { notifyToast } from '../lib/background-send'
import { ensureWhatsAppConnected } from '../lib/ensure-whatsapp-connected'
import { operationTypeLabel } from '../lib/constants'
import { getCompanyId } from '../lib/context'
import { GuideModal, type GuideStep } from '../components/GuideModal'
import { WhatsAppSync } from '../components/WhatsAppSync'
import { EMPTY_PENDING, WaContactsPicker, commitPending, pendingTo, useGroupNames, type PendingContact } from '../components/WaContactsPicker'
import { chatLabel, formatPhone, isGroupJid } from '../lib/wa-contacts'
import { useTracerFeatures } from '../lib/tracer-features'
import { Badge, Button, Card, EmptyState, ErrorState, Modal, Skeleton, operationStatusLabel, operationStatusTone } from '../components/ui'

const DETAIL_GUIDE: GuideStep[] = [
  {
    emoji: '📄',
    title: 'Detalle de la operación',
    description: 'Aquí ves los datos generales (operador, fecha, placa, fotos) y todo el registro fotográfico organizado por productos.',
  },
  {
    emoji: '📷',
    title: 'Continuar registro',
    description: 'Si la operación está "En proceso", presiona "Continuar registro" para volver a tomar o agregar fotos.',
  },
  {
    emoji: '🖼️',
    title: 'Ver fotos',
    description: 'Toca cualquier foto para ampliarla a pantalla completa. Desde ahí puedes abrirla directamente en Google Drive.',
  },
  {
    emoji: '✏️',
    title: 'Editar o eliminar',
    description: 'Con "Editar registro" reabres una operación completada. "Eliminar operación" borra el registro y su carpeta de Drive (no se puede deshacer).',
  },
]

/** URL directa de R2: driveUrl http(s) que no es de Google. */
function getDirectUrl(photo: PhotoRecord): string | null {
  const { driveUrl } = photo
  if (!driveUrl || driveUrl === 'pending-verification') return null
  if (/^https?:\/\//.test(driveUrl) && !/google\.com|googleusercontent\.com/.test(driveUrl)) return driveUrl
  return null
}

/** Convierte una driveUrl o fileId en una URL de imagen embebible */
function getDriveImageUrl(photo: PhotoRecord): string | null {
  // Preferir URL directa de almacenamiento en la nube (R2).
  const direct = getDirectUrl(photo)
  if (direct) return direct

  const { driveUrl, fileId } = photo

  // Fotos en R2: el fileId es una key (contiene '/'), no un ID de Drive.
  if (fileId && fileId.includes('/')) return null

  // Si tiene fileId válido de Drive, usar lh3.googleusercontent.com
  if (fileId && fileId !== 'pending') {
    return `https://lh3.googleusercontent.com/d/${fileId}=w800`
  }

  // Intentar extraer fileId de la driveUrl (datos antiguos de Drive)
  if (driveUrl && driveUrl !== 'pending-verification') {
    const match = driveUrl.match(/\/d\/([a-zA-Z0-9_-]+)/)
    if (match?.[1]) return `https://lh3.googleusercontent.com/d/${match[1]}=w800`
    const match2 = driveUrl.match(/id=([a-zA-Z0-9_-]+)/)
    if (match2?.[1]) return `https://lh3.googleusercontent.com/d/${match2[1]}=w800`
  }

  return null
}

/** URL directa para abrir la imagen (R2 o Drive) */
function getDriveViewUrl(photo: PhotoRecord): string | null {
  if (photo.driveUrl && photo.driveUrl !== 'pending-verification') return photo.driveUrl
  if (photo.fileId && photo.fileId !== 'pending' && !photo.fileId.includes('/')) return `https://drive.google.com/file/d/${photo.fileId}/view`
  return null
}

export function OperationDetailPage() {
  const { trackingCode } = useParams<{ trackingCode: string }>()
  const navigate = useNavigate()
  const [operation, setOperation] = useState<Operation | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<PhotoRecord | null>(null)
  const [showWaSync, setShowWaSync] = useState(false)
  const { sendWhatsapp, emailAllowed } = useTracerFeatures()
  const [opTypes, setOpTypes] = useState<Array<{ id: string; label: string }>>([])
  useEffect(() => {
    const cid = getCompanyId()
    if (!cid) return
    void apiRequest<{ all: Array<{ id: string; label: string }> }>(`/settings/operation-types?companyId=${encodeURIComponent(cid)}`)
      .then((r) => setOpTypes(r.all ?? []))
      .catch(() => { /* fallback */ })
  }, [])

  const load = useCallback(async () => {
    if (!trackingCode) return
    setLoading(true)
    setError(null)
    try {
      const op = await apiRequest<Operation>(`/operations/${trackingCode}`)
      setOperation(op)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la operación.')
    }
    finally { setLoading(false) }
  }, [trackingCode])

  useEffect(() => { void load() }, [load])

  if (loading) {
    return (
      <div className="p-3 sm:p-5 space-y-3 max-w-3xl mx-auto w-full" role="status" aria-busy="true">
        <span className="sr-only">Cargando operación…</span>
        <Skeleton className="h-56 w-full rounded-3xl" />
        <Skeleton className="h-32 w-full rounded-3xl" />
        <div className="grid grid-cols-2 gap-2.5">
          <Skeleton className="h-40 rounded-2xl" />
          <Skeleton className="h-40 rounded-2xl" />
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-4 space-y-3">
        <ErrorState message={error} onRetry={() => void load()} />
        <Button variant="ghost" size="sm" leftIcon={<ArrowLeft className="w-4 h-4" />} onClick={() => navigate('/history')}>
          Volver al historial
        </Button>
      </div>
    )
  }

  if (!operation) {
    return (
      <div className="p-4">
        <EmptyState
          icon={<Package className="w-8 h-8" />}
          title="Operación no encontrada"
          description="Puede que se haya eliminado o que el código no sea correcto."
          action={<Button variant="secondary" leftIcon={<ArrowLeft className="w-4 h-4" />} onClick={() => navigate('/history')}>Volver al historial</Button>}
        />
      </div>
    )
  }

  const date = new Date(operation.createdAt)
  const totalPhotos = operation.photos.length + (operation.lineaBlanca ?? []).reduce((sum, p) => sum + p.photos.length, 0)

  return (
    <div className="min-h-full p-3 sm:p-5 space-y-3 pb-24 max-w-3xl mx-auto w-full">
      <GuideModal storageKey="detail" heading="Detalle y opciones" steps={DETAIL_GUIDE} />
      <section className="detail-hero rounded-3xl p-4 sm:p-5 space-y-4">
        <div className="flex items-start gap-3">
          <button onClick={() => navigate('/history')} aria-label="Volver al historial"
            className="detail-hero__back w-11 h-11 rounded-2xl flex items-center justify-center flex-shrink-0 active:scale-95 transition-transform">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="flex-1 min-w-0">
            <p className="detail-hero__muted text-[11px] font-semibold uppercase tracking-[0.12em]">Detalle de operación</p>
            <h2 className="text-lg sm:text-xl font-bold truncate leading-tight">{operation.trackingCode}</h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <span className="detail-hero__chip rounded-full px-2.5 py-0.5 text-[11px] font-semibold truncate max-w-full">
                {operationTypeLabel(operation.operationType, opTypes)}
              </span>
            </div>
          </div>
          <Badge tone={operationStatusTone(operation.status)}>
            {operationStatusLabel(operation.status)}
          </Badge>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          <InfoCard icon={User} tone="blue" label="Operador" value={operation.operatorName} />
          <InfoCard icon={Calendar} tone="purple" label="Fecha" value={date.toLocaleDateString('es-CO')} />
          {operation.vehiclePlate && <InfoCard icon={FileText} tone="blue" label="Detalle" value={operation.vehiclePlate} />}
          {operation.isTransfer && operation.origin && <InfoCard icon={MapPin} tone="emerald" label="Origen" value={operation.origin.name} />}
          {operation.destination
            ? <InfoCard icon={MapPin} tone="emerald" label={operation.isTransfer ? 'Destino' : 'Lugar'} value={operation.destination.name} />
            : operation.locationName && <InfoCard icon={MapPin} tone="emerald" label="Lugar" value={operation.locationName} />}
          <InfoCard icon={Clock} tone="purple" label="Hora" value={date.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })} />
          <InfoCard icon={Camera} tone="amber" label="Fotos" value={`${totalPhotos} en total`} />
          {(operation.lineaBlanca ?? []).length > 0 && (
            <InfoCard icon={Package} tone="amber" label="Productos" value={`${operation.lineaBlanca.length} producto(s)`} />
          )}
        </div>
      </section>

      <section className="detail-panel rounded-3xl p-3 space-y-2">
      {/* Continue button */}
      {operation.status === 'EN_PROCESO' && (
        <Button
          variant="primary"
          fullWidth
          size="lg"
          leftIcon={<Camera className="w-5 h-5" />}
          onClick={() => navigate(`/wizard/${operation.trackingCode}`)}
          className="shadow-md shadow-blue-900/20"
        >
          Continuar registro
        </Button>
      )}

      {/* Fila de acciones rápidas: WhatsApp · Compartir · Verificar fotos */}
      <ShareButton
        trackingCode={operation.trackingCode}
        companyId={operation.companyId}
        whatsappEnabled={sendWhatsapp}
        emailEnabled={emailAllowed}
        onRequireSync={() => setShowWaSync(true)}
        verifyButton={
          <VerifyPhotosButton trackingCode={operation.trackingCode} />
        }
      />

      {/* Modal: vinculación de WhatsApp (solo QR, sin ID de grupo) */}
      <Modal open={showWaSync} onClose={() => setShowWaSync(false)} z={95}
        title="Vincular WhatsApp" icon={<MessageCircle className="w-4 h-4 text-[var(--color-wa)]" />}>
        <WhatsAppSync syncOnly />
      </Modal>

      {/* Edit/Reopen button — visible when completed */}
      {operation.status === 'COMPLETADO' && (
        <Button
          variant="secondary"
          fullWidth
          leftIcon={<Edit3 className="w-4 h-4" />}
          onClick={async () => {
            try {
              await apiRequest(`/operations/${operation.trackingCode}/reopen`, { method: 'PATCH' })
              await load()
            } catch { /* silently fail */ }
          }}
          className="border-[var(--color-primary)] text-[var(--color-primary)] hover:bg-[var(--color-primary-bg)]"
        >
          Editar registro (volver a En proceso)
        </Button>
      )}

      {/* Acción destructiva separada del resto */}
      <div className="pt-2 mt-1 border-t border-[var(--color-border)]">
        <DeleteButton trackingCode={operation.trackingCode} />
      </div>
      </section>

      {/* ── Registro fotográfico ── */}
      {operation.photos.length > 0 && (
        <section className="detail-panel rounded-3xl p-3 sm:p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-bold text-[var(--color-text)] flex items-center gap-2">
              <Camera className="w-4 h-4 text-[var(--color-primary)]" /> Registro fotográfico
            </h4>
            <span className="rounded-full bg-[var(--color-primary-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--color-primary)]">{operation.photos.length} fotos</span>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {operation.photos.map((photo, i) => (
              <PhotoCard key={i} photo={photo} onClick={() => setLightbox(photo)} useCommentAsTitle />
            ))}
          </div>
        </section>
      )}

      {/* ── Productos ── */}
      {(operation.lineaBlanca ?? []).length > 0 && (
        <section className="detail-panel rounded-3xl p-3 sm:p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-bold text-[var(--color-text)] flex items-center gap-2">
              <Package className="w-4 h-4 text-amber-600" /> Productos
            </h4>
            <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700">{operation.lineaBlanca.length} producto(s)</span>
          </div>
          {operation.lineaBlanca.map((product) => (
            <Card key={product.productCode} padding="sm" className="space-y-2 rounded-2xl">
              <div className="flex items-center gap-2">
                <span className="w-1.5 self-stretch rounded-full bg-amber-400 flex-shrink-0" aria-hidden="true" />
                <p className="text-sm font-semibold flex-1 min-w-0 truncate">{product.productCode}</p>
                {product.isLineaBlanca && <span className="text-[11px] px-2 py-0.5 rounded-full bg-purple-100 text-purple-700 font-semibold">Línea blanca</span>}
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--color-text-2)]"><Camera className="w-3.5 h-3.5" aria-hidden="true" />{product.photos.length}</span>
              </div>
              {product.labelData && Object.values(product.labelData).some(Boolean) && (
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 px-3 py-2 rounded-xl bg-[var(--color-bg)] border border-[var(--color-border)] text-xs text-[var(--color-text-2)] [&_span]:text-[var(--color-text-3)]">
                  {product.labelData.poNumber && <p><span className="font-medium">PO:</span> {product.labelData.poNumber}</p>}
                  {product.labelData.np && <p><span className="font-medium">NP:</span> {product.labelData.np}</p>}
                  {product.labelData.sku && <p><span className="font-medium">SKU:</span> {product.labelData.sku}</p>}
                  {product.labelData.sscc && <p><span className="font-medium">SSCC:</span> {product.labelData.sscc}</p>}
                  {product.labelData.descripcion && <p className="col-span-2"><span className="font-medium">DESC:</span> {product.labelData.descripcion}</p>}
                  {product.labelData.destinatario && <p className="col-span-2"><span className="font-medium">Dest:</span> {product.labelData.destinatario}</p>}
                  {product.labelData.transportadora && <p><span className="font-medium">Transp:</span> {product.labelData.transportadora}</p>}
                </div>
              )}
              {product.photos.length > 0 && (
                <div className="grid grid-cols-2 gap-2">
                  {product.photos.map((photo, i) => (
                    <PhotoCard key={`p-${product.productCode}-${i}`} photo={photo} onClick={() => setLightbox(photo)} useCommentAsTitle />
                  ))}
                </div>
              )}
              {product.photos.length === 0 && (
                <p className="text-xs text-amber-700 bg-amber-50 rounded-lg text-center py-2">Sin fotos registradas</p>
              )}
            </Card>
          ))}
        </section>
      )}

      {/* ── Lightbox ── */}
      {lightbox && (
        <div className="fixed inset-0 z-[100] bg-black/90 flex flex-col" onClick={() => setLightbox(null)}>
          {/* Header */}
          <div className="flex items-center justify-between p-4 text-white">
            <div>
              <p className="text-sm font-semibold">{lightbox.stepName}</p>
              {lightbox.productCode && <p className="text-xs text-white/70">{lightbox.productCode}</p>}
              {lightbox.comment && <p className="text-xs text-white/60 mt-0.5">💬 {lightbox.comment}</p>}
            </div>
            <button className="w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center flex-shrink-0" aria-label="Cerrar foto" onClick={() => setLightbox(null)}>
              <X className="w-6 h-6 text-white" aria-hidden="true" />
            </button>
          </div>

          {/* Image */}
          <div className="flex-1 flex items-center justify-center p-4" onClick={(e) => e.stopPropagation()}>
            {getDriveImageUrl(lightbox) ? (
              <img
                src={getDriveImageUrl(lightbox)!}
                alt={lightbox.stepName}
                className="max-w-full max-h-full object-contain rounded-lg"
                onError={(e) => {
                  // Fallback: si la imagen falla, mostrar mensaje
                  (e.target as HTMLImageElement).style.display = 'none'
                  e.currentTarget.parentElement!.innerHTML = '<p class="text-white/60 text-sm text-center">No se pudo cargar la imagen.<br/>Ábrela directamente en Drive.</p>'
                }}
              />
            ) : (
              <p className="text-white/60 text-sm text-center">Imagen pendiente de verificación</p>
            )}
          </div>

          {/* Footer actions */}
          <div className="p-4 flex justify-center gap-4">
            {getDriveViewUrl(lightbox) && (
              <a href={getDriveViewUrl(lightbox)!} target="_blank" rel="noopener noreferrer"
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/10 text-white text-sm"
                onClick={(e) => e.stopPropagation()}>
                <ExternalLink className="w-4 h-4" /> Abrir en Drive
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function PhotoCard({ photo, onClick, useCommentAsTitle }: { photo: PhotoRecord; onClick: () => void; useCommentAsTitle?: boolean }) {
  // Audio: reproductor embebido.
  if (photo.mediaType === 'audio') {
    const url = getDriveViewUrl(photo)
    return (
      <div className="rounded-lg overflow-hidden border border-gray-200 bg-white shadow-sm p-2 space-y-1">
        <p className="text-[10px] font-medium text-gray-700 flex items-center gap-1"><Mic className="w-3 h-3 text-rose-500" /> {photo.comment || photo.fileName || 'Audio'}</p>
        {url ? <audio src={url} controls className="w-full h-8" /> : <p className="text-[9px] text-gray-400">Audio no disponible</p>}
      </div>
    )
  }
  // Documento: enlace para abrir/descargar.
  if (photo.mediaType === 'document') {
    const url = getDriveViewUrl(photo)
    return (
      <a href={url ?? '#'} target="_blank" rel="noopener noreferrer"
        className="rounded-lg overflow-hidden border border-gray-200 bg-white shadow-sm p-2.5 flex items-center gap-2 hover:shadow-md transition-shadow">
        <FileText className="w-5 h-5 text-blue-500 flex-shrink-0" />
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-gray-700 truncate">{photo.fileName || photo.comment || 'Documento'}</p>
          <p className="text-[9px] text-gray-400">Abrir documento</p>
        </div>
      </a>
    )
  }

  const imageUrl = getDriveImageUrl(photo)
  const isPending = !imageUrl
  const title = useCommentAsTitle && photo.comment ? photo.comment : photo.stepName
  // Fallback de thumbnail solo aplica a fotos de Drive (fileId = ID de Drive).
  // Para fotos en R2 (fileId con '/') el imageUrl ya es la URL final.
  const fallbackUrl = photo.fileId && photo.fileId !== 'pending' && !photo.fileId.includes('/')
    ? `https://drive.google.com/thumbnail?id=${photo.fileId}&sz=w400`
    : null

  return (
    <button onClick={onClick} className="text-left rounded-lg overflow-hidden border border-gray-200 bg-white shadow-sm hover:shadow-md transition-shadow">
      {/* Thumbnail */}
      <div className="aspect-[4/3] bg-gray-100 relative">
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={photo.stepName}
            className="w-full h-full object-cover"
            loading="lazy"
            onError={(e) => {
              // Fallback a thumbnail de Drive
              const img = e.target as HTMLImageElement
              if (fallbackUrl && img.src !== fallbackUrl) {
                img.src = fallbackUrl
              } else {
                img.style.display = 'none'
              }
            }}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <Camera className="w-6 h-6 text-gray-300" />
          </div>
        )}
        {isPending && (
          <div className="absolute inset-0 bg-gray-200/80 flex items-center justify-center">
            <span className="text-[9px] text-gray-500 font-medium">Pendiente sincronizar</span>
          </div>
        )}
      </div>
      {/* Info */}
      <div className="p-1.5">
        <p className="text-[10px] font-medium text-gray-700 truncate">{title}</p>
        {!useCommentAsTitle && photo.comment && (
          <p className="text-[9px] text-gray-400 truncate flex items-center gap-0.5 mt-0.5">
            <MessageSquare className="w-2.5 h-2.5" /> {photo.comment}
          </p>
        )}
      </div>
    </button>
  )
}

/**
 * Compartir el registro: abre un modal para elegir WhatsApp o Correo.
 * - WhatsApp: si hay más de un chat/grupo configurado, el usuario selecciona a
 *   cuáles enviar (se envía una vez por cada destino). Si hay uno, va directo.
 * - Correo: envía al/los correo(s) configurados en Ajustes.
 */
type WaDest = { id: string; label: string; to: string }
function ShareButton({
  trackingCode,
  companyId,
  whatsappEnabled = true,
  emailEnabled = true,
  onRequireSync,
  verifyButton,
}: {
  trackingCode: string
  companyId?: string
  whatsappEnabled?: boolean
  /** El cargo puede enviar el registro por correo. */
  emailEnabled?: boolean
  /** Se invoca si WhatsApp no se pudo conectar automáticamente (requiere QR). */
  onRequireSync?: () => void
  /** Tercer botón opcional en la fila de acciones (p. ej. "Verificar fotos"). */
  verifyButton?: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<'channel' | 'whatsapp'>('channel')
  const [msg, setMsg] = useState<string | null>(null)
  const [dests, setDests] = useState<WaDest[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [emailTo, setEmailTo] = useState('')
  const [connecting, setConnecting] = useState(false)
  // Contacto escrito sin pulsar "Agregar" (también se envía).
  const [pending, setPending] = useState<PendingContact>(EMPTY_PENDING)
  const groupNames = useGroupNames(companyId ?? '', open && step === 'whatsapp')

  const openModal = async (initialStep: 'channel' | 'whatsapp' = 'channel') => {
    setOpen(true); setStep(initialStep); setMsg(null); setSelected(new Set()); setPending(EMPTY_PENDING)
    if (companyId) {
      try {
        const r = await apiRequest<{ destinations?: WaDest[]; whatsappTo?: string }>(
          `/settings/whatsapp?companyId=${encodeURIComponent(companyId)}`,
        )
        const list = (r.destinations ?? []).filter((d) => d?.to)
        if (list.length === 0 && r.whatsappTo) list.push({ id: 'legacy', label: 'Chat configurado', to: r.whatsappTo })
        setDests(list)
        if (initialStep === 'whatsapp') setSelected(new Set(list.map((d) => d.to)))
      } catch { setDests([]) }
      try {
        const e = await apiRequest<{ emailTo: string }>(`/settings/email?companyId=${encodeURIComponent(companyId)}`)
        setEmailTo((e.emailTo ?? '').trim())
      } catch { setEmailTo('') }
    }
  }

  // Atajo: abre directamente el selector de chats de WhatsApp (sin pasar por
  // el paso de elegir canal). Usado por el botón rápido "WhatsApp".
  const openWhatsAppDirect = () => { void openModal('whatsapp') }

  // Envía a WhatsApp. `tos`: lista de destinos; si está vacía, usa el default del backend.
  // Segundo plano: cierra el modal al instante; el resultado llega como
  // notificación flotante y se puede seguir usando la app mientras tanto.
  // Antes de enviar, asegura que la sesión de WhatsApp esté conectada; si no
  // se pudo reconectar sola, abre el panel de vinculación para que el usuario
  // escanee el QR (evita errores y que no se envíen todas las imágenes).
  const sendWhatsApp = async (tos: string[]) => {
    setMsg(null)
    setConnecting(true)
    const connected = await ensureWhatsAppConnected()
    setConnecting(false)
    if (!connected) {
      notifyToast(
        'error',
        'WhatsApp no conectado',
        'No se pudo reconectar la sesión de WhatsApp. Toca para abrir la vinculación y volver a conectar.',
        'whatsapp',
        { label: 'Abrir vinculación', run: () => { setOpen(false); onRequireSync?.() } },
      )
      return
    }
    setOpen(false)
    sendOperationWhatsAppInBackground(trackingCode, tos)
  }

  // Siempre muestra el selector: chats guardados (preseleccionados) + contactos.
  const onPickWhatsApp = () => {
    setStep('whatsapp'); setSelected(new Set(dests.map((d) => d.to))); setPending(EMPTY_PENDING)
  }

  const pendingDest = pendingTo(pending)
  const sendCount = selected.size + (pendingDest && !selected.has(pendingDest) ? 1 : 0)
  const confirmWhatsApp = () => {
    const tos = new Set(selected)
    const p = commitPending(companyId ?? '', pending)
    if (p) tos.add(p)
    if (tos.size) sendWhatsApp([...tos])
  }

  const sendEmail = () => {
    if (!emailEnabled) return
    if (!emailTo) {
      notifyToast('error', 'No hay correo destinatario', 'Añádelo en Configuración → Enviar por correo.', 'email')
      return
    }
    setMsg(null)
    setOpen(false)
    sendOperationEmailInBackground(trackingCode, emailTo)
  }

  const canShare = whatsappEnabled || emailEnabled
  const toggle = (to: string) => {
    setSelected((prev) => { const n = new Set(prev); n.has(to) ? n.delete(to) : n.add(to); return n })
  }

  return (
    <div className="space-y-2">
      <div className={`grid gap-2 ${['grid-cols-1', 'grid-cols-1', 'grid-cols-2', 'grid-cols-3'][[whatsappEnabled, canShare, Boolean(verifyButton)].filter(Boolean).length]}`}>
        {/* Botón rápido de WhatsApp: abre directamente el selector de chats. */}
        {whatsappEnabled && (
          <button
            onClick={openWhatsAppDirect}
            disabled={connecting}
            className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-[var(--color-wa)]/20 bg-[var(--color-wa)]/5 text-[var(--color-wa)] text-sm font-semibold hover:bg-[var(--color-wa)]/10 active:scale-[0.98] transition-colors disabled:opacity-50"
          >
            {connecting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <MessageCircle className="w-4 h-4" />}
            WhatsApp
          </button>
        )}
        {canShare && (
        <button
          onClick={() => void openModal()}
          className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-gray-200 bg-white text-gray-700 text-sm font-semibold hover:bg-gray-50 active:scale-[0.98] transition-colors"
        >
          <Share2 className="w-4 h-4" />
          Compartir
        </button>
        )}
        {verifyButton}
      </div>
      {msg && (
        <div className={`p-2.5 rounded-lg text-xs text-center ${msg.startsWith('✓') ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
          {msg}
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-[95] bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-xl max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
              <h3 className="text-sm font-bold text-gray-800 flex items-center gap-2">
                <Share2 className="w-4 h-4 text-[var(--color-wa)]" /> {step === 'channel' ? 'Enviar registro' : 'Elige los chats'}
              </h3>
              <button onClick={() => setOpen(false)} className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center">
                <X className="w-4 h-4 text-gray-500" />
              </button>
            </div>

            {step === 'channel' ? (
              <div className="p-4 space-y-2">
                <p className="text-xs text-gray-500 mb-1">¿Por dónde quieres enviar el registro?</p>
                {whatsappEnabled && (
                <button onClick={() => onPickWhatsApp()} disabled={connecting}
                  className="w-full flex items-center gap-3 p-3 rounded-xl border border-gray-200 hover:border-[var(--color-wa)] hover:bg-emerald-50 transition-colors disabled:opacity-50">
                  <div className="w-10 h-10 rounded-full bg-[var(--color-wa)]/10 flex items-center justify-center flex-shrink-0">
                    {connecting ? <RefreshCw className="w-5 h-5 text-[var(--color-wa)] animate-spin" /> : <MessageCircle className="w-5 h-5 text-[var(--color-wa)]" />}
                  </div>
                  <div className="text-left">
                    <p className="text-sm font-semibold text-gray-800">WhatsApp</p>
                    <p className="text-[11px] text-gray-400">{connecting ? 'Conectando WhatsApp…' : dests.length ? `${dests.length} chat(s) guardado(s) o un contacto` : 'Elige un contacto o escribe un número'}</p>
                  </div>
                </button>
                )}
                {emailEnabled && (
                <button onClick={sendEmail}
                  className="w-full flex items-center gap-3 p-3 rounded-xl border border-gray-200 hover:border-indigo-400 hover:bg-indigo-50 transition-colors disabled:opacity-50">
                  <div className="w-10 h-10 rounded-full bg-indigo-50 flex items-center justify-center flex-shrink-0">
                    <Mail className="w-5 h-5 text-indigo-500" />
                  </div>
                  <div className="text-left min-w-0">
                    <p className="text-sm font-semibold text-gray-800">Correo electrónico</p>
                    <p className="text-[11px] text-gray-400 truncate">
                      {emailTo ? `Enviar a: ${emailTo}` : 'Sin correo configurado (ve a Configuración)'}
                    </p>
                  </div>
                </button>
                )}
              </div>
            ) : (
              <>
                <div className="overflow-y-auto p-4 space-y-2">
                  {dests.length > 0 && (
                    <p className="text-[11px] font-semibold text-gray-500 uppercase">Grupos y chats guardados</p>
                  )}
                  {dests.map((d) => {
                    const on = selected.has(d.to)
                    return (
                      <button key={d.id} onClick={() => toggle(d.to)}
                        className={`w-full flex items-center gap-3 p-3 rounded-xl border transition-colors text-left ${on ? 'border-[var(--color-wa)] bg-emerald-50' : 'border-gray-200 hover:bg-gray-50'}`}>
                        <div className={`w-5 h-5 rounded border flex items-center justify-center flex-shrink-0 ${on ? 'bg-[var(--color-wa)] border-[var(--color-wa)]' : 'border-gray-300'}`}>
                          {on && <CheckCircle2 className="w-4 h-4 text-white" />}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-800 truncate">{chatLabel(d, groupNames)}</p>
                          <p className="text-[10px] text-gray-400 truncate">{isGroupJid(d.to) ? 'Grupo' : formatPhone(d.to)}</p>
                        </div>
                      </button>
                    )
                  })}
                  <WaContactsPicker companyId={companyId ?? ''} selected={selected} onSelectedChange={setSelected}
                    pending={pending} onPendingChange={setPending} />
                </div>
                <div className="flex items-center gap-2 px-4 py-3 border-t border-gray-200">
                  <button onClick={() => setStep('channel')} className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600">Atrás</button>
                  <button onClick={confirmWhatsApp} disabled={sendCount === 0}
                    className="flex-1 py-2.5 rounded-xl bg-[var(--color-wa)] text-white font-semibold text-sm disabled:opacity-50 flex items-center justify-center gap-2">
                    <Send className="w-4 h-4" />
                    Enviar ({sendCount})
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Verifica la integridad de las fotos del registro.
 *
 * Llama a POST /photos/sync/:trackingCode (diagnóstico de solo lectura) que
 * cuenta las fotos cuya subida al almacenamiento falló en el pasado y quedaron
 * irrecuperables (`fileId='pending'`). Muestra cuántas y de qué productos, para
 * que el operador sepa cuáles volver a tomar. No borra ni modifica nada.
 */
type SyncResult = {
  message: string
  unrecoverable: number
  brokenGeneral: number
  brokenByProduct: Array<{ productCode: string; broken: number }>
}
function VerifyPhotosButton({ trackingCode }: { trackingCode: string }) {
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<SyncResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const verify = async () => {
    setChecking(true); setError(null); setResult(null)
    try {
      const r = await apiRequest<SyncResult>(`/photos/sync/${trackingCode}`, { method: 'POST' })
      setResult(r)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron verificar las fotos.')
    } finally {
      setChecking(false)
    }
  }

  const ok = result && result.unrecoverable === 0

  return (
    <div className="space-y-2">
      <Button
        variant="secondary"
        fullWidth
        loading={checking}
        leftIcon={<ShieldCheck className="w-4 h-4" />}
        onClick={() => void verify()}
        className="border-gray-300 text-gray-700 hover:bg-gray-50"
      >
        {checking ? 'Verificando fotos…' : 'Verificar fotos'}
      </Button>

      {error && (
        <div className="p-2.5 rounded-lg text-xs text-center bg-red-50 text-red-700">{error}</div>
      )}

      {result && (
        <div className={`p-3 rounded-lg text-xs space-y-1.5 ${ok ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'}`}>
          <p className="flex items-center gap-1.5 font-medium">
            {ok
              ? <><CheckCircle2 className="w-4 h-4" /> {result.message}</>
              : <><AlertTriangle className="w-4 h-4" /> {result.message}</>}
          </p>
          {!ok && (
            <>
              {result.brokenGeneral > 0 && (
                <p>• Registro fotográfico: {result.brokenGeneral} foto(s) sin subir.</p>
              )}
              {result.brokenByProduct.map((p) => (
                <p key={p.productCode}>• Producto {p.productCode}: {p.broken} foto(s) sin subir.</p>
              ))}
              <p className="text-[11px] text-amber-700/80 pt-0.5">
                Estas fotos no llegaron al servidor y deben volver a tomarse desde “Continuar registro”.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function DeleteButton({ trackingCode }: { trackingCode: string }) {
  const navigate = useNavigate()
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const handleDelete = async () => {
    setDeleting(true)
    try {
      await apiRequest(`/operations/${trackingCode}`, { method: 'DELETE' })
      navigate('/history', { replace: true })
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Error al eliminar')
      setDeleting(false)
      setConfirming(false)
    }
  }

  if (confirming) {
    return (
      <div className="p-3 rounded-xl border border-red-200 bg-red-50 space-y-2">
        <p className="text-sm text-red-800 font-medium">¿Eliminar esta operación?</p>
        <p className="text-xs text-red-600">Se eliminará el registro de MongoDB y la carpeta completa de Drive con todas las fotos. Esta acción no se puede deshacer.</p>
        <div className="flex gap-2">
          <Button variant="secondary" fullWidth onClick={() => setConfirming(false)}>
            Cancelar
          </Button>
          <Button
            variant="danger"
            fullWidth
            loading={deleting}
            leftIcon={<Trash2 className="w-4 h-4" />}
            onClick={() => void handleDelete()}
          >
            {deleting ? 'Eliminando...' : 'Confirmar'}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <Button
      variant="secondary"
      fullWidth
      leftIcon={<Trash2 className="w-4 h-4" />}
      onClick={() => setConfirming(true)}
      className="border-red-200 text-red-600 hover:bg-red-50"
    >
      Eliminar operación
    </Button>
  )
}

/** Color del ícono por tipo de dato: personas/documento, tiempo, lugares, conteos. */
const INFO_TONES = {
  blue: 'bg-blue-100 text-blue-700',
  purple: 'bg-purple-100 text-purple-700',
  emerald: 'bg-emerald-100 text-emerald-700',
  amber: 'bg-amber-100 text-amber-700',
} as const

function InfoCard({ icon: Icon, label, value, tone = 'blue' }: {
  icon: React.ComponentType<{ className?: string }>
  label: string
  value: string
  tone?: keyof typeof INFO_TONES
}) {
  return (
    <div className="detail-hero__info min-h-[3.25rem] rounded-2xl px-2.5 py-2 flex items-center gap-2.5 min-w-0">
      <span className={`w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 ${INFO_TONES[tone]}`}>
        <Icon className="w-4 h-4" />
      </span>
      <div className="min-w-0">
        <p className="detail-hero__muted text-[10px] font-semibold tracking-wide uppercase">{label}</p>
        <p className="text-sm font-semibold truncate" title={value}>{value}</p>
      </div>
    </div>
  )
}
