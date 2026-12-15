import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { AlertCircle, ArrowLeft, Activity, Calendar, Camera, CheckCircle2, ClipboardPaste, Database, Edit3, FileText, Image as ImageIcon, ImagePlus, Link2, Loader2, Mail, MapPin, Mic, MessageCircle, Package, Pencil, Plus, QrCode, RefreshCw, RotateCw, Search, Send, SlidersHorizontal, Trash2, Truck, User, Wifi, WifiOff, X } from 'lucide-react'
import { apiRequest, readCachedOperationTypes, fetchPhotoForEdit, fileToBase64, makeClientKey, NetworkError, replacePhotoImage, searchInSheet, uploadPhotosBatch, uploadProductPhotosBatch, warmSheetCache, type CompanySheet, type LabelData, type Operation, type OperationType, type SheetSearchItem, type UploadPhotoResponse } from '../lib/api'
import { CameraCapture, type MultiCaptureResult } from '../components/CameraCapture'
import { SheetsModal } from '../components/SheetsModal'
import { DbProductSearch } from '../components/DbProductSearch'
import { WhatsAppSync } from '../components/WhatsAppSync'
import { WhatsAppSendButton } from '../components/WhatsAppSendButton'
import { EMPTY_PENDING, WaContactsPicker, commitPending, pendingTo, useGroupNames, type PendingContact } from '../components/WaContactsPicker'
import { chatLabel, formatPhone, isGroupJid } from '../lib/wa-contacts'
import { AudioRecorder } from '../components/AudioRecorder'
import { CatalogPicker } from '../components/CatalogPicker'
import { ImageEditor } from '../components/ImageEditor'
import { Button, ErrorState, LoadingState, Modal, ModalSurface } from '../components/ui'
import { cachePhoto, claimForegroundUpload, cleanExpiredPhotos, getCachedPhotos, markAsUploaded, releaseForegroundUpload, resetPendingForRetry, uploadPendingInBackground, type CachedPhoto } from '../lib/photo-cache'
import { PHOTOS_PER_REQUEST, uploadInChunks, withTimeout } from '../lib/upload-chunks'
import { isTransientError, noteNetworkFailure, photosPerRequest } from '../lib/photo-retry'

/** Señal débil o servidor ocupado: se detiene la tanda y el resto queda para el reintento automático. */
function stopOnWeakSignal(err: unknown): boolean {
  const transient = isTransientError(err)
  if (transient) noteNetworkFailure()
  return transient
}
import { findDbProduct } from '../lib/product-variant'
import { indexAfterRemove, rotateDataUrl } from '../lib/image-edit'
import { getFrequentTemplates, saveTemplate, deleteTemplate, type TextTemplate } from '../lib/text-templates'
import { GuideModal, type GuideStep } from '../components/GuideModal'
import { compressImageToBase64 } from '../lib/image-compress'
import { operationTypeLabel } from '../lib/constants'
import { BarcodeScanner } from '../components/BarcodeScanner'
import { SCAN_PRIORITY, useHardwareScanner } from '../lib/hardware-scanner'
import { runSendInBackground, sendMany, notifyToast } from '../lib/background-send'
import { sendOperationEmailInBackground, sendOperationWhatsAppInBackground } from '../lib/operation-share'
import { waSend } from '../lib/wa-send'
import { missingAction, waSendTracked, type MissingSink } from '../lib/wa-retry'
import { ensureWhatsAppConnected } from '../lib/ensure-whatsapp-connected'
import type { PhotoRecord } from '../lib/api'
import { useTracerFeatures } from '../lib/tracer-features'
import { EmailRecipientsModal } from '../components/EmailRecipientsModal'
import { OPERATION_UPDATED_EVENT } from '../lib/scan-lookup'
import { getCompanyId } from '../lib/context'
import { touchActivity } from '../lib/auth'
import { getRecordSettings, setRecordSettings, DEFAULT_RECORD_SETTINGS, type RecordSettings } from '../lib/record-settings'
import { getPrimarySheetId, getSheetColumns, type SheetColumnSettings } from '../lib/db-settings'
import { useOperationLive } from '../hooks/useOperationLive'
import { collectAllServerPhotos, pendingLocalPhotos } from '../lib/photo-reconcile'
import { canReadClipboard, onlyImageFiles, resolveTrayDestination } from '../lib/tray-destination'
import { saveTrayDraft, loadTrayDraft, clearTrayDraft } from '../lib/tray-cache'
import { rememberLastProduct, getLastProduct } from '../lib/last-product'
import { adjustReceived, receivedKey, refreshReceived, useReceivedMap } from '../lib/received-store'
import { ReceivedQty } from '../components/ReceivedQty'

/** URL directa de R2: driveUrl http(s) que no es de Google. */
function directUrl(photo: Pick<PhotoRecord, 'driveUrl'>): string | null {
  const u = photo.driveUrl
  if (!u || u === 'pending-verification') return null
  if (/^https?:\/\//.test(u) && !/google\.com|googleusercontent\.com/.test(u)) return u
  return null
}

/** URL de imagen embebible para una foto (R2 directo o CDN de Drive). */
function photoSrc(photo: Pick<PhotoRecord, 'driveUrl' | 'fileId'>, size = 400): string | null {
  const direct = directUrl(photo)
  if (direct) return direct
  const { fileId } = photo
  if (!fileId || fileId === 'pending' || fileId === 'note') return null
  if (fileId.includes('/')) return null // key de R2 sin URL directa
  return `https://lh3.googleusercontent.com/d/${fileId}=w${size}`
}

/** Clave estable para emparejar foto remota con su espejo local. */
function localMirrorKey(photo: { productCode?: string; clientKey?: string; timestamp: string | number }): string {
  const isoTs = typeof photo.timestamp === 'number' ? new Date(photo.timestamp).toISOString() : photo.timestamp
  return `${photo.productCode ?? '__general__'}::${photo.clientKey ?? isoTs}`
}

/**
 * Procesa una lista con concurrencia limitada.
 *
 * Decodificar y comprimir muchas imágenes a la vez dispara el uso de memoria y
 * bloquea el hilo principal en móviles (la app se "congelaba"). Con un límite
 * bajo se mantiene fluida sin perder velocidad apreciable.
 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<Array<PromiseSettledResult<R>>> {
  const results = new Array<PromiseSettledResult<R>>(items.length)
  let cursor = 0
  const size = Math.max(1, Math.min(limit, items.length))
  const workers = Array.from({ length: size }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      try {
        results[index] = { status: 'fulfilled', value: await fn(items[index], index) }
      } catch (reason) {
        results[index] = { status: 'rejected', reason }
      }
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * Convierte un dataURL (data:image/...;base64,XXXX) en un objectURL `blob:`.
 *
 * Por qué (Opción 11): renderizar muchos `<img src>` con dataURLs base64 obliga
 * al navegador a mantener el string base64 completo EN MEMORIA por cada <img>
 * (decodificado + la cadena), lo que dispara el uso de RAM con varias fotos en
 * móviles de gama baja. Un objectURL es una referencia ligera a un Blob, mucho
 * más barata de renderizar. El dataURL base64 se conserva como fuente de verdad
 * (persistencia/subida/OCR/editor); el objectURL es SOLO para pintar la imagen.
 *
 * Devuelve null si el `src` no es un dataURL (p. ej. una URL http del servidor,
 * que se usa tal cual al editar una foto ya subida).
 */
function dataUrlToObjectUrl(src: string): string | null {
  if (!src.startsWith('data:')) return null
  try {
    const [head, b64] = src.split(',')
    if (!b64) return null
    const mime = head.match(/data:([^;]+)/)?.[1] ?? 'image/jpeg'
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return URL.createObjectURL(new Blob([bytes], { type: mime }))
  } catch {
    return null
  }
}

const WIZARD_GUIDE: GuideStep[] = [
  {
    emoji: '💬',
    title: 'Registro tipo chat',
    description: 'Cada foto y producto aparece como un mensaje. Escribe la descripción en la barra inferior y adjunta las fotos, igual que en WhatsApp.',
  },
  {
    emoji: '➕',
    title: 'Botón "+"',
    description: 'Toca el botón "+" para agregar un producto o seleccionar una imagen desde tu galería.',
  },
  {
    emoji: '📷',
    title: 'Toma fotos',
    description: 'Usa el ícono de cámara para abrir la cámara del dispositivo. Las fotos se guardan temporalmente y se suben a Drive en segundo plano.',
  },
  {
    emoji: '🔖',
    title: 'Escanea códigos',
    description: 'Al crear un producto puedes escanear su código de barras. El nombre lo escribes como comentario en el modal.',
  },
  {
    emoji: '✅',
    title: 'Comparte al terminar',
    description: 'Cuando completes la operación, usa "Compartir" para enviar el registro con sus fotos por WhatsApp.',
  },
]

/** Tope de fotos por tanda en la bandeja de revisión. Acota el uso de memoria
 *  (dataURLs base64 en estado + render de <img>) para no cerrar la app en
 *  móviles de poca RAM. 12 es un punto seguro; al llegar se pide enviar la
 *  tanda y continuar con otra. */
const MAX_TRAY_PHOTOS = 12

export function WizardPage() {
  const { trackingCode } = useParams<{ trackingCode: string }>()
  const navigate = useNavigate()

  // Retroceso: respeta el historial interno del módulo. Si hay una pantalla
  // anterior dentro de trazabilidad (Registro/Detalle/Documentos…), vuelve a
  // ella; si el formulario es la primera entrada (p. ej. enlace directo o
  // recarga), va al inicio para no salir del módulo.
  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
    if (idx > 0) navigate(-1)
    else navigate('/', { replace: true })
  }

  const [operation, setOperation] = useState<Operation | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [showCamera, setShowCamera] = useState(false)
  const [showScanner, setShowScanner] = useState(false)

  const features = useTracerFeatures()
  // Modal para escribir el/los correo(s) al enviar el registro por correo.
  const [emailOpen, setEmailOpen] = useState(false)

  // ── Sesión persistente y carga optimizada ──
  // Mantiene la sesión activa cada 2 min mientras la vista está abierta (Req 3.5).
  useEffect(() => {
    const id = setInterval(() => touchActivity(), 2 * 60 * 1000)
    return () => clearInterval(id)
  }, [])

  // Menú dinámico de acciones (basado en configuración y permisos)
  const plusMenuItems = useMemo(() => {
    const items = []
    if (features.addProduct) {
      items.push({
        id: 'product',
        label: 'Producto',
        icon: Package,
        color: 'linear-gradient(135deg, #0ea5e9, #2563eb)',
        onClick: () => { setShowPlusMenu(false); setShowAddProductModal(true) }
      })
    }
    if (features.sheetsEnabled) {
      items.push({
        id: 'database',
        label: 'Base Datos',
        icon: Database,
        color: 'linear-gradient(135deg, #10b981, #0d9488)',
        onClick: () => { setShowPlusMenu(false); setShowDbModal(true) }
      })
    }
    if (features.selectImage) {
      items.push({
        id: 'gallery',
        label: 'Galería',
        icon: ImageIcon,
        color: 'linear-gradient(135deg, #d946ef, #9333ea)',
        onClick: () => { setShowPlusMenu(false); trayGalleryRef.current?.click() }
      })
    }
    if (features.pasteImage) {
      items.push({
        id: 'paste',
        label: 'Pegar',
        icon: ClipboardPaste,
        color: 'linear-gradient(135deg, #06b6d4, #0284c7)',
        onClick: () => { setShowPlusMenu(false); void pasteImageFromClipboard() }
      })
    }
    if (features.whatsappAudio) {
      items.push({
        id: 'audio',
        label: 'Audio',
        icon: Mic,
        color: 'linear-gradient(135deg, #f97316, #f43f5e)',
        onClick: () => { setShowPlusMenu(false); setShowAudioRecorder(true) }
      })
    }
    if (features.whatsappCatalog) {
      items.push({
        id: 'catalog',
        label: 'Catálogo',
        icon: Package,
        color: 'linear-gradient(135deg, #fbbf24, #f97316)',
        onClick: () => { setShowPlusMenu(false); setShowCatalogPicker(true) }
      })
    }
    if (features.whatsappDocument) {
      items.push({
        id: 'document',
        label: 'Documento',
        icon: FileText,
        color: 'linear-gradient(135deg, #6366f1, #1d4ed8)',
        onClick: () => { document.getElementById('plus-menu-doc-input')?.click() }
      })
    }
    if (features.registrarActividad) {
      items.push({
        id: 'activity',
        label: 'Actividad',
        icon: Activity,
        color: 'linear-gradient(135deg, #8b5cf6, #4f46e5)',
        onClick: () => { setShowPlusMenu(false); setShowActivityModal(true) }
      })
    }
    return items
    // `pasteImageFromClipboard` es un useCallback estable declarado más abajo;
    // se referencia dentro del callback (resuelto en tiempo de ejecución), por
    // eso NO va en el array de dependencias (evita el uso-antes-de-declarar).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [features])

  // ── Captura con la app de cámara del dispositivo (estilo WhatsApp) ──
  // Las fotos tomadas se acumulan aquí y se revisan antes de enviar.
  const [captureTray, setCaptureTray] = useState<string[]>([]) // dataURLs de las fotos tomadas
  // Comentario OPCIONAL por cada foto de la bandeja (paralelo a captureTray).
  // Estilo WhatsApp: cada foto puede llevar su propio texto.
  const [trayComments, setTrayComments] = useState<string[]>([])
  // Producto vinculado POR foto (paralelo a captureTray). null = general.
  // Permite mezclar varios productos en una misma tanda: cada foto recuerda el
  // producto que estaba activo al tomarla y al enviar se agrupan por producto.
  const [trayPhotoProducts, setTrayPhotoProducts] = useState<(string | null)[]>([])
  // Índice de la foto que se está viendo a pantalla completa (visor estilo
  // WhatsApp con barra "Añade un comentario…"). null = visor cerrado.
  const [trayFullIdx, setTrayFullIdx] = useState<number | null>(null)
  const [showCaptureTray, setShowCaptureTray] = useState(false)
  const [trayMessage, setTrayMessage] = useState('')
  const [traySending, setTraySending] = useState(false)
  // Progreso REAL de subida de la tanda (Opción 10): fotos ya confirmadas por
  // el servidor sobre el total. null = no se está subiendo. Alimenta la barra
  // de progreso del botón "Enviar" en vez del texto genérico "Subiendo…".
  const [trayUploadProgress, setTrayUploadProgress] = useState<{ done: number; total: number } | null>(null)
  // Índice de la foto de la bandeja que se está editando con el marcador.
  const [trayEditIdx, setTrayEditIdx] = useState<number | null>(null)

  // Editor de imagen para re-editar una foto ya guardada en el servidor.
  // Guarda el índice original para eliminar la foto vieja tras confirmar.
  const [photoEditTarget, setPhotoEditTarget] = useState<{ idx: number; src: string; comment: string; fileId?: string } | null>(null)
  const nativeCameraRef = useRef<HTMLInputElement>(null)
  // Input dedicado para la opción "Galería" del menú "+": antes apuntaba al
  // input de una tarjeta de producto (que puede no estar montada) y por eso no
  // hacía nada. Este SIEMPRE existe y alimenta la bandeja de revisión.
  const trayGalleryRef = useRef<HTMLInputElement>(null)

  // Línea Blanca
  const [lbProductCode, setLbProductCode] = useState('')
  const [lbIsLineaBlanca, setLbIsLineaBlanca] = useState(false)
  const [activeLbProduct, setActiveLbProduct] = useState<string | null>(null)
  const [lbAdding, setLbAdding] = useState(false)
  const [lbCameraOpen, setLbCameraOpen] = useState(false)
  const [lbLabelData, setLbLabelData] = useState<LabelData | null>(null)

  // Photo editing
  const [editingPhotoIdx, setEditingPhotoIdx] = useState<number | null>(null)
  const [editComment, setEditComment] = useState('')

  // ── Selección de mensajes estilo WhatsApp ──
  // selectMode activa los checkboxes; selectedPhotos guarda los índices reales
  // (en operation.photos) de los mensajes marcados.
  const [selectMode, setSelectMode] = useState(false)
  const [selectedPhotos, setSelectedPhotos] = useState<Set<number>>(new Set())
  // Productos seleccionados (por productCode) en el modo selección.
  const [selectedProducts, setSelectedProducts] = useState<Set<string>>(new Set())
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const exitSelectMode = () => { setSelectMode(false); setSelectedPhotos(new Set()); setSelectedProducts(new Set()) }
  const toggleSelectProduct = (code: string) => {
    setSelectedProducts((prev) => { const n = new Set(prev); n.has(code) ? n.delete(code) : n.add(code); return n })
  }
  // Elimina los mensajes seleccionados (de mayor a menor índice para no desplazarlos).
  const deleteSelectedPhotos = async () => {
    if (!trackingCode || selectedPhotos.size === 0) return
    if (!window.confirm(`¿Eliminar ${selectedPhotos.size} mensaje(s)? Esta acción no se puede deshacer.`)) return
    const idxs = Array.from(selectedPhotos).sort((a, b) => b - a)
    setUploading(true)
    try {
      for (const idx of idxs) {
        await apiRequest(`/photos/${trackingCode}/${idx}`, { method: 'DELETE' })
      }
      setFeedback(`✓ ${idxs.length} mensaje(s) eliminado(s)`)
      exitSelectMode()
      await loadOperation()
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al eliminar.')
    } finally {
      setUploading(false)
    }
  }
  const toggleSelectPhoto = (idx: number) => {
    setSelectedPhotos((prev) => {
      const n = new Set(prev)
      n.has(idx) ? n.delete(idx) : n.add(idx)
      return n
    })
  }
  // Pulsación larga sobre una burbuja → entra en modo selección y la marca.
  const startLongPress = (idx: number) => {
    if (selectMode) return
    if (longPressTimer.current) clearTimeout(longPressTimer.current)
    longPressTimer.current = setTimeout(() => {
      setSelectMode(true)
      setSelectedPhotos(new Set([idx]))
    }, 450)
  }
  const cancelLongPress = () => {
    if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null }
  }
  // Pulsación larga sobre una tarjeta de producto → entra en selección marcándolo.
  const startLongPressProduct = (code: string) => {
    if (selectMode) return
    if (longPressTimer.current) clearTimeout(longPressTimer.current)
    longPressTimer.current = setTimeout(() => {
      setSelectMode(true)
      setSelectedProducts(new Set([code]))
    }, 450)
  }

  // ── Ajustes POR REGISTRO (marca de agua, etc.) — locales del dispositivo ──
  const [showRecordSettings, setShowRecordSettings] = useState(false)
  const [recordSettings, setRecordSettingsState] = useState<RecordSettings>(DEFAULT_RECORD_SETTINGS)
  // Carga los ajustes guardados de este registro. Si el registro no tiene una
  // DATA fijada, hereda la DATA PRINCIPAL de la empresa (y su mapeo de columnas),
  // configurada desde la vista de base de datos.
  useEffect(() => {
    if (!trackingCode) return
    const rs = getRecordSettings(trackingCode)
    if (!rs.dbSheetId) {
      // Sin tabla fijada → hereda la DATA PRINCIPAL de la empresa.
      const cid = getCompanyId()
      const primaryId = getPrimarySheetId(cid)
      if (primaryId) {
        rs.dbSheetId = primaryId
        // El nombre se resuelve luego con la lista de tablas; aquí basta el id.
      }
    }
    setRecordSettingsState(rs)
  }, [trackingCode])
  // Guarda un cambio de ajuste (persistente por registro).
  const updateRecordSetting = (patch: Partial<RecordSettings>) => {
    setRecordSettingsState((prev) => {
      const next = { ...prev, ...patch }
      if (trackingCode) setRecordSettings(trackingCode, next)
      return next
    })
  }
  // Opciones de estampado que respetan los ajustes del registro, para pasar a
  // compressImageToBase64 y a la cámara.
  const stampOpts = useMemo(() => ({
    stamp: features.watermark && recordSettings.watermark,
    stampParts: {
      date: features.watermarkDate && recordSettings.watermarkDate,
      time: features.watermarkTime && recordSettings.watermarkTime,
      location: features.watermarkLocation && recordSettings.watermarkLocation,
    },
  }), [features, recordSettings])
  // Ref siempre actualizado, para usarlo dentro de callbacks memorizados.
  const stampOptsRef = useRef(stampOpts)
  useEffect(() => { stampOptsRef.current = stampOpts }, [stampOpts])

  // ── Base de datos (tabla DATA) fijada para ESTE registro ──
  // Lista de tablas disponibles de la empresa para elegir cuál usar en este
  // registro. El mapeo de columnas (código/descripción) es GLOBAL (db-settings).
  const [dbSheets, setDbSheets] = useState<CompanySheet[]>([])
  // Ref a los ajustes del registro, para usarlos en callbacks sin recrearlos.
  const recordSettingsRef = useRef(recordSettings)
  useEffect(() => { recordSettingsRef.current = recordSettings }, [recordSettings])
  /**
   * Columnas efectivas de la DATA: las configuradas PARA LA TABLA que usa este
   * registro (cada tabla tiene su propia configuración, hecha en la vista de
   * Base de datos). El registro solo decide QUÉ tabla usar.
   */
  const getDbCols = useCallback((): SheetColumnSettings & { extra: number[] } => {
    const cid = getCompanyId()
    const sheetId = recordSettingsRef.current.dbSheetId || getPrimarySheetId(cid)
    const cols = sheetId ? getSheetColumns(cid, sheetId) : { codeColumn: 0, descColumn: -1, extraColumns: [] }
    const extra = cols.extraColumns?.length ? cols.extraColumns : (cols.descColumn >= 0 ? [cols.descColumn] : [])
    return { ...cols, extra }
  }, [])
  // Columnas de la DATA memorizadas: se recalculaban en CADA render (y el
  // wizard re-renderiza cada 5 s por el polling). Pasarlas sin memorizar a
  // DbProductSearch relanzaba su búsqueda una y otra vez, congelando la app con
  // una DATA grande. `getDbCols` es estable (useCallback), así que basta con
  // fijar aquí los valores primitivos.
  const dbCodeCol = useMemo(() => getDbCols().codeColumn, [getDbCols])
  const dbPrimaryDescCol = useMemo(() => { const c = getDbCols(); return c.extra[0] ?? c.descColumn }, [getDbCols])

  // Carga la lista de tablas de la empresa al abrir los ajustes del registro.
  useEffect(() => {
    if (!showRecordSettings) return
    const cid = getCompanyId()
    if (!cid) return
    void apiRequest<{ sheets: CompanySheet[] }>(`/sheets?companyId=${encodeURIComponent(cid)}`)
      .then((r) => setDbSheets(r.sheets ?? []))
      .catch(() => { /* sin tablas */ })
  }, [showRecordSettings])

  // Descarga y guarda una copia local de la tabla DATA fijada en el registro
  // mientras haya internet. Así, al tomar fotos o escanear productos en campo
  // (sin señal o con conexión inestable), los datos se resuelven desde la copia
  // local en lugar de fallar. Se reintenta al recuperar la conexión.
  useEffect(() => {
    const cid = operation?.companyId || getCompanyId()
    if (!cid) return
    // Misma tabla que usa la búsqueda real (getDbCols): la fijada o la principal.
    const sheetId = recordSettings.dbSheetId || getPrimarySheetId(cid)
    if (!sheetId) return
    void warmSheetCache(sheetId, cid)
    const onOnline = () => { void warmSheetCache(sheetId, cid) }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [recordSettings.dbSheetId, operation?.companyId])

  // Edición de una foto general existente desde la bandeja de revisión.
  // Si está definido, al enviar la bandeja se ACTUALIZA esa foto (comentario +
  // imagen) en vez de crear fotos nuevas.
  const [trayEditingPhotoIdx, setTrayEditingPhotoIdx] = useState<number | null>(null)
  /** fileId de la foto que se edita (para no reemplazar otra si la lista cambió). */
  const [trayEditingFileId, setTrayEditingFileId] = useState<string | null>(null)

  // ── Comentarios de las fotos de un producto (modal estilo IG/Facebook) ──
  // Guarda el productCode cuyo feed de comentarios se está mostrando.
  const [commentsProduct, setCommentsProduct] = useState<string | null>(null)
  // Índice de la foto (dentro del producto) cuyo comentario se está editando.
  const [prodCommentEditIdx, setProdCommentEditIdx] = useState<number | null>(null)
  const [prodCommentDraft, setProdCommentDraft] = useState('')
  const [prodCommentSaving, setProdCommentSaving] = useState(false)

  // Plate editing removed — handled in header
  const [chatMessage, setChatMessage] = useState('')
  const [showTemplates, setShowTemplates] = useState(false)
  const [templates, setTemplates] = useState<TextTemplate[]>(() => getFrequentTemplates())
  const [showPlusMenu, setShowPlusMenu] = useState(false)
  const [showAddProductModal, setShowAddProductModal] = useState(false)
  // Modal para traer productos de la base de datos a ESTE registro.
  const [showDbModal, setShowDbModal] = useState(false)

  // Modal para sincronizar/conectar el WhatsApp de la empresa desde el registro.
  const [showWaSync, setShowWaSync] = useState(false)
  // Producto de catálogo asociado a la bandeja de fotos (para vincular grupo al producto).
  const [trayProductCode, setTrayProductCode] = useState<string | null>(null)
  // true cuando el producto activo viene PRECARGADO del último registro (Opción
  // 4), para avisar al usuario que las fotos se vincularán a él salvo que lo
  // cambie. Se limpia en cuanto el usuario lo confirma, cambia o quita.
  const [trayProductPrefilled, setTrayProductPrefilled] = useState(false)
  const [showTrayCatalog, setShowTrayCatalog] = useState(false)
  // Escáner de código de barras en la bandeja de fotos.
  const [showTrayScanner, setShowTrayScanner] = useState(false)
  // Buscador en la base de datos (DATA) desde la bandeja de fotos.
  const [showTrayDbSearch, setShowTrayDbSearch] = useState(false)
  const [trayDbSearchInitial, setTrayDbSearchInitial] = useState('')
  // Siempre usamos la cámara NATIVA del dispositivo (app de cámara del SO) en
  // lugar del capturador embebido (getUserMedia + <video> en vivo): este último
  // mantiene un stream de video que ralentiza el dispositivo y demora el
  // registro. La app de cámara nativa es más rápida y trae su propio
  // enfoque/flash. Antes se detectaba por User-Agent, pero esa detección fallaba
  // en algunos navegadores/webviews y caía al capturador lento.
  const preferNativeMobileCamera = true

  // ── Adjuntos: audio, catálogo, documento (estilo WhatsApp) ──
  const [showAudioRecorder, setShowAudioRecorder] = useState(false)
  const [showCatalogPicker, setShowCatalogPicker] = useState(false)
  const [sendingAttachment, setSendingAttachment] = useState(false)

  // Modal para seleccionar qué elementos (productos/fotos) enviar a WhatsApp
  // después de guardar un registro que ya estaba completado.
  const [showSendSelector, setShowSendSelector] = useState(false)
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set())

  // Editor de imagen (marcador): intercepta una foto general antes de guardarla.
  const [imgEditor, setImgEditor] = useState<{ src: string; comment: string } | null>(null)

  // Selección de destino(s) de WhatsApp (varios chats/grupos configurados).
  type WaDest = { id: string; label: string; to: string }
  const [destModal, setDestModal] = useState<{ open: boolean; options: WaDest[]; resolve: ((tos: string[] | null) => void) | null }>(
    { open: false, options: [], resolve: null },
  )
  const [destSelected, setDestSelected] = useState<Set<string>>(new Set())
  // Número escrito a mano para enviar a un chat distinto SIN guardarlo como destino.
  const [destManual, setDestManual] = useState<PendingContact>(EMPTY_PENDING)
  const destGroupNames = useGroupNames(getCompanyId() ?? '', destModal.open)

  /**
   * Resuelve a qué destino(s) enviar. Carga los destinos configurados:
   *  - 0 → [] (el backend usará el legacy o avisará).
   *  - 1 → ese destino directo.
   *  - >1 → abre un modal de selección múltiple (null si cancela).
   */
  const pickDestinations = async (): Promise<string[] | null | undefined> => {
    const companyId = getCompanyId()
    if (!companyId) return undefined
    try {
      const r = await apiRequest<{ destinations?: WaDest[]; whatsappTo?: string }>(
        `/settings/whatsapp?companyId=${encodeURIComponent(companyId)}`,
      )
      const opts = (r.destinations ?? []).filter((d) => d?.to)
      // Fallback legacy: un único destino guardado en whatsappTo.
      if (opts.length === 0 && r.whatsappTo) opts.push({ id: 'legacy', label: 'Chat configurado', to: r.whatsappTo })
      // Siempre abrimos el modal: así se puede elegir el/los chats guardados
      // y/o escribir un número distinto para enviar SIN guardarlo.
      // Nada preseleccionado: el usuario marca los chats a los que quiere enviar.
      setDestSelected(new Set())
      setDestManual(EMPTY_PENDING)
      return await new Promise<string[] | null>((resolve) => setDestModal({ open: true, options: opts, resolve }))
    } catch {
      return undefined
    }
  }

  // Campos de cabecera que se incluirán en el mensaje de WhatsApp al compartir
  // el registro completo. Por defecto, todos.
  const ALL_HEADER_FIELDS = ['tipo', 'placa', 'operador', 'ruta', 'fecha', 'totales'] as const
  const [headerFields, setHeaderFields] = useState<Set<string>>(new Set(ALL_HEADER_FIELDS))
  const toggleHeaderField = (f: string) => {
    setHeaderFields((prev) => {
      const n = new Set(prev)
      if (n.has(f)) {
        // No permitir quedarse sin ningún campo (encabezado vacío).
        if (n.size <= 1) return prev
        n.delete(f)
      } else {
        n.add(f)
      }
      return n
    })
  }

  // ── Matriz mensaje × chat ────────────────────────────────────────────────
  // Permite elegir qué PARTE del registro (encabezado, fotos generales, cada
  // producto) se envía a CADA chat. Clave de selección: `${partId}|${to}`.
  const [matrixModal, setMatrixModal] = useState<{ open: boolean; dests: WaDest[] }>({ open: false, dests: [] })
  const [matrixSel, setMatrixSel] = useState<Set<string>>(new Set())

  type SharePart = { id: string; label: string; kind: 'header' | 'generalPhotos' | 'product'; productCode?: string }
  const shareParts = useMemo<SharePart[]>(() => {
    const parts: SharePart[] = [{ id: 'header', label: '📋 Encabezado del registro', kind: 'header' }]
    const generalImgs = (operation?.photos ?? []).filter((p) => {
      const u = p.driveUrl
      return Boolean(u && u !== 'pending-verification' && /^https?:\/\//.test(u)) && (!p.mediaType || p.mediaType === 'image')
    })
    if (generalImgs.length) parts.push({ id: 'generalPhotos', label: `🖼️ Fotos generales (${generalImgs.length})`, kind: 'generalPhotos' })
    for (const p of operation?.lineaBlanca ?? []) {
      // Cuenta igual que el backend (isSendable): cualquier adjunto con URL válida.
      const n = (p.photos ?? []).filter((ph) => ph.driveUrl && ph.driveUrl !== 'pending-verification' && /^https?:\/\//.test(ph.driveUrl)).length
      parts.push({ id: `prod:${p.productCode}`, label: `📦 ${p.productCode}${n ? ` (${n})` : ''}`, kind: 'product', productCode: p.productCode })
    }
    return parts
  }, [operation])

  const mkey = (partId: string, to: string) => `${partId}|${to}`
  const toggleMatrix = (partId: string, to: string) => {
    setMatrixSel((prev) => { const n = new Set(prev); const k = mkey(partId, to); n.has(k) ? n.delete(k) : n.add(k); return n })
  }

  const openShareMatrix = async () => {
    if (!features.sendWhatsapp) return
    const companyId = getCompanyId()
    if (!companyId) { setFeedback('No se pudo identificar la empresa.'); return }
    try {
      const r = await apiRequest<{ destinations?: WaDest[]; whatsappTo?: string }>(`/settings/whatsapp?companyId=${encodeURIComponent(companyId)}`)
      let dests = (r.destinations ?? []).filter((d) => d?.to)
      if (!dests.length && r.whatsappTo) dests = [{ id: r.whatsappTo, label: r.whatsappTo, to: r.whatsappTo }]
      if (!dests.length) { setFeedback('No hay chats de WhatsApp configurados. Ve a Configuración para agregarlos.'); return }
      // Nada preseleccionado: el usuario marca qué parte va a cada chat.
      setMatrixSel(new Set())
      setMatrixModal({ open: true, dests })
    } catch {
      setFeedback('No se pudieron cargar los chats de WhatsApp.')
    }
  }

  // Envía, por cada chat, solo las partes marcadas para ese chat.
  // Corre en segundo plano: se cierra el modal al instante y una notificación
  // flotante avisa el resultado (se puede seguir usando la app).
  const sendShareMatrix = () => {
    if (!trackingCode || matrixSel.size === 0) return
    const tc = trackingCode
    const generalIdx = (operation?.photos ?? []).map((p, i) => ({ p, i }))
      .filter(({ p }) => p.driveUrl && p.driveUrl !== 'pending-verification' && /^https?:\/\//.test(p.driveUrl) && (!p.mediaType || p.mediaType === 'image'))
      .map(({ i }) => i)
    const fields = [...headerFields]
    // Se fija la lista de envíos AHORA (no depende de la pantalla después).
    const jobs: Array<{ to: string; part: SharePart }> = []
    for (const dest of matrixModal.dests) {
      for (const part of shareParts) {
        if (matrixSel.has(mkey(part.id, dest.to))) jobs.push({ to: dest.to, part })
      }
    }
    setMatrixModal({ open: false, dests: [] })
    runSendInBackground({
      channel: 'whatsapp',
      label: `Registro ${tc}`,
      key: `wa:matrix:${tc}:${[...matrixSel].sort().join(',')}`,
      chats: jobs.map((j) => j.to),
      run: async () => {
        const sink: MissingSink = []
        const out = await sendMany(jobs, async ({ to, part }) => {
          if (part.kind === 'header') {
            await waSend('/whatsapp-web/send-operation', { trackingCode: tc, to, headerFields: fields, headerOnly: true })
          } else if (part.kind === 'generalPhotos') {
            if (generalIdx.length) return waSendTracked<{ partial?: boolean }>('/whatsapp-web/send-photo-group', { trackingCode: tc, photoIndices: generalIdx, to }, to, sink)
          } else if (part.kind === 'product' && part.productCode) {
            return waSendTracked<{ partial?: boolean }>('/whatsapp-web/send-product', { trackingCode: tc, productCode: part.productCode, to }, to, sink)
          }
        }, (ok) => `${ok} envío(s)`)
        return { ...out, action: missingAction(tc, sink) }
      },
    })
  }

  const confirmDestinations = () => {
    const tos = new Set(destSelected)
    // Añade el contacto escrito sin pulsar "Agregar" (queda recordado en este equipo).
    const manual = commitPending(getCompanyId() ?? '', destManual)
    if (manual) tos.add(manual)
    destModal.resolve?.([...tos])
    setDestManual(EMPTY_PENDING)
    setDestModal({ open: false, options: [], resolve: null })
  }
  const cancelDestinations = () => {
    destModal.resolve?.(null)
    setDestManual(EMPTY_PENDING)
    setDestModal({ open: false, options: [], resolve: null })
  }
  const toggleDest = (to: string) => {
    setDestSelected((prev) => { const n = new Set(prev); n.has(to) ? n.delete(to) : n.add(to); return n })
  }

  // Registro manual de actividad
  const [showActivityModal, setShowActivityModal] = useState(false)
  const [activityText, setActivityText] = useState('')
  const [activitySaving, setActivitySaving] = useState(false)

  // Búsqueda de productos existentes (para saber si ya existe)
  interface ProductMatch { productCode: string; descripcion?: string; photosCount: number; trackingCode: string; operationType: string }
  const [productMatches, setProductMatches] = useState<ProductMatch[]>([])
  const [productSearching, setProductSearching] = useState(false)
  // Lista completa de productos de la empresa (para autocompletado)
  const [allProducts, setAllProducts] = useState<ProductMatch[]>([])

  // Link product to another operation
  const [linkProductCode, setLinkProductCode] = useState<string | null>(null)
  const [linkSearch, setLinkSearch] = useState('')
  const [linkResults, setLinkResults] = useState<Operation[]>([])
  const [linkLoading, setLinkLoading] = useState(false)
  const [linkSearching, setLinkSearching] = useState(false)

  const searchForLink = async (query: string) => {
    setLinkSearch(query)
    if (!query.trim() && !trackingCode) return
    setLinkSearching(true)
    try {
      const params = new URLSearchParams()
      if (trackingCode) params.set('exclude', trackingCode)
      if (operation?.companyId) params.set('companyId', operation.companyId)
      if (query.trim()) params.set('q', query.trim())
      const res = await apiRequest<{ operations: Operation[] }>(`/operations/search-for-link?${params.toString()}`)
      setLinkResults(res.operations)
    } catch { setLinkResults([]) }
    finally { setLinkSearching(false) }
  }

  const handleLinkProduct = async (targetTrackingCode: string) => {
    if (!trackingCode || !linkProductCode) return
    setLinkLoading(true)
    try {
      await apiRequest(`/operations/${trackingCode}/linea-blanca/${encodeURIComponent(linkProductCode)}/link`, {
        method: 'POST',
        body: { targetTrackingCode },
      })
      setFeedback(`✓ Producto vinculado a ${targetTrackingCode}`)
      setLinkProductCode(null)
      setLinkSearch('')
      setLinkResults([])
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al vincular')
    } finally {
      setLinkLoading(false)
    }
  }

  // Unlink product from another operation
  const handleUnlinkProduct = async (productCode: string, linkedTrackingCode: string) => {
    if (!trackingCode) return
    try {
      await apiRequest(`/operations/${trackingCode}/linea-blanca/${encodeURIComponent(productCode)}/unlink`, {
        method: 'POST',
        body: { targetTrackingCode: linkedTrackingCode },
      })
      setFeedback(`✓ Producto desvinculado y eliminado de este registro`)
      if (activeLbProduct === productCode) setActiveLbProduct(null)
      await loadOperation()
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al desvincular')
    }
  }

  // Rename product
  const [renamingProduct, setRenamingProduct] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')

  // Edit product description (labelData.descripcion)
  const [editingProductDesc, setEditingProductDesc] = useState<string | null>(null) // productCode
  const [productDescValue, setProductDescValue] = useState('')

  const handleSaveProductDesc = async (productCode: string) => {
    if (!trackingCode) return
    try {
      await apiRequest(`/operations/${trackingCode}/linea-blanca/${encodeURIComponent(productCode)}/label`, {
        method: 'PATCH',
        body: { labelData: { descripcion: productDescValue.trim() } },
      })
      setFeedback('✓ Descripción actualizada')
      setEditingProductDesc(null)
      setProductDescValue('')
      await loadOperation()
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al guardar la descripción.')
    }
  }

  const handleRenameProduct = async (oldCode: string) => {
    if (!trackingCode || !renameValue.trim() || renameValue.trim() === oldCode) {
      setRenamingProduct(null)
      return
    }
    try {
      await apiRequest(`/operations/${trackingCode}/linea-blanca/${encodeURIComponent(oldCode)}/rename`, {
        method: 'PATCH',
        body: { newProductCode: renameValue.trim() },
      })
      setFeedback(`✓ Producto renombrado a ${renameValue.trim()}`)
      setRenamingProduct(null)
      setRenameValue('')
      if (activeLbProduct === oldCode) setActiveLbProduct(renameValue.trim())
      await loadOperation()
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al renombrar')
    }
  }

  // File picker refs
  const lbFileInputRef = useRef<HTMLInputElement>(null)

  /**
   * Sube una sola foto: cachea local y sube a Drive en background.
   *
   * `preCached`/`preClientKey` permiten reutilizar una foto YA persistida en
   * IndexedDB (por ejemplo, la que se guardó antes de limpiar la bandeja), de
   * modo que no se duplique el registro ni se cambie su clave de idempotencia.
   */
  const uploadSinglePhoto = async (
    base64: string,
    comment: string,
    isProduct: boolean,
    productCodeArg?: string,
    groupId?: string,
    preCached?: CachedPhoto,
    preClientKey?: string,
  ) => {
    if (!base64 || !trackingCode) return
    const productCode = isProduct ? productCodeArg ?? activeLbProduct ?? undefined : undefined

    // Clave de idempotencia (dedupe en el servidor + reconciliación local).
    const clientTimestamp = new Date(preCached?.timestamp ?? Date.now()).toISOString()
    const clientKey = preClientKey ?? preCached?.clientKey
      ?? makeClientKey(trackingCode, `${clientTimestamp}:${Math.random().toString(36).slice(2, 8)}`)

    // 1. Cache local (instantáneo), con el clientKey para reconciliar.
    const cached = preCached ?? await cachePhoto({ trackingCode, base64, comment, productCode, clientKey })
    if (!preCached) setLocalPhotos((prev) => [...prev, cached])
    // Hora real de captura en el dispositivo (para que el registro muestre la
    // hora correcta y no la del servidor al subir en segundo plano).
    const ts = new Date(cached.timestamp).toISOString()

    // 2. Upload en background
    void (async () => {
      try {
        if (productCode) {
          await apiRequest<UploadPhotoResponse>(
            `/operations/${trackingCode}/linea-blanca/${encodeURIComponent(productCode)}/photo`,
            { method: 'POST', body: { stepIndex: 0, base64Image: base64, mimeType: 'image/jpeg', comment, clientTimestamp: ts, groupId, clientKey } },
          )
        } else {
          await apiRequest<UploadPhotoResponse>('/photos/upload', {
            method: 'POST',
            body: { trackingCode, stepIndex: 0, base64Image: base64, mimeType: 'image/jpeg', comment, clientTimestamp: ts, groupId, clientKey },
          })
        }
        await markAsUploaded(cached.id)
        await loadOperation()
      } catch { /* will show as pending with 🕐 */ }
    })()
  }

  /**
   * Captura nativa: toma/selecciona una o varias fotos y las sube automáticamente
   * sin modal de confirmación. El comentario del input se aplica a la primera foto.
   */
  const handleNativeCapture = async (e: React.ChangeEvent<HTMLInputElement>, isProduct: boolean, productCodeArg?: string) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = '' // reset para permitir volver a elegir la misma imagen
    if (files.length === 0) return
    if (!trackingCode) return

    // Producto destino: el pasado explícitamente o el activo (evita condiciones de carrera)
    const targetProduct = isProduct ? productCodeArg ?? activeLbProduct ?? undefined : undefined
    const comment = chatMessage.trim()

    // Fotos GENERALES desde galería → van a la bandeja de revisión (estilo
    // WhatsApp) a través de la ruta unificada, que aplica compresión + marca de
    // agua y resuelve el destino (producto activo o generales, Req 4.4/4.8).
    if (!isProduct) {
      await addImageFilesToTray(files)
      return
    }

    // Fotos de PRODUCTO (Línea Blanca): subida directa.
    setChatMessage('')

    // Comprime las imágenes de UNA EN UNA (concurrencia 1) para no acumular dos
    // bitmaps full-res en memoria a la vez (pico que cerraba la app en móvil).
    const comp = await mapWithConcurrency(files, 1, (f) => compressImageToBase64(f, stampOpts))
    const base64s = comp.filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled').map((r) => r.value)
    if (comp.some((r) => r.status === 'rejected')) setFeedback('No se pudieron leer algunas imágenes')
    if (base64s.length === 0) return

    // Una sola foto → flujo simple; varias → batch de producto (sin carrera).
    if (base64s.length === 1) {
      setFeedback('✓ Foto guardada')
      await uploadSinglePhoto(base64s[0], comment, true, targetProduct)
      return
    }

    setFeedback(`⏳ Subiendo ${base64s.length} fotos a ${targetProduct ?? 'el producto'}…`)
    const groupId = `g-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const clientTimestamp = new Date().toISOString()
    const items = base64s.map((base64, i) => ({
      base64Image: base64,
      comment: i === 0 ? comment : '',
      clientTimestamp,
      clientKey: makeClientKey(trackingCode, `${clientTimestamp}:${i}:${Math.random().toString(36).slice(2, 8)}`),
    }))
    // Cache local INMEDIATO de cada foto (con su producto) ANTES de subir: si no
    // hay conexión, quedan visibles y se reintentan en vez de perderse. Si el
    // guardado local falla, se aborta SIN subir para no dejar fotos a medias.
    const cachedIds: string[] = []
    try {
      for (let i = 0; i < items.length; i++) {
        const cached = await cachePhoto({
          trackingCode,
          base64: items[i].base64Image,
          comment: items[i].comment,
          clientKey: items[i].clientKey,
          productCode: targetProduct,
        })
        setLocalPhotos((prev) => [...prev, cached])
        cachedIds.push(cached.id)
      }
    } catch {
      setFeedback('No se pudieron guardar las fotos en este dispositivo. Revisa el espacio e inténtalo de nuevo.')
      return
    }
    // Subida en tandas pequeñas: cada petición termina rápido y, si una falla,
    // las demás ya quedaron en el servidor. Las fallidas se reintentan solas.
    claimForegroundUpload(cachedIds)
    // Señal débil (o un fallo reciente): de 1 en 1, cada petición es pequeña.
    const r = await uploadInChunks(items, photosPerRequest(PHOTOS_PER_REQUEST), async (part, start) => {
        if (targetProduct) {
          await uploadProductPhotosBatch({ trackingCode, productCode: targetProduct, groupId, comment, clientTimestamp, mimeType: 'image/jpeg', photos: part })
        } else {
          await uploadPhotosBatch({ trackingCode, groupId, comment, clientTimestamp, mimeType: 'image/jpeg', photos: part })
        }
        for (const id of cachedIds.slice(start, start + part.length)) {
          try { await markAsUploaded(id) } catch { /* se reconcilia por clientKey */ }
        }
        setFeedback(`⏳ Subiendo fotos… ${Math.min(start + part.length, items.length)} de ${items.length}`)
      }, { isFatal: stopOnWeakSignal })
      .finally(() => releaseForegroundUpload(cachedIds))
    void loadOperation()
    if (r.failed.length === 0) {
      setFeedback(`✓ ${base64s.length} foto(s) enviada(s)`)
    } else {
      // Sin conexión o error: las fotos quedan en cache local (visibles) y el
      // segundo plano las reintenta sin recargar la página.
      const err = r.error
      setFeedback(`${r.sent.length > 0 ? `✓ ${r.sent.length} enviada(s). ` : ''}${r.failed.length} quedaron guardadas y se reintentan solas.${err instanceof Error && !(err instanceof NetworkError) && err.message ? ` (${err.message})` : ''}`)
      try { window.dispatchEvent(new CustomEvent('photo-cache:retry-soon')) } catch { /* noop */ }
    }
  }

  /**
   * Flujo estilo WhatsApp con la app de cámara del dispositivo:
   *  1. Abre la cámara nativa (input capture).
   *  2. La foto tomada se agrega a una bandeja y se abre la revisión.
   *  3. En la revisión puedes "Tomar otra foto", escribir un mensaje y enviar.
   */
  const openNativeCamera = (productCode?: string | null) => {
    if (typeof productCode === 'string') {
      const normalized = productCode.trim().toUpperCase()
      setActiveLbProduct(normalized)
      setTrayProductCode(normalized)
      setTrayProductPrefilled(false)
      // Opción 4: recuerda este producto para el siguiente registro.
      rememberLastProduct(operation?.companyId || getCompanyId(), normalized)
    } else if (productCode === null) {
      setTrayProductCode(null)
      setTrayProductPrefilled(false)
    }
    nativeCameraRef.current?.click()
  }

  const handleNativeCameraShot = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = '' // permite volver a tomar
    if (!file) return
    // Tope de fotos en la bandeja: mantener muchas dataURLs base64 en memoria
    // puede agotar la RAM en móviles de gama baja y cerrar la app. Al llegar al
    // límite se pide enviar/guardar la tanda actual antes de seguir tomando.
    if (captureTray.length >= MAX_TRAY_PHOTOS) {
      setFeedback(`Máximo ${MAX_TRAY_PHOTOS} fotos por envío. Envía estas y continúa con otra tanda.`)
      return
    }
    try {
      // Comprime/redimensiona para subida rápida y para mostrar la miniatura.
      const base64 = await compressImageToBase64(file, stampOpts)
      const dataUrl = `data:image/jpeg;base64,${base64}`
      // Producto activo AL MOMENTO de tomar la foto (ref para leer el valor
      // actual sin depender del render). Así cada foto recuerda su producto.
      const photoProduct = trayProductRef.current
      const nextTray = [...captureTray, dataUrl]
      const nextComments = [...trayComments, '']
      const nextProducts = [...trayPhotoProducts, photoProduct]
      // Confirma IndexedDB ANTES de mostrar la nueva captura como segura. La
      // escritura no depende de la conexión ni del debounce de la bandeja.
      try {
        await saveTrayDraft(trackingCode ?? '', {
          photos: nextTray,
          comments: nextComments,
          photoProducts: nextProducts,
          productCode: trayProductCode,
          message: trayMessage,
        }, true)
      } catch {
        setFeedback('No se pudo guardar la foto localmente. Revisa el espacio disponible e inténtalo de nuevo.')
        setCaptureTray(nextTray)
        setTrayComments(nextComments)
        setTrayPhotoProducts(nextProducts)
        setShowCaptureTray(true)
        setTrayFullIdx(nextTray.length - 1)
        return
      }
      const nextIdx = nextTray.length - 1
      setCaptureTray(nextTray)
      setTrayComments(nextComments)
      setTrayPhotoProducts(nextProducts)
      setShowCaptureTray(true)
      setTrayFullIdx(nextIdx)
    } catch {
      setFeedback('No se pudo leer la foto')
    }
  }

  const removeTrayPhoto = (idx: number) => {
    setCaptureTray((prev) => prev.filter((_, i) => i !== idx))
    setTrayComments((prev) => prev.filter((_, i) => i !== idx))
    setTrayPhotoProducts((prev) => prev.filter((_, i) => i !== idx))
  }

  /** Quita la foto visible del visor y muestra la siguiente (o cierra si era la única). */
  const deleteTrayPhoto = (idx: number) => {
    const next = indexAfterRemove(idx, idx, captureTray.length)
    if (next === null) { cancelCaptureTray(); return }
    removeTrayPhoto(idx)
    setTrayFullIdx(next)
  }

  /** Gira 90° la foto de la bandeja (sin abrir el editor). */
  const [trayRotating, setTrayRotating] = useState(false)
  const rotateTrayPhoto = async (idx: number) => {
    const src = captureTray[idx]
    if (!src || !/^(data|blob):/.test(src) || trayRotating) return
    setTrayRotating(true)
    try {
      const out = await rotateDataUrl(src, 1)
      setCaptureTray((prev) => prev.map((x, i) => (i === idx ? out : x)))
    } catch {
      setFeedback('No se pudo girar la foto')
    } finally {
      setTrayRotating(false)
    }
  }

  /** Actualiza el comentario opcional de la foto `idx` de la bandeja. */
  const setTrayCommentAt = (idx: number, text: string) => {
    setTrayComments((prev) => {
      const next = [...prev]
      while (next.length < idx + 1) next.push('')
      next[idx] = text
      return next
    })
  }

  // Agrega uno o varios File de imagen a la bandeja (reutilizable: drop, galería, pegar).
  // Refs al producto vinculado/activo para resolver el destino de las imágenes
  // dentro de callbacks estables (sin recrearlos en cada render).
  const trayProductRef = useRef<string | null>(null)
  const activeProductRef = useRef<string | null>(null)
  // Longitud actual de la bandeja, leída dentro de callbacks estables (deps []).
  const captureTrayLenRef = useRef(0)
  // Fotos actuales de la bandeja (dataURLs), leídas dentro de callbacks
  // estables (p. ej. el OCR de la foto visible) sin recrearlos en cada render.
  const captureTrayRef = useRef<string[]>([])
  // Índice de la foto visible en el visor (para aplicarle el producto elegido).
  const trayFullIdxRef = useRef<number | null>(null)
  useEffect(() => { trayProductRef.current = trayProductCode }, [trayProductCode])
  useEffect(() => { activeProductRef.current = activeLbProduct }, [activeLbProduct])
  useEffect(() => { captureTrayLenRef.current = captureTray.length }, [captureTray.length])
  useEffect(() => { captureTrayRef.current = captureTray }, [captureTray])
  useEffect(() => { trayFullIdxRef.current = trayFullIdx }, [trayFullIdx])

  // ── Opción 11: objectURLs para RENDER (no para datos) ──────────────────────
  // Mapa dataURL(base64) → objectURL(blob:) usado SOLO en los <img> de la
  // bandeja. captureTray sigue siendo la fuente de verdad en base64; esto solo
  // aligera el pintado. Un ref guarda las URLs creadas para revocarlas (evita
  // fugas de memoria) cuando una foto sale de la bandeja o al desmontar.
  const [trayObjectUrls, setTrayObjectUrls] = useState<Record<string, string>>({})
  const trayObjectUrlsRef = useRef<Record<string, string>>({})
  useEffect(() => { trayObjectUrlsRef.current = trayObjectUrls }, [trayObjectUrls])
  useEffect(() => {
    const prev = trayObjectUrlsRef.current
    const next: Record<string, string> = {}
    // Reusa el objectURL existente de cada dataURL presente; crea los que falten.
    for (const src of captureTray) {
      if (!src.startsWith('data:')) continue // URL de servidor: se usa directa
      if (next[src]) continue // dataURL duplicado en la tanda: un solo blob
      const existing = prev[src]
      if (existing) { next[src] = existing; continue }
      const obj = dataUrlToObjectUrl(src)
      if (obj) next[src] = obj
    }
    // Revoca los objectURLs de dataURLs que ya no están en la bandeja.
    for (const [src, url] of Object.entries(prev)) {
      if (!next[src]) URL.revokeObjectURL(url)
    }
    setTrayObjectUrls(next)
    // Nota: no incluimos `trayObjectUrls` en deps (se lee por ref) para no
    // entrar en bucle; el efecto corre cuando cambia la bandeja.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureTray])
  // Al desmontar el componente, revoca TODOS los objectURLs pendientes.
  useEffect(() => () => {
    for (const url of Object.values(trayObjectUrlsRef.current)) URL.revokeObjectURL(url)
  }, [])
  // Devuelve el objectURL de render para un src de la bandeja (o el propio src
  // si es una URL de servidor o aún no se generó el blob).
  const traySrc = (src: string): string => (src.startsWith('data:') ? (trayObjectUrls[src] ?? src) : src)

  // Cada imagen se comprime y se le graba la marca de agua (fecha/hora/ubicación),
  // igual que las fotos tomadas con la cámara. Si hay un producto activo o la
  // bandeja ya está vinculada, las imágenes se asocian a ese producto (Req 4.4);
  // si no, van solo a fotos generales (Req 4.8).
  const addImageFilesToTray = useCallback(async (files: File[]) => {
    let images = onlyImageFiles(files)
    if (images.length === 0) return
    // Respeta el tope de la bandeja (memoria): recorta el exceso y avisa.
    const room = MAX_TRAY_PHOTOS - captureTrayLenRef.current
    if (room <= 0) {
      setFeedback(`Máximo ${MAX_TRAY_PHOTOS} fotos por envío. Envía estas y continúa con otra tanda.`)
      return
    }
    if (images.length > room) {
      images = images.slice(0, room)
      setFeedback(`Se agregaron ${room} imagen(es); el resto supera el máximo de ${MAX_TRAY_PHOTOS} por envío.`)
    }
    // Resuelve el destino (producto vinculado > producto activo > generales).
    const dest = resolveTrayDestination(trayProductRef.current, activeProductRef.current)
    if (dest) setTrayProductCode(dest)
    const photoProduct = dest ?? trayProductRef.current
    setShowCaptureTray(true)
    // Comprime las imágenes de UNA EN UNA (concurrencia 1): decodificar 2
    // bitmaps full-res a la vez es un pico de RAM grande que, con varias fotos,
    // cerraba la app en móviles de gama baja. Secuencial es apenas más lento
    // pero estable.
    const results = await mapWithConcurrency(images, 1, (file) => compressImageToBase64(file, stampOptsRef.current))
    const dataUrls: string[] = []
    let failed = 0
    for (const r of results) {
      if (r.status === 'fulfilled') dataUrls.push(`data:image/jpeg;base64,${r.value}`)
      else failed++
    }
    if (dataUrls.length) {
      let nextIdx = 0
      setCaptureTray((prev) => {
        nextIdx = prev.length
        return [...prev, ...dataUrls]
      })
      setTrayComments((prev) => [...prev, ...dataUrls.map(() => '')])
      setTrayPhotoProducts((prev) => [...prev, ...dataUrls.map(() => photoProduct)])
      setTrayFullIdx(nextIdx)
    }
    if (failed) setFeedback(`No se pudieron procesar ${failed} imagen(es)`)
  }, [])

  const cancelCaptureTray = () => {
    // Libera las fotos abiertas para editar (blob: locales).
    for (const src of captureTray) if (src.startsWith('blob:')) URL.revokeObjectURL(src)
    setShowCaptureTray(false)
    setCaptureTray([])
    setTrayComments([])
    setTrayPhotoProducts([])
    setTrayFullIdx(null)
    setTrayMessage('')
    setTrayEditingPhotoIdx(null)
    setTrayEditingFileId(null)
    setTrayProductCode(null)
    setTrayProductPrefilled(false)
    if (trackingCode) void clearTrayDraft(trackingCode)
  }

  // Callback ESTABLE para el buscador de la DATA en la bandeja: al elegir un
  // producto, cierra el modal y vincula el grupo de fotos. Se memoriza para que
  // DbProductSearch no recree su búsqueda en cada render del wizard (polling).
  const handleTrayDbSelect = useCallback((item: SheetSearchItem) => {
    setShowTrayDbSearch(false)
    const code = item.code.trim()
    setTrayProductCode(code)
    setTrayProductPrefilled(false)
    // Opción 4: recuerda este producto para precargarlo en el siguiente registro.
    rememberLastProduct(operation?.companyId || getCompanyId(), code)
    // Opción A: aplica el producto a la foto que se está viendo en el visor
    // (si hay una abierta); las siguientes que tomes heredarán este producto.
    setTrayPhotoProducts((prev) => {
      if (trayFullIdxRef.current === null) return prev
      const next = [...prev]
      while (next.length <= trayFullIdxRef.current) next.push(null)
      next[trayFullIdxRef.current] = code
      return next
    })
  }, [operation?.companyId])

  /**
   * Opción 5: aplica un código ESCANEADO al producto de la bandeja SIN pasar por
   * el modal. Primero lo asigna de inmediato (respuesta instantánea) y, si hay
   * una tabla DATA fijada, lo resuelve en segundo plano para usar el código
   * canónico de la tabla (por si el código de barras trae ceros/guiones de más).
   * No bloquea: si la DATA no responde, se queda el código tal cual se escaneó.
   */
  const applyScannedProductToTray = useCallback((rawCode: string) => {
    const code = rawCode.trim().toUpperCase()
    if (!code) return
    const assign = (value: string) => {
      setTrayProductCode(value)
      setTrayProductPrefilled(false)
      setTrayPhotoProducts((prev) => {
        if (trayFullIdxRef.current === null) return prev
        const next = [...prev]
        while (next.length <= trayFullIdxRef.current) next.push(null)
        next[trayFullIdxRef.current] = value
        return next
      })
    }
    // 1) Asignación inmediata con lo escaneado (no se espera a la DATA).
    assign(code)
    const cid = operation?.companyId || getCompanyId()
    rememberLastProduct(cid, code)
    // 2) Enriquecimiento opcional contra la DATA fijada (best-effort).
    const sheetId = recordSettingsRef.current.dbSheetId
    if (!sheetId || !cid) return
    const cols = getDbCols()
    void searchInSheet({ sheetId, companyId: cid, q: code, codeColumn: cols.codeColumn, descColumn: cols.extra[0] ?? cols.descColumn, limit: 5 })
      .then((r) => {
        const exact = r.results.find((it) => it.code.trim().toUpperCase() === code)
        const match = exact ?? (r.results.length === 1 ? r.results[0] : undefined)
        if (!match) return
        const canonical = match.code.trim()
        if (canonical && canonical.toUpperCase() !== code) {
          assign(canonical)
          rememberLastProduct(cid, canonical)
        }
      })
      .catch(() => { /* sin conexión: se mantiene el código escaneado */ })
  }, [operation?.companyId, getDbCols])

  // Flag de OCR en curso sobre la foto de la bandeja (deshabilita el botón).
  const [trayOcrRunning, setTrayOcrRunning] = useState(false)

  /**
   * Opción 6: lee la etiqueta de la FOTO VISIBLE en el visor con OCR y
   * autocompleta campos. Con `parseLabelText` separa PO/SKU/SSCC/DESC y, si
   * encuentra un código de producto (código de etiqueta > SKU > PO), lo vincula
   * a la foto. El resto de campos detectados se vuelca como comentario legible
   * para no perder información. Trabaja sobre la dataURL ya tomada (sin volver a
   * abrir la cámara); la binarización interna del OCR tolera la marca de agua.
   */
  const runTrayLabelOcr = useCallback(async () => {
    const idx = trayFullIdxRef.current
    if (idx === null) return
    const src = captureTrayRef.current[idx]
    if (!src) return
    setTrayOcrRunning(true)
    setFeedback('🔍 Leyendo la etiqueta de la foto…')
    try {
      const { extractTextFromLabel, parseLabelText } = await import('../lib/ocr-scanner')
      const raw = await extractTextFromLabel(src)
      const fields = parseLabelText(raw)
      // Código candidato para vincular: el más específico disponible.
      const candidate = fields.codigoEtiqueta || fields.sku || fields.poNumber || null
      if (candidate) applyScannedProductToTray(candidate)
      // Resumen legible de lo detectado → comentario de la foto (sin pisar lo
      // que el usuario ya hubiera escrito: se concatena).
      const parts: string[] = []
      if (fields.poNumber) parts.push(`PO: ${fields.poNumber}`)
      if (fields.sku) parts.push(`SKU: ${fields.sku}`)
      if (fields.sscc) parts.push(`SSCC: ${fields.sscc}`)
      if (fields.np) parts.push(`NP: ${fields.np}`)
      if (fields.qty) parts.push(`QTY: ${fields.qty}`)
      if (fields.transportadora) parts.push(`Transp: ${fields.transportadora}`)
      if (fields.destinatario) parts.push(`Dest: ${fields.destinatario}`)
      if (fields.descripcion) parts.push(fields.descripcion)
      const summary = parts.join(' · ')
      if (summary) {
        setTrayComments((prev) => {
          const next = [...prev]
          while (next.length <= idx) next.push('')
          const existing = (next[idx] ?? '').trim()
          next[idx] = existing ? `${existing} · ${summary}` : summary
          return next
        })
      }
      if (candidate || summary) {
        setFeedback(candidate ? `✓ Etiqueta leída. Producto: ${candidate}` : '✓ Datos de la etiqueta agregados al comentario')
      } else {
        setFeedback('No se detectaron datos. Prueba con más luz y enfoque en la etiqueta.')
      }
    } catch {
      setFeedback('No se pudo leer la etiqueta.')
    } finally {
      setTrayOcrRunning(false)
    }
  }, [applyScannedProductToTray])

  // Pega imagen(es) desde el portapapeles usando la Clipboard API (funciona en
  // móvil, donde el evento 'paste' no se dispara). Requiere un gesto del usuario
  // (tocar el botón) y permiso del portapapeles.
  const pasteImageFromClipboard = useCallback(async () => {
    // Navegadores sin soporte de lectura del portapapeles (p. ej. Firefox móvil).
    if (!canReadClipboard()) {
      setFeedback('Este navegador no permite pegar desde el portapapeles. Usa Galería.')
      return
    }
    try {
      const items = await navigator.clipboard.read()
      const files: File[] = []
      for (const item of items) {
        const imageType = item.types.find((t) => t.startsWith('image/'))
        if (!imageType) continue
        const blob = await item.getType(imageType)
        const ext = imageType.split('/')[1] || 'png'
        files.push(new File([blob], `pegada-${Date.now()}.${ext}`, { type: imageType }))
      }
      if (files.length === 0) {
        setFeedback('No hay ninguna imagen en el portapapeles. Copia una imagen primero.')
        return
      }
      await addImageFilesToTray(files) // estampa marca de agua + abre la bandeja
    } catch {
      // Permiso denegado o portapapeles vacío/no accesible.
      setFeedback('No se pudo leer el portapapeles. Revisa los permisos o usa Galería.')
    }
  }, [addImageFilesToTray])

  // Pegar (Ctrl+V) una imagen la agrega a la bandeja desde CUALQUIER lugar del
  // registro (no solo con la bandeja abierta). Ignora si el foco está en un
  // campo de texto para no interferir al escribir.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = Array.from(e.clipboardData?.items ?? [])
      const imageItems = items.filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      if (imageItems.length === 0) return
      e.preventDefault()
      const files = imageItems.map((it) => it.getAsFile()).filter((f): f is File => !!f)
      void addImageFilesToTray(files)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [addImageFilesToTray])

  // Arrastrar y soltar imágenes sobre el registro las agrega a la bandeja,
  // igual que pegarlas (Req 4.7). Se escucha a nivel de ventana.
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault()
    }
    const onDrop = (e: DragEvent) => {
      const files = Array.from(e.dataTransfer?.files ?? [])
      const images = onlyImageFiles(files)
      if (images.length === 0) return
      e.preventDefault()
      void addImageFilesToTray(images)
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [addImageFilesToTray])

  // Envía todas las fotos de la bandeja. Una sola foto → flujo normal.
  // Varias → UNA sola petición batch con el mismo groupId, para que se guarden
  // TODAS juntas (sin condición de carrera) y se muestren/envíen como un álbum.
  // Si trayProductCode está definido, sube las fotos al producto del catálogo DATA.
  const sendCaptureTray = async () => {
    if (captureTray.length === 0) { cancelCaptureTray(); return }
    if (!trackingCode) return
    // Guard SÍNCRONO anti doble-envío: `setTraySending(true)` es asíncrono
    // (React agrupa el estado), así que dos toques muy rápidos podían colar dos
    // ejecuciones y duplicar/romper el flujo. El ref corta la segunda al instante.
    // Un envío anterior que lleve más de 5 min se da por colgado y no bloquea.
    if (sendTrayBusyRef.current && Date.now() - sendTrayBusySinceRef.current < 5 * 60_000) {
      setFeedback('⏳ Aún se están enviando las fotos anteriores…')
      return
    }
    sendTrayBusyRef.current = true
    sendTrayBusySinceRef.current = Date.now()
    setTraySending(true)
    const message = trayMessage.trim()
    const photos = [...captureTray]
    const comments = [...trayComments]
    // Producto POR foto (Opción A): cada foto conserva el producto que estaba
    // activo al tomarla; null = general. Al enviar se agrupan por producto.
    const photoProducts = captureTray.map((_, i) => trayPhotoProducts[i] ?? null)
    // Comentario efectivo de la foto `i`: el comentario propio de la foto si lo
    // tiene; si no, el mensaje global solo para la primera (compatibilidad).
    const commentAt = (i: number) => (comments[i]?.trim() ? comments[i].trim() : (i === 0 ? message : ''))
    const editingIdx = trayEditingPhotoIdx
    const editingFileId = trayEditingFileId

    // ── 1) PERSISTENCIA PRIMERO ──
    // Guarda TODAS las fotos nuevas en el dispositivo ANTES de limpiar la
    // bandeja. Si no hay conexión (o la app se cierra durante el envío), las
    // fotos ya quedaron a salvo y se reintentan solas en lugar de perderse.
    // Cada foto se cachea con SU producto (para que el reintento offline suba a
    // dónde corresponde).
    const clientTimestamp = new Date().toISOString()
    const isDataUrl = (s: string) => s.startsWith('data:')
    const cachedByIndex = new Map<number, CachedPhoto>()
    const clientKeyByIndex = new Map<number, string>()
    try {
      for (let i = 0; i < photos.length; i++) {
        if (!isDataUrl(photos[i])) continue // foto que ya vive en el servidor
        // Edición: la foto 0 REEMPLAZA a la guardada; no se guarda como nueva
        // (si no, quedaba una copia local "pendiente" además de la editada).
        if (editingIdx !== null && i === 0) continue
        const base64 = photos[i].split(',')[1] ?? ''
        if (!base64) continue
        const clientKey = makeClientKey(trackingCode, `${clientTimestamp}:${i}:${Math.random().toString(36).slice(2, 8)}`)
        const cached = await cachePhoto({
          trackingCode,
          base64,
          comment: commentAt(i),
          clientKey,
          productCode: photoProducts[i] ?? undefined,
        })
        cachedByIndex.set(i, cached)
        clientKeyByIndex.set(i, clientKey)
      }
    } catch {
      // No se pudo persistir: se conserva la bandeja intacta (no se pierde nada)
      // para que el usuario pueda reintentar.
      setTraySending(false)
      sendTrayBusyRef.current = false
      setFeedback('No se pudieron guardar las fotos en este dispositivo. Revisa el espacio e inténtalo de nuevo.')
      return
    }
    if (cachedByIndex.size > 0) setLocalPhotos((prev) => [...prev, ...cachedByIndex.values()])

    /** Marca como subidas las fotos que el servidor ya confirmó. */
    const settle = async (indices: number[]) => {
      for (const i of indices) {
        const id = cachedByIndex.get(i)?.id
        if (!id) continue
        await markAsUploaded(id)
      }
    }

    // ── 2) Ya están a salvo: cerrar el modal; la subida sigue en segundo plano.
    if (trackingCode) void clearTrayDraft(trackingCode)
    const lastProduct = photoProducts.filter(Boolean).slice(-1)[0] ?? null
    setShowCaptureTray(false)
    setCaptureTray([])
    setTrayComments([])
    setTrayPhotoProducts([])
    setTrayFullIdx(null)
    setTrayMessage('')
    setTrayEditingPhotoIdx(null)
    setTrayEditingFileId(null)
    // Opción 4: conserva el último producto usado en la tanda enviada como
    // "activo" para la siguiente tanda del mismo registro (y lo recuerda para
    // el próximo registro). Así no hay que re-vincularlo tras cada envío.
    if (lastProduct) {
      rememberLastProduct(operation?.companyId || getCompanyId(), lastProduct)
      setTrayProductCode(lastProduct)
      setTrayProductPrefilled(true)
    } else {
      setTrayProductCode(null)
      setTrayProductPrefilled(false)
    }

    // ── Modo EDICIÓN de una foto existente ──
    if (editingIdx !== null) {
      try {
        const first = photos[0] ?? ''
        // La foto se abrió como blob: (sin cambios). Si se editó o giró, es un dataURL.
        const imageChanged = isDataUrl(first)

        if (imageChanged) {
          // REEMPLAZA la imagen en su lugar: no se crea una foto nueva ni queda
          // la anterior (antes: subir nueva + borrar, que podía duplicarla).
          const base64 = first.split(',')[1] ?? ''
          await replacePhotoImage(trackingCode, editingIdx, base64, editingFileId ?? undefined)
        }
        await apiRequest(`/photos/${trackingCode}/${editingIdx}`, { method: 'PATCH', body: { comment: commentAt(0) } })
        // Fotos adicionales agregadas durante la edición (comentario por foto).
        for (let i = 1; i < photos.length; i++) {
          if (!isDataUrl(photos[i])) continue
          await uploadSinglePhoto(photos[i].split(',')[1] ?? '', commentAt(i), false, undefined, undefined, cachedByIndex.get(i), clientKeyByIndex.get(i))
        }
        for (const src of photos) if (src.startsWith('blob:')) URL.revokeObjectURL(src)
        await loadOperation()
        setFeedback('✓ Foto actualizada')
      } catch (err) {
        // No se pierde la edición: se reabre el visor para reintentar.
        setCaptureTray(photos)
        setTrayComments(comments)
        setTrayPhotoProducts(photoProducts)
        setTrayEditingPhotoIdx(editingIdx)
        setTrayEditingFileId(editingFileId)
        setTrayFullIdx(0)
        setShowCaptureTray(true)
        setFeedback(err instanceof Error && err.message ? `${err.message} Toca Enviar para reintentar.` : 'No se pudo guardar la foto editada. Toca Enviar para reintentar.')
      } finally {
        setTrayUploadProgress(null)
        setTraySending(false)
        sendTrayBusyRef.current = false
      }
      return
    }

    // ── 3) AGRUPAR POR PRODUCTO y subir cada grupo a su destino (Opción A) ──
    // Las fotos "generales" (producto null) van a /photos/upload-batch; las de
    // un producto, a su /linea-blanca/:code/photo-batch (creándolo si no existe).
    // Se conserva el orden y se reutilizan las clientKey ya cacheadas (dedupe).
    type Grp = { product: string | null; idxs: number[] }
    const groups: Grp[] = []
    for (let i = 0; i < photos.length; i++) {
      if (!isDataUrl(photos[i])) continue
      const prod = photoProducts[i]
      const g = groups.find((x) => x.product === prod)
      if (g) g.idxs.push(i)
      else groups.push({ product: prod, idxs: [i] })
    }

    /**
     * Busca el producto en la DATA y arma su descripción con las columnas
     * seleccionadas (misma lógica que al agregarlo desde la base de datos).
     * Es lo que luego aparece bajo el código en el mensaje de WhatsApp
     * (descripción · Cliente · Placa…). Si no hay DATA o falla, devuelve ''.
     */
    const resolveDbDescription = async (code: string): Promise<string> => {
      const cid = operation?.companyId || getCompanyId()
      const sheetId = recordSettingsRef.current.dbSheetId || getPrimarySheetId(cid)
      if (!sheetId || !cid) return ''
      try {
        const cols = getDbCols()
        const r = await searchInSheet({
          sheetId, companyId: cid, q: code,
          codeColumn: cols.codeColumn, descColumn: cols.extra[0] ?? cols.descColumn, limit: 5,
        })
        const exact = r.results.find((it) => it.code.trim().toLowerCase() === code.toLowerCase())
        const item = exact ?? (r.results.length === 1 ? r.results[0] : undefined)
        return item ? composeDbDescription(item, r.headers ?? []) : ''
      } catch {
        return ''
      }
    }

    const ensureProduct = async (code: string) => {
      const existing = lbProducts.find((p) => p.productCode.toLowerCase() === code.toLowerCase())
      // Ya tiene descripción: nada que completar.
      if (existing?.labelData?.descripcion) return
      const descripcion = await resolveDbDescription(code)
      try {
        if (!existing) {
          await apiRequest(`/operations/${trackingCode}/linea-blanca`, {
            method: 'POST',
            body: { productCode: code, ...(descripcion ? { labelData: { descripcion } } : {}) },
          })
        } else if (descripcion) {
          // El PATCH reemplaza todo labelData: se mezcla con lo que ya tenía (SKU, etc.).
          await apiRequest(`/operations/${trackingCode}/linea-blanca/${encodeURIComponent(existing.productCode)}/label`, {
            method: 'PATCH',
            body: { labelData: { ...(existing.labelData ?? {}), descripcion } },
          })
        }
      } catch { /* ya existe (409): el batch validará el estado */ }
    }

    const totalPhotos = groups.reduce((s, g) => s + g.idxs.length, 0)
    setFeedback(totalPhotos > 1 ? `⏳ Subiendo ${totalPhotos} fotos...` : '⏳ Subiendo foto...')
    // Opción 10: inicia el progreso real (0 de N). Se actualiza por grupo.
    setTrayUploadProgress({ done: 0, total: totalPhotos })

    let okCount = 0
    let failed = false
    // El segundo plano no toca estas fotos mientras se suben desde aquí.
    const claimed = [...cachedByIndex.values()].map((c) => c.id)
    claimForegroundUpload(claimed)
    try {
      for (const g of groups) {
        // Mismo groupId para toda la tanda del producto: se ve como un álbum
        // aunque se envíe en varias peticiones pequeñas.
        const groupId = `g-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const entries = g.idxs
          .map((i) => ({
            i,
            item: {
              base64Image: photos[i].split(',')[1] ?? '',
              comment: commentAt(i),
              clientTimestamp,
              clientKey: clientKeyByIndex.get(i),
            },
          }))
          .filter((e) => e.item.base64Image)
        if (entries.length === 0) continue
        if (g.product) {
          try { await withTimeout(ensureProduct(g.product), 30_000) } catch { /* el batch validará */ }
        }
        // Pocas fotos por petición: cada una termina rápido, la barra avanza y
        // si una falla las demás ya quedaron en el servidor.
        const r = await uploadInChunks(entries, photosPerRequest(PHOTOS_PER_REQUEST), async (part) => {
          const items = part.map((e) => e.item)
          if (g.product) {
            await uploadProductPhotosBatch({ trackingCode, productCode: g.product, groupId, comment: message, clientTimestamp, mimeType: 'image/jpeg', photos: items })
          } else {
            await uploadPhotosBatch({ trackingCode, groupId, comment: message, clientTimestamp, mimeType: 'image/jpeg', photos: items })
          }
          try { await settle(part.map((e) => e.i)) } catch { /* se reconcilia por clientKey */ }
          okCount += part.length
          // Opción 10: avanza la barra con las fotos ya confirmadas por el servidor.
          setTrayUploadProgress((prev) => (prev ? { ...prev, done: Math.min(prev.total, prev.done + part.length) } : prev))
        }, { isFatal: stopOnWeakSignal })
        // Las que fallaron quedan en el dispositivo y se reintentan solas.
        if (r.failed.length > 0) failed = true
      }
    } catch {
      failed = true
    } finally {
      // SIEMPRE se libera el envío: antes un error dejaba "Subiendo…" fijo y
      // bloqueaba los siguientes envíos hasta recargar la página.
      releaseForegroundUpload(claimed)
      setTrayUploadProgress(null)
      setTraySending(false)
      sendTrayBusyRef.current = false
      sendTrayBusySinceRef.current = 0
    }

    if (lastProduct) setActiveLbProduct(lastProduct)
    void loadOperation()
    const prodCount = groups.filter((g) => g.product).length
    if (failed) {
      setFeedback(`${okCount > 0 ? `✓ ${okCount} enviada(s). ` : ''}Las demás quedaron guardadas y se reintentan solas.`)
      // Reintento automático en segundo plano (sin recargar la página).
      try { window.dispatchEvent(new CustomEvent('photo-cache:retry-soon')) } catch { /* noop */ }
    } else if (prodCount > 0) {
      setFeedback(`✓ ${okCount} foto(s) enviada(s)${prodCount > 1 ? ` a ${prodCount} productos` : ''}.`)
    } else {
      setFeedback(`✓ ${okCount} foto(s) enviada(s)`)
    }
  }

  const isCompleted = operation?.status === 'COMPLETADO'
  // Reabierto desde completado: status = EN_PROCESO pero conserva completedAt.
  const wasCompleted = !isCompleted && Boolean(operation?.completedAt)

  // Ref siempre al día de `operation`, para leerlo dentro de callbacks/intervalos
  // (p. ej. el sync oportunista o el refresh de recibidos) sin meter `operation`
  // en sus deps y recrearlos en cada polling.
  const operationRef = useRef(operation)
  useEffect(() => { operationRef.current = operation }, [operation])

  const lbProducts = operation?.lineaBlanca ?? []
  const activeLbData = lbProducts.find((p) => p.productCode === activeLbProduct)

  // ── Productos RECIBIDOS con CANTIDAD (compartido por empresa) ──
  // Almacén común (received-store): las mismas cantidades se ven aquí, en el
  // buscador de la DATA y en el visor de tablas. Se refresca con el polling
  // para que TODOS los empleados vean lo que marcan los demás.
  const receivedCompanyId = operation?.companyId || getCompanyId()
  const receivedMap = useReceivedMap(receivedCompanyId)
  useEffect(() => { if (receivedCompanyId) void refreshReceived(receivedCompanyId) }, [receivedCompanyId, operation])

  // Suma/resta unidades marcadas. El servidor suma de forma atómica, así dos
  // empleados marcando a la vez no pierden unidades.
  // Tabla DATA de este registro: las marcas de "recibido" se cuentan en ESA tabla
  // (independientes de las demás tablas).
  const receivedSheetId = recordSettings.dbSheetId || getPrimarySheetId(receivedCompanyId) || ''
  const changeReceived = useCallback(async (productCode: string, delta: number) => {
    const cid = operationRef.current?.companyId || getCompanyId()
    if (!cid) return
    try {
      await adjustReceived(cid, productCode, delta, {
        trackingCode,
        sheetId: recordSettingsRef.current.dbSheetId || getPrimarySheetId(cid) || undefined,
      })
    } catch {
      setFeedback('No se pudo actualizar la cantidad recibida. Revisa la conexión.')
    }
  }, [trackingCode])

  // Refresco en tiempo real estilo WhatsApp (Req 2): polling con pausa por
  // visibilidad. El hook mantiene `operation` al día sin tocar el estado de UI
  // (input, modales, selección); la reconciliación local se hace en su efecto.
  const live = useOperationLive(trackingCode, { intervalMs: 5000 })

  // El hook es la fuente de datos; aquí solo se refleja en el estado local que
  // consume el resto del componente, sin tocar input/modales/selección.
  useEffect(() => {
    if (live.operation) setOperation(live.operation)
    setLoading(live.operation ? false : live.loading)
    setError(live.operation ? null : live.error)
  }, [live.operation, live.loading, live.error])

  // Mantiene el nombre `loadOperation` para los flujos existentes: fuerza un
  // refresco inmediato reutilizando el polling del hook (misma fuente de datos).
  const loadOperation = useCallback(async () => {
    await live.refreshNow()
  }, [live])

  // El modal del lector (gatillo SCAN) trajo un producto a ESTE registro:
  // se refresca al instante y queda activo para tomarle fotos.
  useEffect(() => {
    const onUpdated = (e: Event) => {
      const d = (e as CustomEvent<{ trackingCode?: string; productCode?: string }>).detail
      if (!d || d.trackingCode !== trackingCode) return
      if (d.productCode) setActiveLbProduct(d.productCode)
      void loadOperation()
    }
    window.addEventListener(OPERATION_UPDATED_EVENT, onUpdated)
    return () => window.removeEventListener(OPERATION_UPDATED_EVENT, onUpdated)
  }, [trackingCode, loadOperation])

  // ── Local photo cache ──
  const [localPhotos, setLocalPhotos] = useState<CachedPhoto[]>([])
  const visibleGeneralPhotos = localPhotos.filter((p) => !p.productCode)
  const pendingGeneralPhotos = visibleGeneralPhotos.filter((p) => !p.uploaded)
  const stalledGeneralPhotos = pendingGeneralPhotos.filter((p) => (p.uploadAttempts ?? 0) >= 6)
  const syncingGeneralPhotos = pendingGeneralPhotos.length - stalledGeneralPhotos.length
  // Altura real de la barra inferior fija: se publica en --wizard-bar-h para
  // que el botón flotante de escaneo (Layout) quede justo encima, sin taparla.
  const barObserverRef = useRef<ResizeObserver | null>(null)
  const bottomBarRef = useCallback((el: HTMLDivElement | null) => {
    barObserverRef.current?.disconnect()
    barObserverRef.current = null
    const root = document.documentElement
    if (!el) { root.style.setProperty('--wizard-bar-h', '0px'); return }
    const publish = () => root.style.setProperty('--wizard-bar-h', `${el.offsetHeight}px`)
    publish()
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(publish)
      ro.observe(el)
      barObserverRef.current = ro
    }
  }, [])
  const unresolvedLocalPhotoKeys = useMemo(
    () => new Set(localPhotos.map((photo) => localMirrorKey(photo))),
    [localPhotos],
  )
  const isServerPhotoWaitingForLocalPreview = useCallback((photo: Pick<PhotoRecord, 'productCode' | 'clientKey' | 'timestamp' | 'driveUrl' | 'fileId' | 'mediaType'>) => {
    if ((photo.mediaType && photo.mediaType !== 'image') || photoSrc(photo, 400)) return false
    return unresolvedLocalPhotoKeys.has(localMirrorKey(photo))
  }, [unresolvedLocalPhotoKeys])

  // Clean expired photos on mount
  useEffect(() => { void cleanExpiredPhotos() }, [])

  // Nota: la subida en segundo plano de fotos pendientes ya la hace
  // OfflineBanner (montado en Layout: al abrir, cada 30 s y al reconectar). Aquí
  // NO se duplica: un segundo sync cargaba las mismas fotos en memoria a la vez.

  // Reconciliación local↔servidor por `clientKey` (Req 2.7, 2.8; Property 3):
  // deja visibles SOLO las fotos locales que aún no llegaron al servidor,
  // emparejando por clientKey (y por timestamp como respaldo para las antiguas).
  useEffect(() => {
    if (!operation || !trackingCode) return
    void getCachedPhotos(trackingCode).then((cached) => {
      const serverPhotos = collectAllServerPhotos(operation)
      setLocalPhotos(pendingLocalPhotos(cached, serverPhotos))
    })
  }, [operation, trackingCode])

  useEffect(() => {
    const onUploaded = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id
      if (id) setLocalPhotos((photos) => photos.filter((photo) => photo.id !== id))
    }
    window.addEventListener('photo-cache:uploaded', onUploaded)
    return () => window.removeEventListener('photo-cache:uploaded', onUploaded)
  }, [])

  // ── Restaurar la bandeja de fotos tras una recarga ──
  // Al tomar una foto con la cámara NATIVA, el SO puede descargar la webview y
  // recargar la página al volver (móviles con poca RAM), perdiendo la bandeja
  // que vive en memoria. Al montar el registro recuperamos el borrador durable
  // (localStorage) para que las fotos tomadas, sus comentarios y el producto
  // vinculado NO se pierdan: la bandeja se reabre tal como estaba.
  const trayRestoredRef = useRef(false)
  // Guard síncrono para que "Enviar" no se ejecute dos veces en paralelo.
  const sendTrayBusyRef = useRef(false)
  const sendTrayBusySinceRef = useRef(0)

  // Recuerda la última ruta de registro visitada. Si el SO relanza la PWA
  // (start_url '/'), HomePage usa esto para volver al registro en vez de dejar
  // al usuario en el inicio perdiendo el contexto.
  useEffect(() => {
    if (!trackingCode) return
    try { localStorage.setItem('ommex_last_wizard', `/wizard/${trackingCode}|${Date.now()}`) } catch { /* noop */ }
    return () => { try { localStorage.removeItem('ommex_last_wizard') } catch { /* noop */ } }
  }, [trackingCode])
  useEffect(() => {
    if (trayRestoredRef.current || !trackingCode) return
    trayRestoredRef.current = true
    void loadTrayDraft(trackingCode).then((draft) => {
      if (draft && draft.photos.length > 0) {
        setCaptureTray(draft.photos)
        setTrayComments(draft.comments.length === draft.photos.length ? draft.comments : draft.photos.map((_, i) => draft.comments[i] ?? ''))
        setTrayPhotoProducts(draft.photos.map((_, i) => draft.photoProducts[i] ?? null))
        setTrayProductCode(draft.productCode)
        setTrayProductPrefilled(false)
        setTrayMessage(draft.message)
        setShowCaptureTray(true)
        setFeedback('Se recuperaron las fotos que estabas registrando.')
        return
      }
      // Opción 4: sin borrador que restaurar → precarga el último producto que
      // se usó en esta empresa como "activo", para que las fotos que tomes se
      // vinculen solas sin volver a escanear/buscar. Se mantiene editable: la
      // barra de producto del visor permite cambiarlo o quitarlo.
      const last = getLastProduct(getCompanyId())
      if (last) { setTrayProductCode(last); setTrayProductPrefilled(true) }
    })
  }, [trackingCode])

  // Persiste la bandeja de forma DURABLE (fotos en IndexedDB, metadatos ligeros
  // en localStorage) para sobrevivir a una recarga del SO. Se hace con DEBOUNCE
  // y leyendo el estado por refs: así NO se re-serializa toda la bandeja en cada
  // foto (lo que antes congelaba el hilo y reventaba la cuota de localStorage al
  // tomar muchas fotos, cerrando la app). Un único efecto, sin duplicados.
  const trayStateRef = useRef({ captureTray, trayComments, trayPhotoProducts, trayProductCode, trayMessage, showCaptureTray })
  useEffect(() => {
    trayStateRef.current = { captureTray, trayComments, trayPhotoProducts, trayProductCode, trayMessage, showCaptureTray }
  }, [captureTray, trayComments, trayPhotoProducts, trayProductCode, trayMessage, showCaptureTray])

  const persistTrayNow = useCallback(() => {
    if (!trackingCode) return
    const s = trayStateRef.current
    // Editando una foto ya guardada (blob: local): no hay borrador que guardar.
    if (s.captureTray.some((p) => p.startsWith('blob:'))) return
    if (s.showCaptureTray && s.captureTray.length > 0) {
      void saveTrayDraft(trackingCode, {
        photos: s.captureTray, comments: s.trayComments, photoProducts: s.trayPhotoProducts, productCode: s.trayProductCode, message: s.trayMessage,
      })
    }
  }, [trackingCode])

  // Debounce: guarda ~400ms después del último cambio, no en cada foto/tecla.
  useEffect(() => {
    if (!trackingCode || !showCaptureTray || captureTray.length === 0) return
    const t = setTimeout(persistTrayNow, 400)
    return () => clearTimeout(t)
  }, [trackingCode, showCaptureTray, captureTray, trayComments, trayPhotoProducts, trayProductCode, trayMessage, persistTrayNow])

  // Seguro: guardar JUSTO antes de que el SO suspenda la página (al abrir la
  // cámara se dispara pagehide/visibilitychange). Escritura inmediata del
  // estado actual, sin esperar el debounce.
  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState === 'hidden') persistTrayNow() }
    window.addEventListener('pagehide', persistTrayNow)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', persistTrayNow)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [persistTrayNow])

  /**
   * Reintento manual del envío de las fotos que quedaron pendientes/sin enviar.
   * Reinicia el backoff y fuerza una subida inmediata; luego refresca la lista
   * local y recarga la operación para reflejar las que sí subieron.
   */
  const retryPendingPhotos = useCallback(async () => {
    setFeedback('⏳ Reintentando envío de fotos…')
    try {
      await resetPendingForRetry()
      const n = await uploadPendingInBackground(
        (url, opts) => apiRequest(url as string, opts as { method: string; body?: unknown }),
      )
      if (trackingCode) {
        const cached = await getCachedPhotos(trackingCode)
        if (operation) setLocalPhotos(pendingLocalPhotos(cached, collectAllServerPhotos(operation)))
      }
      await loadOperation()
      setFeedback(n > 0 ? `✓ ${n} foto(s) enviada(s)` : 'No se pudo enviar aún. Revisa la conexión e inténtalo de nuevo.')
    } catch {
      setFeedback('No se pudo reintentar. Revisa la conexión.')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackingCode, operation])

  /**
   * Resultado de la cámara en modo multi-captura (misma cámara que productos).
   * Sube todas las fotos en lote; si se vinculó un producto, las anexa a él
   * (creándolo en la operación si aún no existe).
   */
  // Guard anti doble-procesamiento: si el handler ya está corriendo para esta
  // tanda, ignora llamadas repetidas (p. ej. doble toque en "enviar").
  const multiCaptureBusyRef = useRef(false)

  const handleMultiCapture = async ({ photos, products }: MultiCaptureResult) => {
    // Cierra AMBAS cámaras (general y de producto) de inmediato para que el
    // overlay no quede abierto invitando a reenviar.
    setShowCamera(false)
    setLbCameraOpen(false)
    if (!trackingCode || photos.length === 0) return
    // Evita que un segundo disparo (doble toque) procese la misma tanda otra vez.
    if (multiCaptureBusyRef.current) return
    multiCaptureBusyRef.current = true
    const clientTimestamp = new Date().toISOString()

    // Agrupa las fotos por producto (undefined = generales), conservando el orden.
    const groups = new Map<string, typeof photos>()
    for (const p of photos) {
      const key = p.productCode ?? '__general__'
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(p)
    }
    // Mapa de código → datos del producto (item + headers) para traer columnas.
    const productData = new Map(products.map((pr) => [pr.code, pr]))

    let lastProduct: string | null = null
    try {
      // ── 1) Cache local INMEDIATO de TODAS las fotos (generales y de producto) ──
      // Se hace ANTES de subir para que, sin conexión, ninguna foto se pierda:
      // quedan visibles (marcador local) y se reintentan en segundo plano. El
      // clientKey se genera aquí y se reutiliza al subir (reconciliación).
      const batches: Array<{
        key: string
        groupPhotos: typeof photos
        groupId: string
        items: Array<{ base64Image: string; comment: string; clientTimestamp: string; clientKey: string }>
        cachedIds: string[]
      }> = []
      for (const [key, groupPhotos] of groups) {
        const groupId = `g-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        // Clave de idempotencia por foto (dedupe en el servidor + reconciliación).
        const items = groupPhotos.map((p) => ({
          base64Image: p.base64,
          comment: p.comment,
          clientTimestamp,
          clientKey: makeClientKey(trackingCode, `${clientTimestamp}:${Math.random().toString(36).slice(2, 8)}`),
        }))
        const cachedIds: string[] = []
        for (let i = 0; i < groupPhotos.length; i++) {
          const cached = await cachePhoto({
            trackingCode,
            base64: groupPhotos[i].base64,
            comment: groupPhotos[i].comment,
            clientKey: items[i].clientKey,
            productCode: groupPhotos[i].productCode,
          })
          setLocalPhotos((prev) => [...prev, cached])
          cachedIds.push(cached.id)
        }
        batches.push({ key, groupPhotos, groupId, items, cachedIds })
      }

      // ── 2) Subida por grupo (fotos generales y de producto) ──
      for (const batch of batches) {
        const { key, groupPhotos, groupId, items, cachedIds } = batch

        // ── Fotos GENERALES (sin producto) ──
        if (key === '__general__') {
          // SIEMPRE batch (una sola petición atómica e idempotente).
          await uploadPhotosBatch({ trackingCode, groupId, comment: groupPhotos[0].comment, clientTimestamp, mimeType: 'image/jpeg', photos: items })
          for (const id of cachedIds) await markAsUploaded(id)
          continue
        }

        // ── Fotos de un PRODUCTO ──
        const productCode = key
        setFeedback(`⏳ Subiendo ${groupPhotos.length} foto(s) a ${productCode}…`)
        // Crea el producto si no existe, con la descripción compuesta de las
        // columnas configuradas (trae TODAS las columnas seleccionadas).
        const exists = lbProducts.some((p) => p.productCode.toLowerCase() === productCode.toLowerCase())
        if (!exists) {
          const pd = productData.get(productCode)
          const descripcion = pd?.item ? composeDbDescription(pd.item, pd.headers ?? []) : ''
          await apiRequest(`/operations/${trackingCode}/linea-blanca`, {
            method: 'POST',
            body: { productCode, labelData: descripcion ? { descripcion } : undefined },
          })
        }
        // UNA sola petición batch para TODAS las fotos del producto (sin carrera).
        await uploadProductPhotosBatch({ trackingCode, productCode, groupId, comment: groupPhotos[0].comment, clientTimestamp, mimeType: 'image/jpeg', photos: items })
        for (const id of cachedIds) await markAsUploaded(id)
        lastProduct = productCode
      }
      if (lastProduct) setActiveLbProduct(lastProduct)
      await loadOperation()
      setFeedback(`✓ ${photos.length} foto(s) enviada(s)`)
    } catch (err) {
      // Si la subida falla (sin conexión), las fotos YA quedaron en el cache
      // local: siguen visibles y se reintentan; no se pierde ninguna.
      setFeedback(err instanceof Error ? err.message : 'Error al enviar las fotos')
    } finally {
      // Libera el guard al terminar (éxito o error) para permitir nuevas tandas.
      multiCaptureBusyRef.current = false
    }
  }

  // Guarda una foto general (cache local + subida en background).
  const savePhotoGeneral = async (base64: string, comment: string) => {
    if (!trackingCode) return
    setFeedback(null)

    // 1. Guardar en cache local (instantáneo); trae su clave de idempotencia.
    const cached = await cachePhoto({ trackingCode, base64, comment })
    setLocalPhotos((prev) => [...prev, cached])
    setFeedback('✓ Foto guardada')
    const clientTimestamp = new Date(cached.timestamp).toISOString()

    // 2. Subir en segundo plano. Con la MISMA clientKey que el reintento
    // automático (no se duplica si el servidor ya la guardó) y reservada para
    // que el segundo plano no la envíe a la vez.
    claimForegroundUpload([cached.id])
    void (async () => {
      try {
        await apiRequest<UploadPhotoResponse>('/photos/upload', {
          method: 'POST',
          body: { trackingCode, stepIndex: 0, base64Image: base64, mimeType: 'image/jpeg', comment, clientTimestamp, clientKey: cached.clientKey },
        })
        await markAsUploaded(cached.id)
        await loadOperation()
      } catch (err) {
        // Queda en el dispositivo: el segundo plano la reintenta sola.
        if (isTransientError(err)) noteNetworkFailure()
        try { window.dispatchEvent(new CustomEvent('photo-cache:retry-soon')) } catch { /* noop */ }
      } finally {
        releaseForegroundUpload([cached.id])
      }
    })()
  }

  // ── Comentario sin foto (nota de texto) ──
  const handleSendNote = async () => {
    const comment = chatMessage.trim()
    if (!trackingCode || !comment) return
    setChatMessage('')
    setFeedback('✓ Nota agregada')
    try {
      await apiRequest('/photos/note', { method: 'POST', body: { trackingCode, comment, clientTimestamp: new Date().toISOString() } })
      if (comment.length > 3) { saveTemplate(comment); setTemplates(getFrequentTemplates()) }
      await loadOperation()
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al agregar nota')
    }
  }

  // ── Adjuntos: audio y documento (subir + enviar por WhatsApp) ──
  // Adjunta un audio o documento AL REGISTRO (no lo envía por WhatsApp aquí).
  // El envío por WhatsApp ocurre al completar/guardar el registro, junto con las fotos.
  const attachToRecord = async (
    kind: 'audio' | 'document',
    file: File,
  ) => {
    if (!trackingCode) return
    // El archivo viaja como base64 (~+33%). 40MB ≈ 53MB base64 (< 60MB del servidor).
    const MAX_BYTES = 40 * 1024 * 1024
    if (file.size > MAX_BYTES) {
      setFeedback(`El ${kind === 'audio' ? 'audio' : 'documento'} es muy grande (${(file.size / 1024 / 1024).toFixed(1)} MB). El máximo es 40 MB.`)
      return
    }
    setSendingAttachment(true)
    setFeedback(`⏳ Adjuntando ${kind === 'audio' ? 'el audio' : 'el documento'}…`)
    try {
      const base64 = await fileToBase64(file)
      const upload = await apiRequest<{ url: string }>('/uploads/file', {
        method: 'POST',
        body: {
          base64,
          mimeType: file.type || (kind === 'audio' ? 'audio/webm' : 'application/octet-stream'),
          fileName: file.name,
          companyId: operation?.companyId,
        },
      })
      // Guardar el adjunto en el registro. Se enviará por WhatsApp al completar.
      await apiRequest(`/operations/${trackingCode}/attachment`, {
        method: 'POST',
        body: { url: upload.url, mediaType: kind, fileName: file.name, mimeType: file.type || undefined },
      })
      await loadOperation()
      setFeedback(`✓ ${kind === 'audio' ? 'Audio' : 'Documento'} agregado al registro. Se enviará por WhatsApp al completar.`)
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : `Error al adjuntar ${kind === 'audio' ? 'el audio' : 'el documento'}`)
    } finally {
      setSendingAttachment(false)
    }
  }

  // ── Registrar actividad manual ──
  const handleRegisterActivity = async () => {
    const detail = activityText.trim()
    if (!trackingCode || !operation?.companyId || !detail) return
    setActivitySaving(true)
    try {
      await apiRequest('/operations/activity', {
        method: 'POST',
        body: {
          companyId: operation.companyId,
          action: 'actividad_manual',
          detail,
          meta: { trackingCode, operatorName: operation.operatorName },
        },
      })
      setFeedback('✓ Actividad registrada')
      setActivityText('')
      setShowActivityModal(false)
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al registrar actividad')
    } finally {
      setActivitySaving(false)
    }
  }

  // ── Buscar productos existentes por código o nombre ──
  const searchProducts = async (query: string) => {
    const q = query.trim()
    if (q.length < 2) { setProductMatches([]); return }
    setProductSearching(true)
    try {
      const params = new URLSearchParams()
      params.set('q', q)
      if (operation?.companyId) params.set('companyId', operation.companyId)
      const res = await apiRequest<{ products: ProductMatch[] }>(`/operations/search-products?${params.toString()}`)
      setProductMatches(res.products)
    } catch { setProductMatches([]) }
    finally { setProductSearching(false) }
  }

  // Debounce de la búsqueda mientras se escribe el código del producto
  useEffect(() => {
    if (!showAddProductModal) return
    const t = setTimeout(() => { void searchProducts(lbProductCode) }, 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lbProductCode, showAddProductModal])

  // Carga la lista completa de productos (para el autocompletado) al abrir el modal
  useEffect(() => {
    if (!showAddProductModal) return
    const params = new URLSearchParams()
    if (operation?.companyId) params.set('companyId', operation.companyId)
    void apiRequest<{ products: ProductMatch[] }>(`/operations/search-products?${params.toString()}`)
      .then((r) => setAllProducts(r.products))
      .catch(() => { /* sin productos */ })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAddProductModal])

  // ── Autocompletado desde la BASE DE DATOS fijada en el registro ──
  // Resultado del último lookup (datos del producto encontrado en la DATA).
  // Incluye la lista de coincidencias para poder elegir cuando hay varias.
  const [dbLookup, setDbLookup] = useState<{
    loading: boolean
    found?: boolean
    descripcion?: string
    data?: Record<string, string>
    results?: SheetSearchItem[]
    headers?: string[]
    total?: number
    /** Fallo de consulta (red lenta/sin señal): NO significa "no encontrado". */
    error?: string
  }>({ loading: false })
  // Evita auto-agregar dos veces el mismo código de un único resultado.
  const dbAutoAddedRef = useRef<string | null>(null)

  // Busca el código en la tabla fijada cuando el usuario escribe/escanea (debounce).
  // Comportamiento pedido:
  //   · 1 coincidencia  → se AGREGA automáticamente el producto.
  //   · varias          → se muestran para elegir la correcta.
  //   · ninguna         → permite crearlo manualmente.
  useEffect(() => {
    if (!showAddProductModal) return
    const cfg = recordSettingsRef.current
    const cid = operation?.companyId || getCompanyId()
    const code = lbProductCode.trim()
    // Al cambiar el texto, se permite volver a auto-agregar otro código distinto.
    dbAutoAddedRef.current = null
    if (!cfg.dbSheetId || !cid || code.length < 1) { setDbLookup({ loading: false }); return }
    setDbLookup({ loading: true })
    const t = setTimeout(async () => {
      try {
        const cols = getDbCols()
        // Usa el buscador (parcial + por cualquier celda) en lugar del lookup
        // exacto: así encuentra el producto aunque la columna de código no esté
        // configurada o el valor no coincida exactamente.
        const r = await searchInSheet({
          sheetId: cfg.dbSheetId!,
          companyId: cid,
          q: code,
          codeColumn: cols.codeColumn,
          descColumn: cols.extra[0] ?? cols.descColumn,
          limit: 25,
        })
        if (r.total === 0 || r.results.length === 0) {
          setDbLookup({ loading: false, found: false, total: 0, results: [], headers: r.headers ?? [] })
          return
        }

        // ── 1 coincidencia → agregar automáticamente ──
        if (r.total === 1) {
          const only = r.results[0]
          const composed = composeDbDescription(only, r.headers ?? [])
          setDbLookup({ loading: false, found: true, total: 1, results: r.results, headers: r.headers ?? [], descripcion: composed || only.descripcion, data: only.data })
          // Evita re-agregar el mismo código repetidamente (debounce/re-render).
          if (dbAutoAddedRef.current !== only.code.toLowerCase()) {
            dbAutoAddedRef.current = only.code.toLowerCase()
            await addProductFromDbItem(only, r.headers ?? [])
          }
          return
        }

        // ── Varias coincidencias → mostrar lista para elegir ──
        const exact = r.results.find((it) => it.code.trim().toLowerCase() === code.toLowerCase())
        const best = exact ?? r.results[0]
        const composed = composeDbDescription(best, r.headers ?? [])
        setDbLookup({ loading: false, found: true, total: r.total, results: r.results, headers: r.headers ?? [], descripcion: composed || best.descripcion, data: best.data })
      } catch (err) {
        // Fallo de consulta: no se marca como "no encontrado" (el producto puede
        // existir; la red no respondió). Se muestra un aviso claro al usuario.
        setDbLookup({
          loading: false,
          error: err instanceof NetworkError
            ? 'No se pudo consultar la base de datos (conexión lenta o sin señal). Puedes reintentar escribiendo de nuevo.'
            : 'No se pudo consultar la base de datos en este momento.',
        })
      }
    }, 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lbProductCode, showAddProductModal])

  // ¿El código escrito ya existe en ESTA operación?
  const existsInThisOperation = lbProductCode.trim()
    ? lbProducts.some((p) => p.productCode.toLowerCase() === lbProductCode.trim().toLowerCase())
    : false

  // ¿El código exacto ya existe en OTRA operación de la empresa? (coincidencia exacta en resultados)
  const duplicateInOtherOp = lbProductCode.trim()
    ? productMatches.find(
        (m) => m.productCode.toLowerCase() === lbProductCode.trim().toLowerCase() && m.trackingCode !== trackingCode,
      )
    : undefined

  // Se bloquea la creación si el código ya existe en esta u otra operación
  const codeDuplicated = existsInThisOperation || Boolean(duplicateInOtherOp)

  // ── Línea Blanca ──
  const handleAddProduct = async (code: string) => {
    if (!trackingCode || !code.trim()) return
    setLbAdding(true)
    setFeedback(null)
    try {
      await apiRequest(`/operations/${trackingCode}/linea-blanca`, {
        method: 'POST', body: { productCode: code.trim(), labelData: lbLabelData ?? undefined, isLineaBlanca: lbIsLineaBlanca },
      })
      setActiveLbProduct(code.trim())
      setLbProductCode('')
      setLbLabelData(null)
      setLbIsLineaBlanca(false)
      setProductMatches([])
      await loadOperation()
      setFeedback(`✓ Producto ${code.trim()} agregado. Ya puedes añadir fotos.`)
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error.')
    } finally {
      setLbAdding(false)
    }
  }

  /**
   * Agrega al registro un producto encontrado en la DATA (item + columnas
   * configuradas). Si ya existe en la operación, solo lo activa. Cierra el modal
   * de "Agregar producto" al terminar. Se usa para el auto-agregado (1 resultado)
   * y para la selección manual (varios resultados).
   */
  const addProductFromDbItem = async (item: SheetSearchItem, headers: string[]) => {
    if (!trackingCode) return
    const code = (item.code || '').trim()
    if (!code) { setFeedback('El producto encontrado no tiene código.'); return }
    const descripcion = composeDbDescription(item, headers)
    // Ya existe ESTE producto (mismo código y descripción) → solo activarlo.
    // Otro producto de la misma orden sí se agrega aparte.
    const existingProduct = findDbProduct(lbProducts, code, descripcion)
    if (existingProduct) {
      setActiveLbProduct(existingProduct.productCode)
      setShowAddProductModal(false)
      setLbProductCode(''); setLbLabelData(null)
      setFeedback(`✓ ${existingProduct.productCode} ya está en el registro. Ya puedes añadir fotos.`)
      return
    }
    setLbAdding(true)
    setFeedback(null)
    try {
      const r = await apiRequest<{ product?: { productCode?: string } }>(`/operations/${trackingCode}/linea-blanca`, {
        method: 'POST',
        body: { productCode: code, labelData: descripcion ? { descripcion } : undefined, isLineaBlanca: false, allowSameCode: true },
      })
      const saved = r?.product?.productCode || code
      setActiveLbProduct(saved)
      setShowAddProductModal(false)
      setLbProductCode(''); setLbLabelData(null)
      await loadOperation()
      setFeedback(saved !== code
        ? `✓ ${saved} agregado (misma orden que otro producto). Ya puedes añadir fotos.`
        : `✓ ${code} agregado desde la base de datos. Ya puedes añadir fotos.`)
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al agregar el producto.')
    } finally {
      setLbAdding(false)
    }
  }

  /**
   * Compone la descripción del producto SOLO con las columnas configuradas de
   * forma GLOBAL en la vista de Base de datos (en el orden marcado). La primera
   * columna va como texto principal; las demás como "Encabezado: valor".
   * Separador " · ".
   */
  const composeDbDescription = (item: SheetSearchItem, headers: string[]): string => {
    const cfg = getDbCols()
    const parts: string[] = []
    // 1) Descripción principal (columna de descripción configurada), sin etiqueta.
    if (cfg.descColumn >= 0) {
      const v = String(item.row[cfg.descColumn] ?? '').trim()
      if (v) parts.push(v)
    }
    // 2) Columnas adicionales como "Encabezado: valor", en el orden marcado.
    for (const col of cfg.extraColumns) {
      if (col === cfg.descColumn) continue
      const v = String(item.row[col] ?? '').trim()
      if (!v) continue
      const name = headers[col] || `Columna ${col + 1}`
      parts.push(`${name}: ${v}`)
    }
    // Sin nada configurado/con valor: usa la descripción que ya trae el buscador.
    return parts.join(' · ') || (item.descripcion ?? '')
  }

  // Agrega un producto desde el catálogo maestro a ESTA operación.
  const handleAddFromCatalog = async (code: string, descripcion?: string) => {
    if (!trackingCode || !code.trim()) return
    setLbAdding(true)
    setFeedback(null)
    try {
      const labelData = descripcion ? { descripcion } : undefined
      await apiRequest(`/operations/${trackingCode}/linea-blanca`, {
        method: 'POST',
        body: { productCode: code.trim(), labelData, isLineaBlanca: false },
      })
      setActiveLbProduct(code.trim())
      await loadOperation()
      setFeedback(`✓ Producto ${code.trim()} agregado desde el catálogo.`)
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error.')
    } finally {
      setLbAdding(false)
    }
  }

  // (El envío por WhatsApp de foto, álbum y producto ahora lo maneja el módulo
  // reutilizable WhatsAppSendButton, que resuelve destinos y endpoints.)

  // Abre el editor de imagen (marcador) con una foto ya guardada para re-editarla.
  // Al confirmar: sube la versión editada y elimina la original.
  /**
   * Abre una foto ya guardada en el editor. Se descarga desde NUESTRO servidor
   * (blob local): con la URL del almacenamiento el navegador no deja exportar
   * la imagen editada y "Listo" se quedaba cargando sin guardar.
   */
  const openPhotoReEdit = async (photoIndex: number) => {
    const photo = operation?.photos[photoIndex]
    if (!photo || !trackingCode) return
    if (!directUrl(photo) && !(photo.driveUrl && /^https?:\/\//.test(photo.driveUrl))) {
      setFeedback('No se puede editar esta foto (aún no está disponible).'); return
    }
    setFeedback('⏳ Abriendo foto…')
    try {
      const src = await fetchPhotoForEdit(trackingCode, photoIndex)
      setFeedback(null)
      setPhotoEditTarget({ idx: photoIndex, src, comment: photo.comment ?? photo.stepName ?? '', fileId: photo.fileId })
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'No se pudo abrir la foto para editarla.')
    }
  }

  // Edita una foto general en el visor de la bandeja (foto + comentario). Al
  // enviar se REEMPLAZA esa foto en su lugar (ver sendCaptureTray con
  // trayEditingPhotoIdx), sin crear una nueva.
  const openEditInTray = async (photoIndex: number) => {
    const photo = operation?.photos[photoIndex]
    if (!photo || !trackingCode) return
    if (!directUrl(photo) && !(photo.driveUrl && /^https?:\/\//.test(photo.driveUrl))) {
      setFeedback('No se puede editar esta foto (aún no está disponible).'); return
    }
    setFeedback('⏳ Abriendo foto…')
    let src: string
    try {
      src = await fetchPhotoForEdit(trackingCode, photoIndex)
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'No se pudo abrir la foto para editarla.')
      return
    }
    setFeedback(null)
    setTrayEditingPhotoIdx(photoIndex)
    setTrayEditingFileId(photo.fileId ?? null)
    setCaptureTray([src])
    setTrayComments([photo.comment ?? ''])
    setTrayPhotoProducts([null])
    setTrayMessage('')
    setTrayFullIdx(0)
    setEditingPhotoIdx(null)
    setShowCaptureTray(true)
  }

  const handleConfirmPhotoReEdit = async (editedBase64: string) => {
    if (!photoEditTarget || !trackingCode) return
    const { idx, fileId, src } = photoEditTarget
    setPhotoEditTarget(null)
    if (src.startsWith('blob:')) URL.revokeObjectURL(src)
    setFeedback('⏳ Guardando imagen editada…')
    try {
      const b64 = editedBase64.includes(',') ? editedBase64.split(',')[1] : editedBase64
      // REEMPLAZA la imagen en su lugar (antes: foto nueva + borrar la original).
      await replacePhotoImage(trackingCode, idx, b64, fileId)
      await loadOperation()
      setFeedback('✓ Imagen actualizada')
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al guardar la imagen editada.')
    }
  }

  // Envía por WhatsApp SOLO los productos seleccionados en el selector.
  const handleSendSelected = async () => {
    if (!trackingCode) return
    const codes = Array.from(selectedItems).filter((c) => lbProducts.some((p) => p.productCode === c))
    if (codes.length === 0) {
      setFeedback('Selecciona al menos un elemento para enviar.')
      return
    }
    const tos = await pickDestinations()
    if (tos === null) return // canceló
    const targets = (tos && tos.length) ? tos : [undefined] // undefined → default del backend
    const tc = trackingCode
    const jobs = targets.flatMap((to) => codes.map((code) => ({ to, code })))
    setShowSendSelector(false)
    // Segundo plano: la notificación flotante avisa el resultado.
    runSendInBackground({
      channel: 'whatsapp',
      label: `${codes.length} producto(s) de ${tc}`,
      key: `wa:selected:${tc}:${codes.join(',')}:${targets.join(',')}`,
      chats: targets,
      run: async () => {
        const sink: MissingSink = []
        const out = await sendMany(jobs, async ({ to, code }) => {
          return waSendTracked<{ partial?: boolean }>('/whatsapp-web/send-product', { trackingCode: tc, productCode: code, ...(to ? { to } : {}) }, to ?? null, sink)
        }, (ok) => `${ok} envío(s)`)
        return { ...out, action: missingAction(tc, sink) }
      },
    })
  }

  const toggleSelectedItem = (code: string) => {
    setSelectedItems((prev) => {
      const next = new Set(prev)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })
  }

  // ── Finalize / Reopen ──
  const handleFinalize = async () => {
    if (!trackingCode) return
    // Si la operación ya tenía completedAt, es un re-guardado (venía de completado).
    const isResave = Boolean(operation?.completedAt)
    setUploading(true)
    try {
      await apiRequest(`/operations/${trackingCode}/complete`, { method: 'PATCH', body: { clientTimestamp: new Date().toISOString() } })
      await loadOperation()
      setFeedback(isResave ? '✓ Cambios guardados' : '✓ Registro completado')

      // Ya NO se envía automáticamente al completar: el usuario elige el canal
      // (WhatsApp/correo) y, si hay varios chats, a cuáles enviar, usando los
      // botones de compartir del registro.
      const canales = [features.sendWhatsapp && '"WhatsApp"', features.emailAllowed && '"Correo"'].filter(Boolean).join(' o ')
      const base = isResave ? '✓ Cambios guardados' : '✓ Registro completado'
      setFeedback(canales ? `${base}. Usa ${canales} para compartir.` : base)
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error.')
    } finally {
      setUploading(false)
    }
  }

  const handleReopen = async () => {
    if (!trackingCode) return
    setUploading(true)
    try {
      await apiRequest(`/operations/${trackingCode}/reopen`, { method: 'PATCH' })
      await loadOperation()
      setFeedback('✓ Registro reabierto para edición')
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error.')
    } finally {
      setUploading(false)
    }
  }

  // Envía el registro completo por WhatsApp (manual, para registros ya completados).
  const handleShareOperation = async () => {
    if (!trackingCode || !features.sendWhatsapp) return
    // Antes de enviar, asegura que la sesión de WhatsApp esté conectada para
    // evitar errores y que no se envíen todas las imágenes.
    const connected = await ensureWhatsAppConnected()
    if (!connected) {
      notifyToast(
        'error',
        'WhatsApp no conectado',
        'No se pudo reconectar la sesión de WhatsApp. Toca para abrir la vinculación y volver a conectar.',
        'whatsapp',
        { label: 'Abrir vinculación', run: () => setShowWaSync(true) },
      )
      return
    }
    const tos = await pickDestinations()
    if (tos === null) return // el usuario canceló el selector
    sendOperationWhatsAppInBackground(trackingCode, tos ?? [], [...headerFields])
  }

  // Envía el registro completo por correo electrónico (segundo plano).
  // Abre el modal para escribir el/los correo(s) de destino.
  const handleShareEmail = () => {
    if (!trackingCode || !features.emailAllowed) return
    setEmailOpen(true)
  }

  // ── Delete photo ──
  const handleDeletePhoto = async (photoIndex: number) => {
    if (!trackingCode) return
    if (!window.confirm('¿Eliminar esta foto?')) return
    setUploading(true)
    try {
      await apiRequest(`/photos/${trackingCode}/${photoIndex}`, { method: 'DELETE' })
      setFeedback('✓ Foto eliminada')
      await loadOperation()
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al eliminar.')
    } finally {
      setUploading(false)
    }
  }

  // ── Edit photo comment ──
  const handleEditComment = async (photoIndex: number) => {
    if (!trackingCode) return
    setUploading(true)
    try {
      await apiRequest(`/photos/${trackingCode}/${photoIndex}`, { method: 'PATCH', body: { comment: editComment } })
      setFeedback('✓ Comentario actualizado')
      setEditingPhotoIdx(null)
      setEditComment('')
      await loadOperation()
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al editar.')
    } finally {
      setUploading(false)
    }
  }

  // ── Comentarios de fotos de PRODUCTO (endpoints de linea-blanca) ──
  // Edita el comentario de una foto de producto (PATCH .../photo/:idx).
  const handleEditProductComment = async (productCode: string, photoIndex: number, comment: string) => {
    if (!trackingCode) return
    setProdCommentSaving(true)
    try {
      await apiRequest(
        `/operations/${trackingCode}/linea-blanca/${encodeURIComponent(productCode)}/photo/${photoIndex}`,
        { method: 'PATCH', body: { comment } },
      )
      setProdCommentEditIdx(null)
      setProdCommentDraft('')
      setFeedback('✓ Comentario actualizado')
      await loadOperation()
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al editar el comentario.')
    } finally {
      setProdCommentSaving(false)
    }
  }

  // Quita SOLO el texto del comentario (deja la foto): PATCH con comment vacío.
  const handleClearProductComment = async (productCode: string, photoIndex: number) => {
    if (!trackingCode) return
    if (!window.confirm('¿Quitar el comentario de esta foto? La foto se conserva.')) return
    await handleEditProductComment(productCode, photoIndex, '')
  }

  // Elimina la foto de producto completa (DELETE .../photo/:idx).
  const handleDeleteProductPhoto = async (productCode: string, photoIndex: number) => {
    if (!trackingCode) return
    if (!window.confirm('¿Eliminar esta foto? Esta acción no se puede deshacer.')) return
    setProdCommentSaving(true)
    try {
      await apiRequest(
        `/operations/${trackingCode}/linea-blanca/${encodeURIComponent(productCode)}/photo/${photoIndex}`,
        { method: 'DELETE' },
      )
      setProdCommentEditIdx(null)
      setProdCommentDraft('')
      setFeedback('✓ Foto eliminada')
      await loadOperation()
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Error al eliminar la foto.')
    } finally {
      setProdCommentSaving(false)
    }
  }

  // ── Barcode scanner ──
  const [scannedCode, setScannedCode] = useState('')
  const [scanObservation, setScanObservation] = useState('')
  const [scanConfirmOpen, setScanConfirmOpen] = useState(false)
  // Verificación de existencia del código escaneado
  const [scanCheck, setScanCheck] = useState<{ loading: boolean; match?: ProductMatch }>({ loading: false })
  // OCR de etiqueta (texto plano)
  const [ocrRunning, setOcrRunning] = useState(false)

  const handleScanResult = async (code: string) => {
    setShowScanner(false)
    setScannedCode(code)
    setLbProductCode(code)
    setScanConfirmOpen(true)
    // Verifica si el código ya existe en la empresa
    setScanCheck({ loading: true })
    try {
      const params = new URLSearchParams()
      params.set('q', code)
      if (operation?.companyId) params.set('companyId', operation.companyId)
      const res = await apiRequest<{ products: ProductMatch[] }>(`/operations/search-products?${params.toString()}`)
      const exact = res.products.find((p) => p.productCode.toLowerCase() === code.toLowerCase())
      setScanCheck({ loading: false, match: exact })
    } catch {
      setScanCheck({ loading: false })
    }
  }

  // Lector físico de código de barras (PDA / pistola) en el registro:
  //  - Con la bandeja de fotos abierta → vincula las fotos a ese producto
  //    (igual que "Escanear código" de la bandeja).
  //  - En el resto del registro lo atiende el modal global (ScanLookupModal):
  //    busca en la DATA principal y permite marcar con cantidad.
  // Mientras la cámara de fotos está abierta no actúa (la cámara multi tiene el suyo).
  useHardwareScanner((code) => {
    applyScannedProductToTray(code)
  }, { enabled: features.scannerEnabled && showCaptureTray && !showCamera, priority: SCAN_PRIORITY.page })

  // Captura foto y escribe TODO el texto detectado en el campo indicado.
  // target: 'scan' → nombre en el modal de escaneo · 'code' → campo del modal de agregar producto
  const handleScanLabelOCR = async (e: React.ChangeEvent<HTMLInputElement>, target: 'scan' | 'code' = 'scan') => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setOcrRunning(true)
    setFeedback('🔍 Leyendo texto de la foto...')
    try {
      const { extractTextFromLabel } = await import('../lib/ocr-scanner')
      // OCR: sin marca de agua (no debe tapar el texto de la etiqueta ni llamar a Nominatim).
      const base64 = await compressImageToBase64(file, { maxDimension: 2000, quality: 0.9, stamp: false })
      const raw = await extractTextFromLabel(base64)
      // Limpia el texto: quita líneas vacías y espacios sobrantes, une en una sola cadena
      const text = raw
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase()
      if (text) {
        if (target === 'code') {
          setLbProductCode((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text))
        } else {
          setScanObservation((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text))
        }
        setFeedback('✓ Texto detectado y escrito')
      } else {
        setFeedback('No se detectó texto. Intenta con mejor luz y enfoque.')
      }
    } catch {
      setFeedback('No se pudo leer el texto')
    } finally {
      setOcrRunning(false)
    }
  }

  const confirmScannedProduct = () => {
    const code = scannedCode || lbProductCode
    if (!code) return
    // El nombre del producto = código + observación
    const productName = scanObservation.trim() ? `${code} ${scanObservation.trim()}` : code
    setScanConfirmOpen(false)
    setScanObservation('')
    setScanCheck({ loading: false })
    void handleAddProduct(productName)
  }

  if (loading) return <div className="flex-1 flex items-center justify-center p-8"><LoadingState label="Cargando registro…" /></div>
  if (error || !operation) return (
    <div className="p-4 space-y-4">
      <ErrorState message={error ?? 'No encontrada.'} onRetry={() => void loadOperation()} />
      <Button variant="ghost" size="sm" leftIcon={<ArrowLeft className="w-4 h-4" />} onClick={goBack}>Volver</Button>
    </div>
  )

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <GuideModal storageKey="wizard" heading="Cómo registrar" steps={WIZARD_GUIDE} />
      {/* Cabecera del registro: identidad + estado + acciones principales.
          Fila 1: volver, código y estado, ajustes, Enviar (WhatsApp).
          Fila 2: datos del registro en chips (desplazables en pantallas angostas).
          Fila 3 (en proceso): qué hay y qué falta para terminar. */}
      <header className="flex-shrink-0 z-20 bg-[var(--color-surface)] border-b border-[var(--color-border)] shadow-sm">
        <div className="flex items-center gap-1.5 pl-1 pr-2 pt-1.5">
          <button onClick={goBack} aria-label="Volver"
            className="w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 hover:bg-[var(--color-bg)] active:bg-[var(--color-border)] transition-colors">
            <ArrowLeft className="w-5 h-5 text-[var(--color-text)]" aria-hidden="true" />
          </button>
          <div className="flex-1 min-w-0">
            <h2 className="text-[15px] leading-tight font-bold text-[var(--color-text)] truncate" title={operation.trackingCode}>
              {operation.trackingCode}
            </h2>
            <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
              {isCompleted ? (
                <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-semibold flex-shrink-0"
                  title={operation.completedAt ? `Finalizado el ${new Date(operation.completedAt).toLocaleString('es-CO')}` : undefined}>
                  <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                  Completo{operation.completedAt ? ` · ${new Date(operation.completedAt).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}` : ''}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-semibold flex-shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                  En proceso
                </span>
              )}
              <span className="text-xs text-[var(--color-text-2)] truncate">
                {operationTypeLabel(operation.operationType, readCachedOperationTypes(operation.companyId || getCompanyId()))}
              </span>
            </div>
          </div>
          {/* Ajustes de este registro (marca de agua, etc.) */}
          <button onClick={() => setShowRecordSettings(true)} title="Ajustes del registro" aria-label="Ajustes del registro"
            className="w-11 h-11 rounded-full bg-[var(--color-bg)] hover:bg-[var(--color-border)] flex items-center justify-center flex-shrink-0 relative transition-colors">
            <SlidersHorizontal className="w-5 h-5 text-[var(--color-text-2)]" aria-hidden="true" />
            {!recordSettings.watermark && (
              <span className="absolute top-1 right-1 w-2.5 h-2.5 rounded-full bg-amber-400 border-2 border-[var(--color-surface)]" title="Marca de agua desactivada" />
            )}
          </button>
          {/* Botón verde Enviar: comparte el registro completo por WhatsApp */}
          <button
            onClick={() => void handleShareOperation()}
            className="flex items-center gap-1.5 h-11 px-3.5 rounded-full bg-[var(--color-wa)] text-white text-sm font-semibold shadow-sm hover:bg-[var(--color-wa-dark)] active:scale-[0.97] transition flex-shrink-0"
          >
            <Send className="w-4 h-4" aria-hidden="true" />
            Enviar
          </button>
        </div>

        {/* Datos del registro en chips */}
        <div className="ui-no-scrollbar flex items-center gap-1.5 overflow-x-auto px-3 pt-1.5 pb-2 text-xs text-[var(--color-text-2)] whitespace-nowrap">
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-[var(--color-bg)]">
            <User className="w-3.5 h-3.5 text-[var(--color-text-3)]" aria-hidden="true" />
            {operation.operatorName}
          </span>
          <button onClick={() => {
            const newPlate = prompt('Placa / Detalle:', operation.vehiclePlate ?? '')
            if (newPlate !== null) {
              void apiRequest(`/operations/${trackingCode}`, { method: 'PATCH', body: { vehiclePlate: newPlate.trim().toUpperCase() } }).then(() => loadOperation())
            }
          }}
            title="Editar placa / detalle"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-[var(--color-bg)] hover:bg-[var(--color-primary-bg)] hover:text-[var(--color-primary)] transition-colors">
            <Truck className="w-3.5 h-3.5 text-[var(--color-text-3)]" aria-hidden="true" />
            {operation.vehiclePlate || 'Agregar placa'}
            <Pencil className="w-3 h-3 opacity-50" aria-hidden="true" />
          </button>
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-[var(--color-bg)]">
            <Calendar className="w-3.5 h-3.5 text-[var(--color-text-3)]" aria-hidden="true" />
            {new Date(operation.createdAt ?? Date.now()).toLocaleDateString('es-CO', { day: '2-digit', month: '2-digit', year: '2-digit' })}
          </span>
          {(operation.destination || operation.locationName) && (
            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-rose-50 text-rose-600">
              <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
              {operation.isTransfer && operation.origin
                ? `${operation.origin.name} → ${operation.destination?.name ?? operation.locationName}`
                : (operation.destination?.name ?? operation.locationName)}
            </span>
          )}
        </div>

        {/* Progreso: qué hay y qué falta para terminar (solo en proceso) */}
        {!isCompleted && !selectMode && (() => {
          const mediaCount = operation.photos.filter((p) => p.fileId !== 'note').length
          const productPhotos = lbProducts.reduce((s, p) => s + p.photos.length, 0)
          const productsWithoutPhotos = lbProducts.filter((p) => p.photos.length === 0).length
          const pendingUploads = pendingGeneralPhotos.length
          const hasContent = mediaCount + productPhotos + lbProducts.length > 0
          return (
            <div className="flex items-center gap-2 px-3 py-1.5 border-t border-[var(--color-border)] bg-[var(--color-bg)] text-[11px] overflow-x-auto ui-no-scrollbar whitespace-nowrap" aria-live="polite">
              <span className={`inline-flex items-center gap-1 font-semibold ${mediaCount + productPhotos > 0 ? 'text-emerald-700' : 'text-[var(--color-text-2)]'}`}>
                {mediaCount + productPhotos > 0 ? <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> : <Camera className="w-3.5 h-3.5" aria-hidden="true" />}
                {mediaCount + productPhotos} foto(s)
              </span>
              <span className="text-[var(--color-text-3)]" aria-hidden="true">·</span>
              <span className={`inline-flex items-center gap-1 font-semibold ${lbProducts.length > 0 ? 'text-emerald-700' : 'text-[var(--color-text-2)]'}`}>
                <Package className="w-3.5 h-3.5" aria-hidden="true" />
                {lbProducts.length} producto(s)
              </span>
              {productsWithoutPhotos > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold">
                  <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                  {productsWithoutPhotos} sin foto
                </span>
              )}
              {pendingUploads > 0 && (
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold ${stalledGeneralPhotos.length > 0 ? 'bg-red-100 text-red-700' : 'bg-blue-100 text-blue-700'}`}>
                  {stalledGeneralPhotos.length > 0
                    ? <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
                    : <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                  {stalledGeneralPhotos.length > 0 ? `${stalledGeneralPhotos.length} sin subir` : `Subiendo ${pendingUploads}`}
                </span>
              )}
              <span className="ml-auto pl-2 text-[var(--color-text-3)]">
                {!hasContent ? 'Empieza con una foto o escanea' : pendingUploads > 0 ? 'Espera a que suban' : 'Listo para completar'}
              </span>
            </div>
          )
        })()}
      </header>

      {/* Barra de acciones del modo selección (estilo WhatsApp) */}
      {selectMode && (
        <div className="flex-shrink-0 z-30 bg-[var(--color-primary)] text-white px-3 py-2 flex items-center gap-2 shadow-md">
          <button onClick={exitSelectMode} className="w-8 h-8 flex items-center justify-center" aria-label="Cerrar selección">
            <X className="w-5 h-5" />
          </button>
          <span className="flex-1 text-sm font-semibold">{selectedPhotos.size + selectedProducts.size} seleccionado(s)</span>
          <button
            onClick={() => {
              setSelectedPhotos(new Set((operation.photos ?? []).map((_, i) => i)))
              setSelectedProducts(new Set(lbProducts.map((p) => p.productCode)))
            }}
            className="text-xs font-medium px-2 py-1 rounded hover:bg-white/15" title="Seleccionar todo">
            Todo
          </button>
          {/* Enviar seleccionados (fotos + productos) — módulo reutilizable (elige chats) */}
          {trackingCode && (selectedPhotos.size > 0 || selectedProducts.size > 0) && (
            <WhatsAppSendButton
              target={{
                kind: 'mixed',
                trackingCode,
                photoIndices: Array.from(selectedPhotos).sort((a, b) => a - b),
                productCodes: Array.from(selectedProducts),
              }}
              onSent={exitSelectMode}
              onRequireSync={() => setShowWaSync(true)}
              title="Enviar seleccionados por WhatsApp"
              className="flex items-center gap-1 px-3 py-1.5 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-semibold"
            >
              Enviar
            </WhatsAppSendButton>
          )}
          {!isCompleted && (
            <button
              onClick={() => void deleteSelectedPhotos()}
              disabled={selectedPhotos.size === 0}
              className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-40"
              title="Eliminar fotos seleccionadas">
              <Trash2 className="w-5 h-5" />
            </button>
          )}
        </div>
      )}

      {!selectMode && pendingGeneralPhotos.length > 0 && (
        <div className={`mx-3 mt-2 flex-shrink-0 rounded-xl border px-3 py-2.5 shadow-sm ${
          stalledGeneralPhotos.length > 0
            ? 'border-red-200 bg-red-50 text-red-700'
            : 'border-amber-200 bg-amber-50 text-amber-800'
        }`}>
          <div className="flex items-start gap-2">
            {stalledGeneralPhotos.length > 0 ? (
              <WifiOff className="w-4 h-4 mt-0.5 flex-shrink-0" />
            ) : (
              <Wifi className="w-4 h-4 mt-0.5 flex-shrink-0" />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold">
                {stalledGeneralPhotos.length > 0
                  ? `${stalledGeneralPhotos.length} foto(s) quedaron sin enviar`
                  : `Sincronizando ${syncingGeneralPhotos} foto(s) del registro`}
              </p>
              <p className="mt-0.5 text-[11px] opacity-90">
                {stalledGeneralPhotos.length > 0
                  ? 'Puedes reintentar el envío desde aquí sin salir del registro.'
                  : 'Las fotos ya están guardadas en este dispositivo mientras terminan de subirse.'}
              </p>
            </div>
            {stalledGeneralPhotos.length > 0 && (
              <button
                type="button"
                onClick={() => void retryPendingPhotos()}
                className="flex-shrink-0 rounded-full bg-white px-3 py-1.5 text-[11px] font-semibold text-red-700 shadow-sm hover:bg-red-100"
              >
                Reintentar
              </button>
            )}
          </div>
        </div>
      )}

      {/* Chat body: en pantallas anchas el contenido queda centrado con un
          ancho cómodo (antes las fotos se estiraban a todo el ancho). El espacio
          extra abajo evita que el botón flotante "Escanear" tape el último producto. */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2 py-3 sm:px-5 sm:py-5 chat-surface">
      <div className="mx-auto w-full max-w-3xl space-y-4 pb-24">

        {/* Completed actions */}
        {isCompleted && (
          <div className="space-y-2">
            {operation.completedAt && (
              <div className="flex items-center justify-center gap-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl py-2">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Finalizado el {new Date(operation.completedAt).toLocaleString('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
              </div>
            )}
            {/* Datos a incluir en el mensaje de WhatsApp */}
            {features.sendWhatsapp && (
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-2)] mb-2">Datos a incluir en el mensaje</p>
              <div className="flex flex-wrap gap-1.5">
                {([
                  { key: 'tipo', label: 'Tipo' },
                  { key: 'placa', label: 'Placa/Detalle' },
                  { key: 'operador', label: 'Operador' },
                  { key: 'ruta', label: 'Origen / Destino' },
                  { key: 'fecha', label: 'Fecha y hora' },
                  { key: 'totales', label: 'Fotos y productos' },
                ] as const).map((f) => {
                  const on = headerFields.has(f.key)
                  return (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => toggleHeaderField(f.key)}
                      aria-pressed={on}
                      className={`px-3 min-h-[36px] rounded-full text-xs font-semibold border transition-colors flex items-center gap-1 ${on ? 'bg-[var(--color-wa)] border-[var(--color-wa)] text-white' : 'bg-[var(--color-surface)] border-[var(--color-border-strong)] text-[var(--color-text-2)]'}`}
                    >
                      {on && <CheckCircle2 className="w-3 h-3" />}{f.label}
                    </button>
                  )
                })}
              </div>
            </div>
            )}
            <div className="flex gap-2">
              <button onClick={() => void handleReopen()} disabled={uploading} className="flex-1 h-12 rounded-xl bg-[var(--color-surface)] text-[var(--color-text)] text-sm font-semibold flex items-center justify-center gap-1.5 border border-[var(--color-border-strong)] active:scale-[0.98] transition">
                <Edit3 className="w-4 h-4" aria-hidden="true" /> Editar
              </button>
              {features.sendWhatsapp && (
              <button onClick={() => void handleShareOperation()} disabled={uploading} className="flex-1 h-12 rounded-xl bg-[var(--color-wa)] hover:bg-[var(--color-wa-dark)] text-white text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 active:scale-[0.98] transition">
                <Send className="w-4 h-4" aria-hidden="true" /> WhatsApp
              </button>
              )}
              {features.emailAllowed && (
              <button onClick={handleShareEmail} disabled={uploading} className="flex-1 h-12 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 active:scale-[0.98] transition">
                <Mail className="w-4 h-4" aria-hidden="true" /> Correo
              </button>
              )}
            </div>
            {features.sendWhatsapp && (
            <button onClick={() => void openShareMatrix()} disabled={uploading}
              className="w-full h-11 rounded-xl border-2 border-[var(--color-wa)] text-[var(--color-wa)] bg-[var(--color-surface)] text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50">
              <Send className="w-4 h-4" aria-hidden="true" /> Enviar por partes a cada chat…
            </button>
            )}
          </div>
        )}

        {/* Feedback */}
        {feedback && (
          <div className={`mx-auto max-w-xl flex items-start gap-2 p-3 rounded-xl text-xs shadow-sm border ${
            feedback.startsWith('✓')
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : feedback.startsWith('⏳')
                ? 'bg-blue-50 text-blue-700 border-blue-200'
                : 'bg-red-50 text-red-700 border-red-200'
          }`}>
            {feedback.startsWith('✓')
              ? <CheckCircle2 className="w-3.5 h-3.5 mt-0.5" />
              : feedback.startsWith('⏳')
                ? <Loader2 className="w-3.5 h-3.5 mt-0.5 animate-spin" />
                : <AlertCircle className="w-3.5 h-3.5 mt-0.5" />}
            <span>{feedback}</span>
          </div>
        )}

        {/* Chat-style photos list */}
        {operation.photos.length > 0 && (
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-[var(--color-text-2)] uppercase tracking-wide">Fotos ({operation.photos.length})</h4>
              {!selectMode && operation.photos.length > 0 && (
                <button onClick={() => { setSelectMode(true); setSelectedPhotos(new Set()) }}
                  className="text-xs font-semibold text-[var(--color-primary)] flex items-center gap-1 px-3 min-h-[36px] rounded-full hover:bg-[var(--color-primary-bg)]"
                  title="Seleccionar mensajes">
                  <CheckCircle2 className="w-3 h-3" /> Seleccionar
                </button>
              )}
            </div>
            <div className="space-y-2 rounded-xl p-3">
              {(() => {
                // Agrupa fotos consecutivas con el mismo groupId (una misma tanda).
                // Cada entrada guarda el índice real en operation.photos para editar/borrar.
                type Item = { photo: typeof operation.photos[number]; idx: number }
                const groups: Item[][] = []
                operation.photos.forEach((photo, idx) => {
                  const prev = groups[groups.length - 1]
                  const gid = photo.groupId
                  if (gid && prev && prev[0].photo.groupId === gid) {
                    prev.push({ photo, idx })
                  } else {
                    groups.push([{ photo, idx }])
                  }
                })

                return groups.map((group, gi) => {
                  // Grupo de una sola foto → tarjeta individual (comportamiento previo).
                  if (group.length === 1) {
                    const { photo, idx: i } = group[0]
                    const attUrl = directUrl(photo) || (photo.driveUrl && /^https?:\/\//.test(photo.driveUrl) ? photo.driveUrl : null)
                    const sel = selectedPhotos.has(i)
                    return (
                      <div key={`s-${i}`} className={`flex justify-end items-center gap-2 ${selectMode ? 'cursor-pointer select-none' : ''}`}
                        onClick={selectMode ? () => toggleSelectPhoto(i) : undefined}
                        onPointerDown={!selectMode ? () => startLongPress(i) : undefined}
                        onPointerUp={cancelLongPress}
                        onPointerLeave={cancelLongPress}>
                        {selectMode && (
                          <span className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${sel ? 'bg-[var(--color-primary)] border-[var(--color-primary)]' : 'border-gray-300 bg-white'}`}>
                            {sel && <CheckCircle2 className="w-4 h-4 text-white" />}
                          </span>
                        )}
                        <div className={`max-w-[85%] chat-bubble-out rounded-2xl rounded-tr-md p-2 relative ${sel ? 'ring-2 ring-[var(--color-primary)]/40' : ''}`}>
                          {/* Audio: reproductor */}
                          {photo.mediaType === 'audio' ? (
                            <div className="flex items-center gap-2 mb-1.5">
                              <Mic className="w-4 h-4 text-rose-500 flex-shrink-0" />
                              {attUrl ? <audio src={attUrl} controls className="w-full h-8" /> : <span className="text-xs text-gray-500">Audio</span>}
                            </div>
                          ) : photo.mediaType === 'document' ? (
                            /* Documento: tarjeta de archivo */
                            <a href={attUrl ?? '#'} target="_blank" rel="noopener noreferrer"
                              className="flex items-center gap-2 mb-1.5 p-2 rounded-md bg-white border border-gray-200 hover:bg-gray-50">
                              <div className="w-9 h-9 rounded bg-blue-50 flex items-center justify-center flex-shrink-0">
                                <FileText className="w-4 h-4 text-blue-500" />
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-gray-800 truncate">{photo.fileName || photo.comment || 'Documento'}</p>
                                <p className="text-[9px] text-gray-400">Abrir documento</p>
                              </div>
                            </a>
                          ) : photoSrc(photo, 300) && (
                            <img
                              src={photoSrc(photo, 300)!}
                              alt={photo.stepName}
                              className="w-full rounded-md mb-1.5 max-h-48 object-cover"
                              loading="lazy"
                              onError={(e) => {
                                const img = e.target as HTMLImageElement
                                const fb = photo.fileId && !photo.fileId.includes('/') && !directUrl(photo)
                                  ? `https://drive.google.com/thumbnail?id=${photo.fileId}&sz=w300` : ''
                                if (fb && img.src !== fb) { img.src = fb } else { img.style.display = 'none' }
                              }}
                            />
                          )}
                          {editingPhotoIdx === i ? (
                            <div className="space-y-1.5 mt-1">
                              {/* Editar comentario */}
                              <div className="flex items-center gap-1">
                                <input type="text" value={editComment} onChange={(e) => setEditComment(e.target.value)}
                                  className="flex-1 text-xs px-2 py-1 border border-gray-300 rounded bg-white focus:outline-none"
                                  autoFocus placeholder="Comentario…"
                                  onKeyDown={(e) => { if (e.key === 'Enter') void handleEditComment(i); if (e.key === 'Escape') setEditingPhotoIdx(null) }} />
                                <button onClick={() => void handleEditComment(i)} className="text-emerald-600" title="Guardar comentario">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                              {/* Editar imagen (solo si la función del editor está activa) */}
                              {features.markerEditor && photo.mediaType !== 'audio' && photo.mediaType !== 'document' && (
                                <button
                                  onClick={() => { setEditingPhotoIdx(null); openPhotoReEdit(i) }}
                                  className="w-full flex items-center justify-center gap-1.5 py-1 rounded-lg border border-orange-200 bg-orange-50 text-orange-600 text-[11px] font-medium hover:bg-orange-100 transition-colors">
                                  <Edit3 className="w-3 h-3" /> Editar imagen
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-gray-800">{photo.comment || photo.stepName}</span>
                          )}
                          {photo.productCode && <span className="text-[9px] text-gray-400 block">📦 {photo.productCode}</span>}
                          <div className="flex items-center justify-end gap-1 mt-0.5">
                            <span className="text-[9px] text-gray-500">
                              {new Date(photo.timestamp).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}
                            </span>
                            {photo.fileId === 'pending' ? (
                              <span className="text-[9px] text-gray-400">🕐</span>
                            ) : (
                              <CheckCircle2 className="w-2.5 h-2.5 text-[var(--color-primary)]" />
                            )}
                          </div>
                          {!isCompleted && !selectMode && editingPhotoIdx !== i && (
                            <div className="absolute -top-2 -right-2 flex gap-1">
                              {/* Foto con imagen → bandeja (foto + mensaje). Nota/audio/documento → edición inline del comentario. */}
                              {photo.fileId !== 'note' && photo.mediaType !== 'audio' && photo.mediaType !== 'document' ? (
                                <button onClick={() => openEditInTray(i)}
                                  className="w-8 h-8 rounded-full bg-[var(--color-surface)] border border-[var(--color-border)] shadow flex items-center justify-center active:scale-95 transition"
                                  title="Editar (foto y mensaje)" aria-label="Editar foto y mensaje">
                                  <Pencil className="w-4 h-4 text-[var(--color-text-2)]" aria-hidden="true" />
                                </button>
                              ) : (
                                <button onClick={() => { setEditingPhotoIdx(i); setEditComment(photo.comment ?? '') }}
                                  className="w-8 h-8 rounded-full bg-[var(--color-surface)] border border-[var(--color-border)] shadow flex items-center justify-center active:scale-95 transition"
                                  title="Editar mensaje" aria-label="Editar mensaje">
                                  <Pencil className="w-4 h-4 text-[var(--color-text-2)]" aria-hidden="true" />
                                </button>
                              )}
                              <button onClick={() => void handleDeletePhoto(i)}
                                className="w-8 h-8 rounded-full bg-[var(--color-surface)] border border-[var(--color-border)] shadow flex items-center justify-center active:scale-95 transition"
                                title="Eliminar" aria-label="Eliminar">
                                <Trash2 className="w-4 h-4 text-red-500" aria-hidden="true" />
                              </button>
                            </div>
                          )}
                          {/* Botón Enviar individual (foto, audio, documento o nota de texto) */}
                          {photo.fileId !== 'pending' && !selectMode && trackingCode && (
                            <div className="flex justify-end mt-1">
                              <WhatsAppSendButton
                                target={{ kind: 'photo', trackingCode, photoIndex: i }}
                                onResult={setFeedback}
                                onRequireSync={() => setShowWaSync(true)}
                                title={photo.fileId === 'note' ? 'Enviar mensaje por WhatsApp' : 'Enviar por WhatsApp'}
                                className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--color-wa)]/10 text-[var(--color-wa)] text-[10px] font-semibold hover:bg-[var(--color-wa)]/20 transition-colors disabled:opacity-50"
                              >
                                Enviar
                              </WhatsAppSendButton>
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  }

                  // Grupo de varias fotos → tarjeta estilo producto con cuadrícula + acciones.
                  const first = group[0].photo
                  const groupComment = group.map((g) => (g.photo.comment ?? '').trim()).find(Boolean) ?? ''
                  const isEditingGroup = editingPhotoIdx === group[0].idx && group.length > 1
                  const groupIdxs = group.map((g) => g.idx)
                  const groupSel = groupIdxs.every((gx) => selectedPhotos.has(gx))
                  const toggleGroupSel = () => setSelectedPhotos((prev) => {
                    const n = new Set(prev)
                    const allSel = groupIdxs.every((gx) => n.has(gx))
                    groupIdxs.forEach((gx) => { allSel ? n.delete(gx) : n.add(gx) })
                    return n
                  })
                  return (
                    <div key={`g-${gi}`} className={`flex justify-end items-center gap-2 ${selectMode ? 'cursor-pointer select-none' : ''}`}
                      onClick={selectMode ? toggleGroupSel : undefined}
                      onPointerDown={!selectMode ? () => startLongPress(group[0].idx) : undefined}
                      onPointerUp={cancelLongPress}
                      onPointerLeave={cancelLongPress}>
                      {selectMode && (
                        <span className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${groupSel ? 'bg-[var(--color-primary)] border-[var(--color-primary)]' : 'border-gray-300 bg-white'}`}>
                          {groupSel && <CheckCircle2 className="w-4 h-4 text-white" />}
                        </span>
                      )}
                      <div className={`w-full max-w-[94%] chat-bubble-out rounded-2xl overflow-hidden transition-shadow ${groupSel ? 'ring-2 ring-[var(--color-primary)]/40' : ''}`}>
                        {/* Header de la tarjeta álbum */}
                        <div className="flex items-center justify-between px-3.5 pt-3 pb-2">
                          <div className="flex items-center gap-1.5">
                            <span className="flex items-center gap-1 rounded-full bg-[var(--color-primary-bg)] px-2.5 py-1 text-[10px] font-bold text-[var(--color-primary)] uppercase tracking-wide">
                              <ImageIcon className="w-3 h-3" /> {group.length} fotos
                            </span>
                          </div>
                          <span className="text-[9px] text-gray-400">
                            {new Date(first.timestamp).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>

                        {/* Cuadrícula de fotos */}
                        <div className={`grid gap-1.5 px-3 ${group.length === 2 ? 'grid-cols-2' : group.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
                          {group.map(({ photo: ph, idx: phIdx }) => (
                            <div key={phIdx} className="relative aspect-square rounded-xl overflow-hidden bg-gray-200 ring-1 ring-black/5">
                              {photoSrc(ph, 300) ? (
                                <img src={photoSrc(ph, 300)!} className="w-full h-full object-cover" loading="lazy"
                                  onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }} />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center text-gray-400 text-[10px]">🕐</div>
                              )}
                              {!isCompleted && !selectMode && (
                                <div className="absolute top-1 right-1 flex gap-1">
                                  {features.markerEditor && ph.mediaType !== 'audio' && ph.mediaType !== 'document' && (
                                    <button onClick={() => openPhotoReEdit(phIdx)}
                                      className="w-8 h-8 rounded-full bg-black/65 flex items-center justify-center active:scale-95 transition"
                                      title="Editar imagen" aria-label="Editar imagen">
                                      <Edit3 className="w-4 h-4 text-orange-300" aria-hidden="true" />
                                    </button>
                                  )}
                                  <button onClick={() => void handleDeletePhoto(phIdx)}
                                    className="w-8 h-8 rounded-full bg-black/65 flex items-center justify-center active:scale-95 transition"
                                    title="Eliminar foto" aria-label="Eliminar foto">
                                    <X className="w-4 h-4 text-white" aria-hidden="true" />
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>

                        {/* Comentario / edición */}
                        <div className="px-3 pt-2 pb-1">
                          {isEditingGroup ? (
                            <div className="flex items-center gap-1">
                              <input type="text" value={editComment} onChange={(e) => setEditComment(e.target.value)}
                                className="flex-1 text-xs px-2 py-1 border border-gray-300 rounded bg-white focus:outline-none"
                                autoFocus
                                onKeyDown={(e) => { if (e.key === 'Enter') void handleEditComment(group[0].idx); if (e.key === 'Escape') setEditingPhotoIdx(null) }} />
                              <button onClick={() => void handleEditComment(group[0].idx)} className="text-emerald-600">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-gray-700">{groupComment}</span>
                          )}
                        </div>

                        {/* Barra de acciones (oculta en modo selección) */}
                        {!selectMode && (
                          <div className="flex items-center gap-1 px-2.5 pb-2.5 pt-2 border-t border-gray-100">
                            {!isCompleted && (
                              <button
                                onClick={() => { setEditingPhotoIdx(group[0].idx); setEditComment(groupComment) }}
                                className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-200 bg-white text-gray-600 text-[11px] font-medium hover:bg-gray-50">
                                <Pencil className="w-3 h-3" /> Editar
                              </button>
                            )}
                            {trackingCode && (
                              <WhatsAppSendButton
                                target={{ kind: 'album', trackingCode, photoIndices: group.map((g) => g.idx) }}
                                onResult={setFeedback}
                                onRequireSync={() => setShowWaSync(true)}
                                className="ml-auto flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--color-wa)] text-white text-[11px] font-semibold hover:bg-[var(--color-wa-dark)] disabled:opacity-50"
                              >
                                Enviar
                              </WhatsAppSendButton>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })
              })()}
            </div>
          </section>
        )}

        {/* Fotos locales del registro aún no reemplazadas por una URL remota lista. */}
        {visibleGeneralPhotos.length > 0 && (
          <div className="space-y-2">
            {visibleGeneralPhotos.map((photo) => {
              const stalled = !photo.uploaded && (photo.uploadAttempts ?? 0) >= 6
              const processing = photo.uploaded
              return (
              <div key={photo.id} className="flex justify-end">
                <div className="max-w-[85%] bg-[var(--color-primary-bg)] border border-[var(--color-primary)]/20 rounded-lg rounded-tr-none p-2 shadow-sm relative">
                  <img src={photo.dataUrl} alt="Pendiente" className="w-full rounded-md mb-1.5 max-h-48 object-cover" />
                  {photo.comment && <span className="text-xs text-gray-800 block">{photo.comment}</span>}
                  <div className="flex items-center justify-end gap-1 mt-0.5">
                    <span className="text-[9px] text-gray-500">
                      {new Date(photo.timestamp).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    {processing ? (
                      <span className="text-[10px] text-amber-500">Procesando…</span>
                    ) : stalled ? (
                      <span className="text-[10px] text-red-500">Sin enviar</span>
                    ) : (
                      <span className="text-[10px] text-gray-400">🕐</span>
                    )}
                  </div>
                </div>
              </div>
            )})}
          </div>
        )}

        {/* ── Productos (agrupados por catálogo: Línea Blanca vs. otros) ── */}
        {!isCompleted && lbProducts.length > 0 && (
          <section className="space-y-3">
            {(() => {
              const lbGroup = lbProducts.filter((p) => p.isLineaBlanca)
              const otherGroup = lbProducts.filter((p) => !p.isLineaBlanca)
              const groups: Array<{ title: string; products: typeof lbProducts }> = []
              if (lbGroup.length) groups.push({ title: 'Línea Blanca', products: lbGroup })
              if (otherGroup.length) groups.push({ title: 'Productos', products: otherGroup })
              return groups.map((group) => (
                <div key={group.title} className="space-y-2">
                  <h4 className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide px-1">
                    {group.title} ({group.products.length})
                  </h4>
                  {/* Product list — WhatsApp style */}
                  {group.products.map((product) => {
              const isActive = activeLbProduct === product.productCode
              // Fotos de ESTE producto que están en el cache local y aún no suben.
              const pendingLocal = localPhotos.filter((p) => p.productCode === product.productCode)
              const photos = product.photos ?? []
              const readyServerPhotos = photos.filter((ph) => !isServerPhotoWaitingForLocalPreview(ph))
              const maxShow = 4
              const extraCount = readyServerPhotos.length > maxShow ? readyServerPhotos.length - maxShow + 1 : 0
              const visiblePhotos = extraCount > 0 ? readyServerPhotos.slice(0, maxShow - 1) : readyServerPhotos.slice(0, maxShow)
              const lastVisiblePhoto = extraCount > 0 ? readyServerPhotos[maxShow - 1] : null
              const desc = product.labelData?.descripcion ?? ''
              const createdTime = product.createdAt ? new Date(product.createdAt).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' }) : ''

              const prodSel = selectedProducts.has(product.productCode)
              return (
                <div key={product.productCode} className={`flex justify-end items-center gap-2 ${selectMode ? 'cursor-pointer select-none' : ''}`}
                  onClick={selectMode ? () => toggleSelectProduct(product.productCode) : undefined}
                  onPointerDown={!selectMode ? () => startLongPressProduct(product.productCode) : undefined}
                  onPointerUp={cancelLongPress}
                  onPointerLeave={cancelLongPress}>
                  {selectMode && (
                    <span className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${prodSel ? 'bg-[var(--color-primary)] border-[var(--color-primary)]' : 'border-gray-300 bg-white'}`}>
                      {prodSel && <CheckCircle2 className="w-4 h-4 text-white" />}
                    </span>
                  )}
                  <div className={`w-[94%] sm:w-[88%] chat-bubble-out rounded-2xl rounded-tr-md overflow-hidden relative min-w-0 ${prodSel ? 'ring-2 ring-[var(--color-primary)]/40' : ''} ${selectMode ? 'pointer-events-none' : ''}`}>
                    {/* Photo grid */}
                    {/* Fotos tomadas pendientes de subir (storage temporal → GitHub).
                        Si una foto agotó sus reintentos, se marca "sin enviar" con
                        opción de reintentar, en vez de un spinner infinito. */}
                    {pendingLocal.length > 0 && (
                      <div className={`w-full grid gap-0.5 p-0.5 ${pendingLocal.length === 1 ? 'grid-cols-1' : 'grid-cols-2 sm:grid-cols-4'}`}>
                        {pendingLocal.map((ph) => {
                          const stalled = !ph.uploaded && (ph.uploadAttempts ?? 0) >= 6
                          const processing = ph.uploaded
                          return (
                            <div key={ph.id} className={`${pendingLocal.length === 1 ? 'aspect-[4/3] max-h-72' : 'aspect-square'} bg-gray-200 rounded overflow-hidden relative`}>
                              <img src={ph.dataUrl} className="w-full h-full object-cover" />
                              <div className={`absolute inset-0 flex items-center justify-center ${stalled ? 'bg-red-900/50' : 'bg-black/35'}`}>
                                {stalled
                                  ? <AlertCircle className="w-5 h-5 text-white" />
                                  : <Loader2 className={`w-5 h-5 text-white ${processing ? '' : 'animate-spin'}`} />}
                              </div>
                              <span className={`absolute bottom-1 left-1 text-[9px] px-1.5 py-0.5 rounded-full text-white ${stalled ? 'bg-red-600' : processing ? 'bg-amber-500' : 'bg-black/60'}`}>
                                {stalled ? 'Sin enviar' : processing ? 'Procesando…' : 'Subiendo…'}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    )}
                    {pendingLocal.some((p) => !p.uploaded && (p.uploadAttempts ?? 0) >= 6) && (
                      <button type="button" onClick={() => void retryPendingPhotos()}
                        className="w-full mt-0.5 py-1.5 rounded-lg bg-red-50 text-red-600 text-[11px] font-semibold flex items-center justify-center gap-1.5 hover:bg-red-100 transition-colors">
                        <RefreshCw className="w-3.5 h-3.5" /> Reintentar envío de fotos
                      </button>
                    )}

                    {readyServerPhotos.length > 0 && (
                      <button type="button" onClick={() => setActiveLbProduct(isActive ? null : product.productCode)}
                        className={`w-full grid gap-0.5 p-0.5 ${readyServerPhotos.length === 1 ? 'grid-cols-1' : 'grid-cols-2 sm:grid-cols-4'}`}>
                        {visiblePhotos.map((ph, idx) => (
                          <div key={idx} className={`${readyServerPhotos.length === 1 ? 'aspect-[4/3] max-h-72' : 'aspect-square'} bg-gray-200 rounded overflow-hidden relative`}>
                            {photoSrc(ph, 400) ? (
                              <img src={photoSrc(ph, 400)!}
                                className="w-full h-full object-cover" loading="lazy"
                                onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }} />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-gray-400">
                                <Camera className="w-6 h-6" />
                              </div>
                            )}
                          </div>
                        ))}
                        {lastVisiblePhoto && (
                          <div className="aspect-square bg-gray-200 rounded overflow-hidden relative">
                            {photoSrc(lastVisiblePhoto, 400) ? (
                              <img src={photoSrc(lastVisiblePhoto, 400)!}
                                className="w-full h-full object-cover opacity-60" loading="lazy"
                                onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }} />
                            ) : null}
                            <div className="absolute inset-0 bg-gray-700 flex items-center justify-center">
                              <span className="text-white text-2xl font-bold">+{extraCount}</span>
                            </div>
                          </div>
                        )}
                      </button>
                    )}

                    {/* Text content */}
                    <div className="px-2.5 py-1.5">
                      {/* Product name — tap to expand/collapse (agregar fotos) */}
                      <button onClick={() => setActiveLbProduct(isActive ? null : product.productCode)}
                        className="text-left w-full">
                        <span className="text-[13px] sm:text-sm font-bold text-[var(--color-primary)] break-words">{product.productCode}</span>
                        {desc && editingProductDesc !== product.productCode && (
                          <span className="text-[12.5px] sm:text-[13px] text-gray-800 block break-words">{desc}</span>
                        )}
                      </button>
                      {/* Edición inline de la descripción/comentario del producto */}
                      {editingProductDesc === product.productCode ? (
                        <div className="flex items-center gap-1 mt-1">
                          <input
                            type="text"
                            value={productDescValue}
                            onChange={(e) => setProductDescValue(e.target.value)}
                            placeholder="Descripción / comentario…"
                            className="flex-1 text-xs px-2 py-1.5 border border-[var(--color-primary)]/40 rounded bg-white focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleSaveProductDesc(product.productCode)
                              if (e.key === 'Escape') setEditingProductDesc(null)
                            }}
                          />
                          <button onClick={() => void handleSaveProductDesc(product.productCode)} className="text-emerald-600 flex-shrink-0">
                            <CheckCircle2 className="w-4 h-4" />
                          </button>
                          <button onClick={() => setEditingProductDesc(null)} className="text-gray-400 flex-shrink-0">
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      ) : null}
                      {/* Time + status + toggle para agregar fotos */}
                      <div className="flex items-center justify-between gap-1 mt-0.5">
                        <button onClick={() => setActiveLbProduct(isActive ? null : product.productCode)}
                          className="text-[10px] font-medium text-[var(--color-primary)] flex items-center gap-1">
                          <Camera className="w-3 h-3" />
                          {photos.length + pendingLocal.length === 0
                            ? 'Agregar fotos'
                            : isActive ? 'Ocultar' : `${readyServerPhotos.length + pendingLocal.length} foto(s)${pendingLocal.length ? ` (${pendingLocal.length} pendientes)` : ''}`}
                        </button>
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-gray-500">{createdTime}</span>
                          {photos.some((p) => p.fileId === 'pending') ? (
                            <span className="text-[10px] text-gray-400">🕐</span>
                          ) : photos.length > 0 ? (
                            <CheckCircle2 className="w-3 h-3 text-[var(--color-primary)]" />
                          ) : null}
                        </div>
                      </div>
                    </div>

                    {/* Action buttons — barra inferior visible (reubicada desde el flotante top-right) */}
                    {/* En pantallas angostas los botones bajan de línea en vez de salirse */}
                    <div className="flex items-center flex-wrap gap-x-1 gap-y-1.5 px-2.5 pb-2 pt-1.5 border-t border-gray-200/70">
                      <button onClick={() => { setRenamingProduct(product.productCode); setRenameValue(product.productCode) }}
                        title="Editar nombre"
                        className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium text-gray-600 hover:bg-gray-100">
                        <Pencil className="w-3.5 h-3.5" /> Editar
                      </button>
                      {/* Enviar ESTE producto por WhatsApp (elige el/los chats) */}
                      {trackingCode && (
                        <WhatsAppSendButton
                          target={{ kind: 'product', trackingCode, productCode: product.productCode }}
                          onResult={setFeedback}
                          onRequireSync={() => setShowWaSync(true)}
                          title="Enviar este producto por WhatsApp"
                          className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium text-white bg-[var(--color-wa)] hover:bg-[#0f7a6e] disabled:opacity-50"
                        >
                          Enviar
                        </WhatsAppSendButton>
                      )}
                      <button onClick={async () => {
                        if (!confirm(`¿Quitar "${product.productCode}"?`)) return
                        try {
                          if (product.linkedTo && product.linkedTo.length > 0) {
                            await handleUnlinkProduct(product.productCode, product.linkedTo[0])
                          } else {
                            await apiRequest(`/operations/${trackingCode}/linea-blanca/${encodeURIComponent(product.productCode)}`, { method: 'DELETE' })
                            setFeedback('✓ Producto eliminado')
                            if (activeLbProduct === product.productCode) setActiveLbProduct(null)
                            await loadOperation()
                          }
                        } catch (err) { setFeedback(err instanceof Error ? err.message : 'Error') }
                      }} title="Quitar producto"
                        className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium text-red-500 hover:bg-red-50">
                        <Trash2 className="w-3.5 h-3.5" /> Quitar
                      </button>
                      {/* Ver/editar/eliminar los comentarios de las fotos (estilo IG) */}
                      <button onClick={() => { setCommentsProduct(product.productCode); setProdCommentEditIdx(null); setProdCommentDraft('') }}
                        title="Ver comentarios de las fotos"
                        className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium text-sky-600 hover:bg-sky-50 ml-auto">
                        <MessageCircle className="w-3.5 h-3.5" /> Comentarios
                        {product.photos.some((ph) => (ph.comment ?? '').trim()) && (
                          <span className="min-w-[14px] h-[14px] px-1 rounded-full bg-sky-500 text-white text-[8px] font-bold flex items-center justify-center">
                            {product.photos.filter((ph) => (ph.comment ?? '').trim()).length}
                          </span>
                        )}
                      </button>
                      {/* Recibido con cantidad (compartido por empresa) */}
                      <ReceivedQty
                        info={receivedMap.get(receivedKey(product.productCode, receivedSheetId))}
                        onChange={(delta) => void changeReceived(product.productCode, delta)}
                      />
                    </div>

                    {/* Expanded: photo list + add photo */}
                    {isActive && (
                      <div className="px-2.5 pb-2 space-y-2 border-t border-gray-200">
                        {/* Individual photos with delete */}
                        {photos.some((ph) => !isServerPhotoWaitingForLocalPreview(ph)) && (
                          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1 pt-2">
                            {photos.map((ph, phIdx) => {
                              if (isServerPhotoWaitingForLocalPreview(ph)) return null
                              return (
                              <div key={phIdx} className="relative aspect-square rounded overflow-hidden bg-gray-200">
                                {photoSrc(ph, 200) ? (
                                  <img src={photoSrc(ph, 200)!}
                                    className="w-full h-full object-cover" loading="lazy"
                                    onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }} />
                                ) : (
                                  <div className="w-full h-full flex items-center justify-center text-gray-400 text-[9px]">🕐</div>
                                )}
                                <button onClick={async () => {
                                  try {
                                    await apiRequest(`/operations/${trackingCode}/linea-blanca/${encodeURIComponent(product.productCode)}/photo/${phIdx}`, { method: 'DELETE' })
                                    await loadOperation()
                                  } catch { /* silent */ }
                                }} className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-gray-700 flex items-center justify-center">
                                  <X className="w-2.5 h-2.5 text-white" />
                                </button>
                              </div>
                            )})}
                          </div>
                        )}
                        {/* Add photo buttons */}
                        <div className="flex items-center gap-2 pt-1">
                          <button type="button" disabled={uploading}
                            onClick={() => {
                              setActiveLbProduct(product.productCode)
                              if (preferNativeMobileCamera) {
                                openNativeCamera(product.productCode)
                              } else {
                                setLbCameraOpen(true)
                              }
                            }}
                            className="flex-1 py-2 rounded-lg bg-[var(--color-primary)] text-white text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50">
                            <Camera className="w-3.5 h-3.5" /> Foto
                          </button>
                          <label
                            onClick={() => setActiveLbProduct(product.productCode)}
                            className="flex-1 py-2 rounded-lg border border-[#075e54] text-[var(--color-primary)] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer">
                            📁 Galería
                            <input ref={lbFileInputRef} type="file" accept="image/*" multiple className="hidden"
                              disabled={uploading} onChange={(e) => void handleNativeCapture(e, true)} />
                          </label>
                          <button onClick={() => { setLinkProductCode(product.productCode); void searchForLink('') }}
                            className="px-3 py-2 rounded-lg bg-blue-50 text-blue-600 text-xs font-medium">
                            🔗
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )
                  })}
                </div>
              ))
            })()}
          </section>
        )}

        {/* Completed products section — agrupados por catálogo */}
        {isCompleted && lbProducts.length > 0 && (
          <section className="space-y-3">
            {(() => {
              const lbGroup = lbProducts.filter((p) => p.isLineaBlanca)
              const otherGroup = lbProducts.filter((p) => !p.isLineaBlanca)
              const groups: Array<{ title: string; products: typeof lbProducts }> = []
              if (lbGroup.length) groups.push({ title: 'Línea Blanca', products: lbGroup })
              if (otherGroup.length) groups.push({ title: 'Productos', products: otherGroup })
              return groups.map((group) => (
                <div key={group.title} className="space-y-2">
                  <h4 className="text-xs font-semibold text-[var(--color-text-3)] uppercase">{group.title} ({group.products.length})</h4>
                  {group.products.map((p) => {
                    return (
                <div key={p.productCode} className="p-3 bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] space-y-2">
                  {/* Header */}
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                    <span className="text-sm font-semibold flex-1">{p.productCode}</span>
                    {p.isLineaBlanca && <span className="text-[9px] px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 font-medium">L.B</span>}
                    {p.linkedTo && p.linkedTo.length > 0 && <span className="text-[9px] text-blue-500 font-medium">🔗{p.linkedTo.length}</span>}
                    <span className="text-[10px] text-[var(--color-text-3)]">{p.photos.length} fotos</span>
                  </div>

                  {/* Label data (editable display) */}
                  {p.labelData && Object.values(p.labelData).some(Boolean) && (
                    <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 px-2 py-1.5 rounded bg-gray-50 border border-gray-100 text-[10px] text-gray-600">
                      {p.labelData.sku && <p><span className="font-medium">SKU:</span> {p.labelData.sku}</p>}
                      {p.labelData.poNumber && <p><span className="font-medium">PO:</span> {p.labelData.poNumber}</p>}
                      {p.labelData.np && <p><span className="font-medium">NP:</span> {p.labelData.np}</p>}
                      {p.labelData.sscc && <p><span className="font-medium">SSCC:</span> {p.labelData.sscc}</p>}
                      {p.labelData.descripcion && <p className="col-span-2"><span className="font-medium">DESC:</span> {p.labelData.descripcion}</p>}
                      {p.labelData.destinatario && <p className="col-span-2"><span className="font-medium">Dest:</span> {p.labelData.destinatario}</p>}
                      {p.labelData.transportadora && <p><span className="font-medium">Transp:</span> {p.labelData.transportadora}</p>}
                    </div>
                  )}

                  {/* Add photo buttons — disponible aunque la operación esté completada */}
                  <div className="flex items-center gap-2 pt-1">
                    <button type="button" disabled={uploading}
                      onClick={() => {
                        setActiveLbProduct(p.productCode)
                        if (preferNativeMobileCamera) {
                          openNativeCamera(p.productCode)
                        } else {
                          setLbCameraOpen(true)
                        }
                      }}
                      className="flex-1 py-1.5 rounded-lg bg-[var(--color-primary)] text-white text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50">
                      <Camera className="w-3.5 h-3.5" /> Foto
                    </button>
                    <label onClick={() => setActiveLbProduct(p.productCode)}
                      className="flex-1 py-1.5 rounded-lg border border-[var(--color-primary)] text-[var(--color-primary)] text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer">
                      📁 Galería
                      <input type="file" accept="image/*" multiple className="hidden"
                        disabled={uploading} onChange={(e) => void handleNativeCapture(e, true, p.productCode)} />
                    </label>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-1 pt-1 flex-wrap">
                    {/* Rename */}
                    <button onClick={() => { setRenamingProduct(p.productCode); setRenameValue(p.productCode) }}
                      className="px-2 py-1 rounded text-[10px] text-gray-500 hover:text-[var(--color-primary)] hover:bg-gray-100 flex items-center gap-1">
                      <Pencil className="w-3 h-3" /> Editar nombre
                    </button>
                    {/* Comentarios de las fotos (estilo IG) */}
                    <button onClick={() => { setCommentsProduct(p.productCode); setProdCommentEditIdx(null); setProdCommentDraft('') }}
                      className="px-2 py-1 rounded text-[10px] text-sky-600 hover:text-sky-700 hover:bg-sky-50 flex items-center gap-1">
                      <MessageCircle className="w-3 h-3" /> Comentarios
                      {p.photos.some((ph) => (ph.comment ?? '').trim()) && (
                        <span className="min-w-[14px] h-[14px] px-1 rounded-full bg-sky-500 text-white text-[8px] font-bold flex items-center justify-center">
                          {p.photos.filter((ph) => (ph.comment ?? '').trim()).length}
                        </span>
                      )}
                    </button>
                    {/* Link */}
                    <button onClick={() => { setLinkProductCode(p.productCode); void searchForLink('') }}
                      className="px-2 py-1 rounded text-[10px] text-blue-500 hover:text-blue-700 hover:bg-blue-50 flex items-center gap-1">
                      <Link2 className="w-3 h-3" /> Vincular
                    </button>
                    {/* Unlink */}
                    {p.linkedTo && p.linkedTo.length > 0 && (
                      <button onClick={() => {
                        if (confirm(`¿Desvincular y quitar "${p.productCode}" de este registro?`))
                          void handleUnlinkProduct(p.productCode, p.linkedTo![0])
                      }} className="px-2 py-1 rounded text-[10px] text-orange-500 hover:text-orange-700 hover:bg-orange-50 flex items-center gap-1">
                        <X className="w-3 h-3" /> Desvincular
                      </button>
                    )}
                    {/* Recibido con cantidad (compartido por empresa) */}
                    <ReceivedQty
                      info={receivedMap.get(receivedKey(p.productCode, receivedSheetId))}
                      onChange={(delta) => void changeReceived(p.productCode, delta)}
                    />
                  </div>
                </div>
              )
            })}
            </div>
          ))
        })()}
      </section>
    )}

      </div>
      </div>

      {/* Bottom input bar — sticky al fondo para que siga visible en móvil */}
      {!isCompleted && (
        <div ref={bottomBarRef} className="ui-action-bar relative flex-shrink-0 sticky bottom-0 z-20 bg-[var(--color-surface)] px-2 pt-2 border-t border-[var(--color-border)] shadow-[0_-6px_16px_-8px_rgba(15,23,42,0.18)]">
          {/* Menú "+" estilo WhatsApp */}
          <ModalSurface
            open={showPlusMenu}
            onClose={() => setShowPlusMenu(false)}
            size="sm"
            title="Agregar al registro"
            titleId="wizard-plus-menu-title"
          >
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-y-5 gap-x-2 pt-1 pb-4">
              {plusMenuItems.map((item) => (
                <button
                  key={item.id}
                  onClick={item.onClick}
                  className="flex flex-col items-center gap-2 group rounded-2xl py-2 hover:bg-[var(--color-bg)] active:bg-[var(--color-border)] transition-colors"
                >
                  <div
                    style={{ backgroundImage: item.color }}
                    className="w-14 h-14 rounded-2xl flex items-center justify-center text-white shadow-[0_12px_24px_-12px_rgba(15,23,42,0.45)] group-active:scale-95 transition-transform"
                  >
                    <item.icon className="w-6 h-6" />
                  </div>
                  <span className="text-xs text-[var(--color-text)] font-semibold text-center leading-tight">
                    {item.label}
                  </span>
                </button>
              ))}
              {/* Input oculto para documentos, si la función está activa */}
              {features.whatsappDocument && (
                <input
                  type="file"
                  id="plus-menu-doc-input"
                  className="hidden"
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv"
                  onChange={(e) => {
                    setShowPlusMenu(false)
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void attachToRecord('document', f)
                  }}
                />
              )}
            </div>
          </ModalSurface>

          {/* Templates panel */}
          {showTemplates && (
            <div className="ui-scroll mb-2 p-2 bg-[var(--color-bg)] rounded-xl max-h-40 overflow-y-auto space-y-1 border border-[var(--color-border)]">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[11px] text-[var(--color-text-2)] uppercase font-semibold tracking-wide">Textos guardados</span>
                <button onClick={() => setShowTemplates(false)} aria-label="Cerrar textos guardados" className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--color-text-3)] hover:bg-[var(--color-border)]"><X className="w-4 h-4" aria-hidden="true" /></button>
              </div>
              {templates.length === 0 ? (
                <span className="text-[10px] text-gray-400">Escribe un texto y se guardará automáticamente</span>
              ) : (
                templates.map((tpl) => (
                  <div key={tpl.id} className="flex items-center gap-1">
                    <button onClick={() => { setChatMessage(tpl.text); setShowTemplates(false) }}
                      className="flex-1 text-left px-3 min-h-[40px] rounded-lg bg-[var(--color-surface)] border border-[var(--color-border)] text-[13px] text-[var(--color-text)] truncate hover:border-[var(--color-primary)]">
                      {tpl.text}
                    </button>
                    <button onClick={() => { deleteTemplate(tpl.id); setTemplates(getFrequentTemplates()) }}
                      aria-label="Borrar texto guardado"
                      className="w-10 h-10 rounded-lg flex items-center justify-center text-[var(--color-text-3)] hover:text-red-500 hover:bg-red-50">
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
          <div className="flex items-end gap-2">
            {/* + button with menu */}
            <button onClick={() => setShowPlusMenu(!showPlusMenu)} aria-label="Más opciones" aria-expanded={showPlusMenu}
              className="w-11 h-11 rounded-full bg-[var(--color-bg)] hover:bg-[var(--color-border)] flex items-center justify-center flex-shrink-0 transition-colors">
              <Plus className={`w-6 h-6 text-[var(--color-text-2)] transition-transform ${showPlusMenu ? 'rotate-45' : ''}`} aria-hidden="true" />
            </button>
            {/* Message input */}
            <div className="flex-1 min-w-0 flex items-center bg-[var(--color-bg)] border border-[var(--color-border)] focus-within:border-[var(--color-primary)] rounded-3xl pl-1 pr-3 min-h-[44px] transition-colors">
              <button onClick={() => setShowTemplates(!showTemplates)} aria-label="Textos guardados" title="Textos guardados"
                className="w-9 h-9 rounded-full text-[var(--color-text-3)] hover:text-[var(--color-primary)] flex items-center justify-center flex-shrink-0">
                <Package className="w-[18px] h-[18px]" aria-hidden="true" />
              </button>
              <textarea
                value={chatMessage}
                onChange={(e) => { setChatMessage(e.target.value); e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 100) + 'px' }}
                onBlur={() => { if (chatMessage.trim().length > 3) { saveTemplate(chatMessage.trim()); setTemplates(getFrequentTemplates()) } }}
                onPaste={(e) => {
                  // Al pegar imagen(es) se abren en la bandeja de revisión: ahí se
                  // puede escribir un comentario, agregar más fotos y enviar.
                  // Las imágenes pegadas se estampan con fecha/hora/ubicación.
                  const items = Array.from(e.clipboardData?.items ?? [])
                  const imageFiles = items
                    .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
                    .map((it) => it.getAsFile())
                    .filter((f): f is File => !!f)
                  if (imageFiles.length === 0) return
                  e.preventDefault()
                  // Si ya había texto en el input, pásalo como comentario de la bandeja.
                  const pending = chatMessage.trim()
                  if (pending) { setTrayMessage((prev) => (prev ? prev : pending)); setChatMessage('') }
                  void addImageFilesToTray(imageFiles)
                }}
                placeholder="Escribe una nota…"
                aria-label="Nota del registro"
                rows={1}
                className="flex-1 min-w-0 bg-transparent text-[var(--color-text)] text-[15px] py-2.5 placeholder:text-[var(--color-text-3)] resize-none outline-none max-h-[100px] focus-visible:outline-none"
                style={{ height: 'auto' }}
              />
            </div>
            {/* Send note button (only text) — appears when there's text */}
            {chatMessage.trim() && (
              <button onClick={() => void handleSendNote()}
                className="w-11 h-11 rounded-full bg-emerald-600 hover:bg-emerald-700 active:scale-95 transition flex items-center justify-center flex-shrink-0"
                aria-label="Guardar nota">
                <Send className="w-5 h-5 text-white" aria-hidden="true" />
              </button>
            )}
            {/* Cámara: en móvil usa la cámara nativa del celular y vuelve a la
                bandeja de revisión; en escritorio se conserva la cámara embebida. */}
            <button
              type="button"
              onClick={() => {
                setChatMessage('')
                if (preferNativeMobileCamera) {
                  openNativeCamera(null)
                } else {
                  setShowCamera(true)
                }
              }}
              className="w-12 h-12 rounded-full bg-[var(--color-primary)] hover:bg-[var(--color-primary-dark)] active:scale-95 transition shadow-md shadow-blue-900/20 flex items-center justify-center cursor-pointer flex-shrink-0"
              aria-label="Tomar foto">
              <Camera className="w-6 h-6 text-white" aria-hidden="true" />
            </button>
            {/* Input oculto: cámara nativa (respaldo, aún usado por el menú "+"). */}
            <input ref={nativeCameraRef} type="file" accept="image/*" capture="environment" className="hidden"
              onChange={(e) => void handleNativeCameraShot(e)} />
            {/* Galería del menú "+": selecciona varias imágenes y las lleva a la
                bandeja de revisión (comentario por foto antes de enviar). */}
            <input ref={trayGalleryRef} type="file" accept="image/*" multiple className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? [])
                e.target.value = ''
                void addImageFilesToTray(files)
              }} />
          </div>
          {/* Quick actions: Escanear + Guardar/Completar */}
          <div className="flex items-center justify-stretch mt-2 gap-2">
            <button onClick={() => setShowScanner(true)}
              className={`${operation.photos.length > 0 || lbProducts.length > 0 ? 'flex-1' : 'w-full'} h-12 rounded-xl border-2 border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)] text-[15px] font-semibold flex items-center justify-center gap-2 hover:bg-[var(--color-bg)] active:scale-[0.98] transition`}>
              <QrCode className="w-5 h-5" aria-hidden="true" /> Escanear
            </button>
            {(operation.photos.length > 0 || lbProducts.length > 0) && (
              <button onClick={() => void handleFinalize()} disabled={uploading} aria-busy={uploading || undefined}
                className="flex-[1.4] h-12 rounded-xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-dark)] text-white text-[15px] font-semibold flex items-center justify-center gap-2 shadow-md shadow-blue-900/20 disabled:opacity-60 active:scale-[0.98] transition">
                {uploading ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="w-5 h-5" aria-hidden="true" />}
                <span>{wasCompleted ? 'Guardar' : 'Completar'}</span>
                <span className="text-xs font-bold bg-white/20 rounded-full px-2 py-0.5">
                  {operation.photos.length + lbProducts.reduce((s, p) => s + p.photos.length, 0)} fotos
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Grabador de audio (estilo WhatsApp) */}
      <AudioRecorder
        open={showAudioRecorder}
        onClose={() => setShowAudioRecorder(false)}
        sending={sendingAttachment}
        onSend={(file) => {
          setShowAudioRecorder(false)
          void attachToRecord('audio', file)
        }}
      />

      {/* Selector de catálogo de productos */}
      <CatalogPicker
        open={showCatalogPicker}
        onClose={() => setShowCatalogPicker(false)}
        existingCodes={lbProducts.map((p) => p.productCode)}
        onSelect={(code, descripcion) => {
          setShowCatalogPicker(false)
          void handleAddFromCatalog(code, descripcion)
        }}
      />

      {/* Registrar actividad modal */}
      {showActivityModal && (
        <div className="ui-overlay fixed inset-0 z-[90] bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div role="dialog" aria-modal="true" className="ui-sheet ui-scroll w-full sm:max-w-sm bg-[var(--color-surface)] rounded-t-2xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl max-h-[92dvh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Activity className="w-5 h-5 text-indigo-600" />
                <h3 className="text-sm font-bold text-gray-800">Registrar actividad</h3>
              </div>
              <button onClick={() => { setShowActivityModal(false); setActivityText('') }} className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center">
                <X className="w-4 h-4 text-gray-500" />
              </button>
            </div>
            <p className="text-xs text-gray-500">
              Anota una novedad, observación o actividad realizada. Quedará registrada en el historial de actividad de la empresa.
            </p>
            <textarea
              value={activityText}
              onChange={(e) => setActivityText(e.target.value)}
              placeholder="Ej: Se recibió mercancía parcial, faltan 3 cajas..."
              rows={4}
              autoFocus
              className="w-full px-3 py-2.5 rounded-lg border border-gray-200 text-sm text-gray-800 resize-none focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            />
            <div className="flex justify-end gap-2">
              <button onClick={() => { setShowActivityModal(false); setActivityText('') }}
                className="px-4 py-2 rounded-lg text-sm font-medium text-gray-600 hover:bg-gray-100">
                Cancelar
              </button>
              <button onClick={() => void handleRegisterActivity()}
                disabled={activitySaving || !activityText.trim()}
                className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-1.5">
                {activitySaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4" />}
                Registrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add product modal */}
      {showAddProductModal && (
        <div className="ui-overlay fixed inset-0 z-[90] bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div role="dialog" aria-modal="true" className="ui-sheet ui-scroll w-full sm:max-w-sm bg-[var(--color-surface)] rounded-t-2xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl max-h-[92dvh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-gray-800">Agregar producto</h3>
              <button onClick={() => setShowAddProductModal(false)} className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center">
                <X className="w-4 h-4 text-gray-500" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="flex gap-2">
                <input type="text" list="product-codes-list" value={lbProductCode} onChange={(e) => setLbProductCode(e.target.value.toUpperCase())}
                  placeholder="CÓDIGO O NOMBRE DEL PRODUCTO..."
                  className="flex-1 px-3 py-2.5 rounded-lg border border-gray-200 text-sm uppercase focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30"
                  autoFocus />
                <datalist id="product-codes-list">
                  {allProducts.map((p, i) => (
                    <option key={`${p.productCode}-${i}`} value={p.productCode}>
                      {p.descripcion ? `${p.descripcion} · ${p.trackingCode}` : p.trackingCode}
                    </option>
                  ))}
                </datalist>
                <button onClick={() => { setShowAddProductModal(false); setShowScanner(true) }}
                  title="Escanear código de barras"
                  className="px-3 py-2.5 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center">
                  <QrCode className="w-5 h-5" />
                </button>
              </div>

              {/* Escanear texto (OCR) → escribe lo que salga en la foto */}
              <label className="w-full py-2 rounded-lg border border-amber-300 bg-amber-50 text-amber-700 text-xs font-medium flex items-center justify-center gap-2 cursor-pointer">
                {ocrRunning ? <LoadingState inline size="sm" label="Leyendo texto…" /> : <Camera className="w-4 h-4" />}
                {ocrRunning ? 'Leyendo texto...' : 'Escanear texto (foto → nombre)'}
                <input type="file" accept="image/*" capture="environment" className="hidden" disabled={ocrRunning}
                  onChange={(e) => void handleScanLabelOCR(e, 'code')} />
              </label>

              {/* Datos traídos de la BASE DE DATOS fijada en el registro */}
              {recordSettings.dbSheetId && lbProductCode.trim().length >= 1 && (
                <>
                  {dbLookup.loading ? (
                    <div className="flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-emerald-200 bg-emerald-50 text-[11px] font-semibold text-emerald-700 uppercase">
                      <Database className="w-3 h-3" /> Buscando en la base de datos…
                    </div>
                  ) : dbLookup.error ? (
                    /* Fallo de consulta (red lenta/sin señal): no es "no encontrado". */
                    <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg border border-amber-200 bg-amber-50 text-[11px] text-amber-800">
                      <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
                      <span>{dbLookup.error}</span>
                    </div>
                  ) : (dbLookup.total ?? 0) > 1 ? (
                    /* Varias coincidencias → elegir la correcta */
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-2 space-y-1.5">
                      <div className="flex items-center gap-1.5 text-[10px] font-semibold text-emerald-700 uppercase px-1">
                        <Database className="w-3 h-3" />
                        {dbLookup.total} coincidencias · elige el correcto
                      </div>
                      <div className="max-h-56 overflow-y-auto space-y-1">
                        {(dbLookup.results ?? []).map((it) => (
                          <button
                            key={it.rowIndex}
                            type="button"
                            disabled={lbAdding}
                            onClick={() => void addProductFromDbItem(it, dbLookup.headers ?? [])}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg bg-white border border-gray-100 text-left hover:border-emerald-300 hover:bg-emerald-50 transition-colors disabled:opacity-50"
                          >
                            <Package className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium text-gray-800 truncate">{it.code || '(sin código)'}</p>
                              {composeDbDescription(it, dbLookup.headers ?? []) && (
                                <p className="text-[11px] text-gray-500 truncate">{composeDbDescription(it, dbLookup.headers ?? [])}</p>
                              )}
                            </div>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-medium flex-shrink-0">Usar</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : dbLookup.found ? (
                    /* 1 coincidencia → se agrega automáticamente; se muestra la info */
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 space-y-1">
                      <div className="flex items-center gap-1.5 text-[10px] font-semibold text-emerald-700 uppercase">
                        <Database className="w-3 h-3" />
                        {lbAdding ? 'Agregando producto…' : `Encontrado en ${recordSettings.dbSheetName ?? 'la base de datos'}`}
                      </div>
                      {dbLookup.descripcion && (
                        <p className="text-xs text-gray-700"><span className="font-medium">Descripción:</span> {dbLookup.descripcion}</p>
                      )}
                      {dbLookup.data && (
                        <div className="max-h-28 overflow-y-auto text-[11px] text-gray-600 space-y-0.5">
                          {Object.entries(dbLookup.data).slice(0, 8).map(([k, v]) => (
                            v ? <p key={k} className="truncate"><span className="text-gray-400">{k}:</span> {v}</p> : null
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-gray-200 bg-gray-50 text-[11px] font-semibold text-gray-500 uppercase">
                      <Database className="w-3 h-3" /> Sin coincidencia en la base de datos
                    </div>
                  )}
                </>
              )}

              {/* Estado: ya existe en esta operación */}
              {existsInThisOperation && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-50 text-amber-700 text-xs">
                  <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                  Ya existe un producto con ese código en esta operación.
                </div>
              )}

              {/* Estado: código duplicado en OTRA operación */}
              {!existsInThisOperation && duplicateInOtherOp && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-50 text-red-700 text-xs">
                  <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                  Este código ya existe en la operación {duplicateInOtherOp.trackingCode}. Debe ser único.
                </div>
              )}

              {/* Resultados de búsqueda de productos existentes */}
              {lbProductCode.trim().length >= 2 && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold text-gray-500 uppercase">
                    {productSearching ? <LoadingState inline size="sm" label="Buscando productos…" /> : <Search className="w-3 h-3" />}
                    {productSearching ? 'Buscando...' : productMatches.length > 0 ? `Productos existentes (${productMatches.length})` : 'Sin coincidencias'}
                  </div>
                  {productMatches.length > 0 && (
                    <div className="max-h-40 overflow-y-auto space-y-1 rounded-lg border border-gray-100 p-1">
                      {productMatches.map((m, i) => (
                        <div key={`${m.trackingCode}-${m.productCode}-${i}`}
                          className="flex items-center gap-2 px-2 py-1.5 rounded bg-gray-50">
                          <Package className="w-3.5 h-3.5 text-[var(--color-primary)] flex-shrink-0" />
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-medium text-gray-800 truncate">{m.productCode}</p>
                            <p className="text-[10px] text-gray-500 truncate">
                              {m.descripcion ? `${m.descripcion} · ` : ''}{m.trackingCode} · {m.photosCount} foto(s)
                            </p>
                          </div>
                          {m.trackingCode === trackingCode
                            ? <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 flex-shrink-0">aquí</span>
                            : <span className="text-[9px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 flex-shrink-0">otra op.</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <button onClick={() => { setShowAddProductModal(false); void handleAddProduct(lbProductCode) }}
                disabled={!lbProductCode.trim() || lbAdding || codeDuplicated}
                className="w-full py-2.5 rounded-xl bg-[var(--color-primary)] text-white text-sm font-medium disabled:opacity-50 flex items-center justify-center gap-2">
                {lbAdding ? <LoadingState inline size="sm" label="Creando producto…" /> : <Plus className="w-4 h-4" />}
                {existsInThisOperation ? 'Ya existe en esta operación' : duplicateInOtherOp ? 'Código ya usado en otra operación' : 'Crear producto (sin foto)'}
              </button>
              <p className="text-[10px] text-gray-400 text-center">
                Puedes crear el producto sin foto y agregar las fotos después.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Base de datos del registro: filtrar, buscar y MARCAR productos; traer
          al registro de forma manual (sin agregar automáticamente). Si el
          registro tiene una DATA fijada, abre directo esa tabla. */}
      {showDbModal && (
        <SheetsModal
          open={showDbModal}
          onClose={() => setShowDbModal(false)}
          targetTrackingCode={trackingCode}
          initialSheetId={recordSettings.dbSheetId}
          onBrought={() => { void loadOperation() }}
        />
      )}

      {/* Vincular WhatsApp de la empresa desde el registro */}
      <Modal open={showWaSync} onClose={() => setShowWaSync(false)} z={95}
        title="Vincular WhatsApp" icon={<MessageCircle className="w-4 h-4 text-[var(--color-wa)]" />}>
        <WhatsAppSync syncOnly />
      </Modal>

      <EmailRecipientsModal open={emailOpen} companyId={getCompanyId() ?? ''} onClose={() => setEmailOpen(false)}
        onSend={(emails) => { setEmailOpen(false); if (trackingCode) sendOperationEmailInBackground(trackingCode, emails) }} />

      {/* El resultado de los envíos (WhatsApp/correo) se muestra en la
          notificación flotante global (SendToasts), sin bloquear la pantalla. */}

      {/* Ajustes de ESTE registro (marca de agua y partes del sello) */}
      <Modal
        open={showRecordSettings}
        onClose={() => setShowRecordSettings(false)}
        z={96}
        title="Ajustes del registro"
        icon={<SlidersHorizontal className="w-4 h-4 text-gray-600" />}
        footer={
          <button onClick={() => setShowRecordSettings(false)}
            className="w-full py-2.5 rounded-xl bg-[var(--color-primary)] text-white text-sm font-semibold">
            Listo
          </button>
        }
      >
        <div className="space-y-4">
          <p className="text-[11px] text-gray-500">
            Estos ajustes aplican a las fotos que tomes o agregues en este registro, en este dispositivo.
          </p>

          {/* Marca de agua ON/OFF */}
          {features.watermark && (
            <label className="flex items-center justify-between gap-3 p-3 rounded-xl border border-gray-200">
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-800">Marca de agua</p>
                <p className="text-[11px] text-gray-500">Estampar fecha, hora y ubicación en las fotos.</p>
              </div>
              <input type="checkbox" checked={recordSettings.watermark}
                onChange={(e) => updateRecordSetting({ watermark: e.target.checked })}
                className="w-5 h-5 accent-[var(--color-primary)] flex-shrink-0" />
            </label>
          )}

          {/* Partes del sello (solo si la marca está activa y el root lo permite) */}
          {features.watermark && recordSettings.watermark && (
            <div className="space-y-2 pl-1">
              <p className="text-[11px] font-semibold text-gray-500 uppercase">Qué incluir en el sello</p>
              {(([
                { key: 'watermarkDate', label: 'Fecha' },
                { key: 'watermarkTime', label: 'Hora' },
                { key: 'watermarkLocation', label: 'Ubicación (dirección y coordenadas)' },
              ] as const).filter(row => features[row.key])).map((row) => (
                <label key={row.key} className="flex items-center justify-between gap-3 p-2.5 rounded-lg border border-gray-100">
                  <span className="text-sm text-gray-700">{row.label}</span>
                  <input type="checkbox" checked={recordSettings[row.key]}
                    onChange={(e) => updateRecordSetting({ [row.key]: e.target.checked } as Partial<RecordSettings>)}
                    className="w-5 h-5 accent-[var(--color-primary)] flex-shrink-0" />
                </label>
              ))}
            </div>
          )}

          <p className="text-[10px] text-gray-400">
            Nota: el sello se graba al momento de capturar/agregar la foto. Las fotos ya guardadas no cambian.
          </p>

          {/* ── Base de datos del registro (DATA) — solo si la función está activa ── */}
          {features.sheetsEnabled && (
          <div className="pt-3 border-t border-gray-200 space-y-3">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-emerald-600" />
              <p className="text-sm font-semibold text-gray-800">Base de datos de este registro</p>
            </div>
            <p className="text-[11px] text-gray-500">
              Elige qué tabla de la DATA usar SOLO en este registro. Al ingresar o escanear un código se
              buscará en esa tabla. Las columnas que se traen se configuran en cada tabla desde la vista de
              Base de datos.
            </p>

            {/* Seleccionar la tabla fija para ESTE registro */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-gray-600">Tabla de datos</label>
              <select
                value={recordSettings.dbSheetId ?? ''}
                onChange={(e) => {
                  const sheetId = e.target.value || undefined
                  const sheet = dbSheets.find((s) => s.id === sheetId)
                  // Solo se fija QUÉ tabla usar; las columnas se leen de la
                  // configuración de esa tabla (por-sheet) al momento de buscar.
                  updateRecordSetting({ dbSheetId: sheetId, dbSheetName: sheet?.sheetName })
                }}
                className="w-full px-3 py-2.5 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
              >
                <option value="">— Ninguna (sin autocompletar) —</option>
                {dbSheets.map((s) => (
                  <option key={s.id} value={s.id}>{s.sheetName}</option>
                ))}
              </select>
              {dbSheets.length === 0 && (
                <p className="text-[10px] text-gray-400">
                  No hay tablas importadas. Impórtalas desde "Documentos" en Configuración.
                </p>
              )}
              <p className="text-[10px] text-gray-400">
                Las columnas que se traen se configuran en cada tabla, dentro de la vista de Base de datos.
              </p>
            </div>
          </div>
          )}
        </div>
      </Modal>

      {/* Matriz mensaje × chat — qué parte del registro va a cada chat */}
      {matrixModal.open && (
        <div className="ui-overlay fixed inset-0 z-[97] bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div role="dialog" aria-modal="true" className="ui-sheet w-full sm:max-w-lg bg-[var(--color-surface)] rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92dvh] pb-[env(safe-area-inset-bottom)] flex flex-col">
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
              <h3 className="text-sm font-bold text-gray-800 flex items-center gap-2">
                <Send className="w-4 h-4 text-[var(--color-wa)]" /> ¿Qué enviar a cada chat?
              </h3>
              <button onClick={() => setMatrixModal({ open: false, dests: [] })} className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center">
                <X className="w-4 h-4 text-gray-500" />
              </button>
            </div>
            <div className="overflow-y-auto p-4 space-y-3">
              <p className="text-[11px] text-gray-500">Marca qué parte del registro se envía a cada chat. Puedes enviar cosas distintas a cada uno.</p>
              {shareParts.map((part) => (
                <div key={part.id} className="rounded-xl border border-gray-200 p-3">
                  <p className="text-sm font-medium text-gray-800 mb-2">{part.label}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {matrixModal.dests.map((d) => {
                      const on = matrixSel.has(mkey(part.id, d.to))
                      return (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => toggleMatrix(part.id, d.to)}
                          className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors flex items-center gap-1 ${on ? 'bg-[var(--color-wa)] border-[var(--color-wa)] text-white' : 'bg-white border-gray-200 text-gray-500'}`}
                        >
                          {on && <CheckCircle2 className="w-3 h-3" />}{d.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-2 px-4 py-3 border-t border-gray-200">
              <button onClick={() => setMatrixModal({ open: false, dests: [] })} className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600">Cancelar</button>
              <button onClick={sendShareMatrix} disabled={matrixSel.size === 0}
                className="flex-1 py-2.5 rounded-xl bg-[var(--color-wa)] text-white font-semibold text-sm disabled:opacity-50 flex items-center justify-center gap-2">
                <Send className="w-4 h-4" /> {`Enviar (${matrixSel.size})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Selector de destino(s) de WhatsApp — selección múltiple de chats/grupos */}
      {destModal.open && (
        <div className="ui-overlay fixed inset-0 z-[96] bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div role="dialog" aria-modal="true" className="ui-sheet w-full sm:max-w-md bg-[var(--color-surface)] rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92dvh] pb-[env(safe-area-inset-bottom)] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
              <h3 className="text-sm font-bold text-gray-800 flex items-center gap-2">
                <Send className="w-4 h-4 text-[var(--color-wa)]" /> ¿A qué chats enviar?
              </h3>
              <button onClick={cancelDestinations} className="w-11 h-11 -mr-2 rounded-full hover:bg-[var(--color-bg)] active:bg-[var(--color-border)] flex items-center justify-center flex-shrink-0 transition-colors" aria-label="Cerrar">
                <X className="w-5 h-5 text-[var(--color-text-2)]" aria-hidden="true" />
              </button>
            </div>
            <div className="overflow-y-auto p-4 space-y-2">
              {destModal.options.length === 0 && (
                <p className="text-[12px] text-gray-500 bg-gray-50 border border-gray-100 rounded-lg px-3 py-2">
                  No hay chats guardados. Elige un contacto o escribe un número abajo.
                </p>
              )}
              {destModal.options.length > 0 && (
                <p className="text-[11px] font-semibold text-gray-500 uppercase">Grupos y chats guardados</p>
              )}
              {destModal.options.map((d) => {
                const on = destSelected.has(d.to)
                return (
                  <button
                    key={d.id}
                    onClick={() => toggleDest(d.to)}
                    className={`w-full flex items-center gap-3 p-3 rounded-xl border transition-colors text-left ${on ? 'border-[var(--color-wa)] bg-emerald-50' : 'border-gray-200 hover:bg-gray-50'}`}
                  >
                    <div className={`w-5 h-5 rounded border flex items-center justify-center flex-shrink-0 ${on ? 'bg-[var(--color-wa)] border-[var(--color-wa)]' : 'border-gray-300'}`}>
                      {on && <CheckCircle2 className="w-4 h-4 text-white" />}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-800 truncate">{chatLabel(d, destGroupNames)}</p>
                      <p className="text-[11px] text-gray-400 truncate">{isGroupJid(d.to) ? 'Grupo' : formatPhone(d.to)}</p>
                    </div>
                  </button>
                )
              })}

              {/* Contactos: personas por número o desde la agenda del teléfono */}
              <WaContactsPicker companyId={getCompanyId() ?? ''} selected={destSelected} onSelectedChange={setDestSelected}
                pending={destManual} onPendingChange={setDestManual} />
            </div>
            <div className="flex items-center gap-2 px-4 py-3 border-t border-gray-200">
              <button onClick={cancelDestinations} className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600">Cancelar</button>
              {(() => {
                const manual = pendingTo(destManual)
                const total = destSelected.size + (manual && !destSelected.has(manual) ? 1 : 0)
                return (
                  <button onClick={confirmDestinations} disabled={total === 0}
                    className="flex-1 py-2.5 rounded-xl bg-[var(--color-wa)] text-white font-semibold text-sm disabled:opacity-50 flex items-center justify-center gap-2">
                    <Send className="w-4 h-4" /> Enviar ({total})
                  </button>
                )
              })()}
            </div>
          </div>
        </div>
      )}

      {/* Selector de elementos a enviar por WhatsApp (después de guardar un registro completado) */}
      {showSendSelector && (
        <div className="ui-overlay fixed inset-0 z-[95] bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div role="dialog" aria-modal="true" className="ui-sheet w-full sm:max-w-md bg-[var(--color-surface)] rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92dvh] pb-[env(safe-area-inset-bottom)] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
              <h3 className="text-sm font-bold text-gray-800 flex items-center gap-2">
                <Send className="w-4 h-4 text-[var(--color-wa)]" /> Enviar por WhatsApp
              </h3>
              <button onClick={() => setShowSendSelector(false)} className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center">
                <X className="w-4 h-4 text-gray-500" />
              </button>
            </div>
            <div className="overflow-y-auto p-4 space-y-3">
              <p className="text-xs text-gray-500">
                Selecciona los productos que quieres enviar. Cada uno se envía como un álbum de fotos con su información.
              </p>
              {lbProducts.length === 0 ? (
                <p className="text-sm text-gray-400 text-center py-4">No hay productos para enviar.</p>
              ) : (
                <div className="space-y-2">
                  {lbProducts.map((p) => {
                    const checked = selectedItems.has(p.productCode)
                    return (
                      <label
                        key={p.productCode}
                        className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                          checked ? 'border-[var(--color-wa)] bg-[var(--color-wa)]/5' : 'border-gray-200 hover:bg-gray-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelectedItem(p.productCode)}
                          className="w-4 h-4 accent-[var(--color-wa)]"
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-gray-800 truncate">{p.productCode}</p>
                          <p className="text-[11px] text-gray-500">{p.photos.length} foto(s){p.labelData?.descripcion ? ` · ${p.labelData.descripcion}` : ''}</p>
                        </div>
                      </label>
                    )
                  })}
                </div>
              )}
              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setSelectedItems(new Set(lbProducts.map((p) => p.productCode)))}
                  className="text-[11px] text-[var(--color-primary)] font-medium"
                >
                  Seleccionar todo
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedItems(new Set())}
                  className="text-[11px] text-gray-500 font-medium"
                >
                  Limpiar
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2 px-4 py-3 border-t border-gray-200">
              <button
                onClick={() => setShowSendSelector(false)}
                className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600"
              >
                Cancelar
              </button>
              <button
                onClick={() => void handleSendSelected()}
                disabled={selectedItems.size === 0}
                className="flex-1 py-2.5 rounded-xl bg-[var(--color-wa)] text-white font-semibold text-sm disabled:opacity-50 flex items-center justify-center gap-2"
              >
                <Send className="w-4 h-4" /> Enviar ({selectedItems.size})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Visor de foto a pantalla completa con comentario (estilo WhatsApp) ──
          Estructura: imagen grande, header con cerrar/editar, tira de
          miniaturas y barra "Añade un comentario…" + botón enviar. El
          comentario es opcional y se guarda por foto. Usa la paleta propia
          (no los colores de WhatsApp). */}
      {showCaptureTray && trayEditIdx === null && captureTray.length > 0 && ((trayFullIdx: number) => (
        <div className="fixed inset-0 z-[98] bg-black flex flex-col">
          {/* Header */}
          <div className="flex-shrink-0 flex items-center justify-between px-3 py-3">
            <button
              onClick={() => {
                if (traySending) return
                const n = captureTray.length
                if (n === 0 || window.confirm(n === 1 ? '¿Descartar la foto?' : `¿Descartar las ${n} fotos?`)) cancelCaptureTray()
              }}
              aria-label="Descartar y cerrar"
              className="w-11 h-11 rounded-full bg-white/10 flex items-center justify-center">
              <X className="w-5 h-5 text-white" />
            </button>
            <span className="text-white/80 text-xs font-medium">
              {trayFullIdx + 1} / {captureTray.length}
            </span>
            {/* Edición rápida de ESTA foto, sin salir del visor */}
            <div className="flex items-center gap-1.5">
              {/^(data|blob):/.test(captureTray[trayFullIdx] ?? '') && (
                <button onClick={() => void rotateTrayPhoto(trayFullIdx)} disabled={trayRotating} aria-label="Girar foto"
                  className="w-11 h-11 rounded-full bg-white/10 flex items-center justify-center disabled:opacity-40">
                  {trayRotating ? <Loader2 className="w-5 h-5 text-white animate-spin" /> : <RotateCw className="w-5 h-5 text-white" />}
                </button>
              )}
              <button onClick={() => deleteTrayPhoto(trayFullIdx)} aria-label="Quitar esta foto"
                className="w-11 h-11 rounded-full bg-white/10 flex items-center justify-center">
                <Trash2 className="w-5 h-5 text-white" />
              </button>
              {features.markerEditor && (
                <button onClick={() => { setTrayFullIdx(trayFullIdx); setTrayEditIdx(trayFullIdx) }} aria-label="Editar foto"
                  className="h-11 px-3 rounded-full bg-white text-black flex items-center gap-1.5 text-xs font-semibold">
                  <Pencil className="w-4 h-4" /> Editar
                </button>
              )}
            </div>
          </div>

          {/* Imagen */}
          <div className="flex-1 min-h-0 flex items-center justify-center px-2">
            <img src={traySrc(captureTray[trayFullIdx])} alt={`Foto ${trayFullIdx + 1}`} className="max-w-full max-h-full object-contain" />
          </div>

          {/* Pie: producto activo + comentario + miniaturas + enviar */}
          <div className="flex-shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 space-y-2.5">
            {/* Barra de PRODUCTO de ESTA foto: permite vincular/cambiar el
                producto de la foto visible SIN salir del visor. Cada foto
                guarda su propio producto, así puedes mezclar varios productos
                en una misma tanda (se agrupan por producto al enviar). */}
            {(() => {
              const current = trayPhotoProducts[trayFullIdx] ?? null
              return (
                <div className="flex items-center gap-2">
                  {/* Chip del producto actual: toca para buscar por texto en la
                      DATA (o, sin DATA fijada, abre el escáner). */}
                  {features.scannerEnabled && <button
                    type="button"
                    onClick={() => { if (recordSettings.dbSheetId) { setTrayDbSearchInitial(''); setShowTrayDbSearch(true) } else { setShowTrayScanner(true) } }}
                    className={`flex-1 min-w-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium ${current ? 'bg-emerald-500/90 text-white' : 'bg-white/10 text-white/80'}`}
                  >
                    <Package className="w-3.5 h-3.5 flex-shrink-0" />
                    <span className="truncate">
                      {current ? `${trayProductPrefilled && current === trayProductCode ? 'Último: ' : ''}${current}` : 'General (sin producto)'}
                    </span>
                  </button>}
                  {/* Opción 5: ESCANEAR directo. Un toque abre la cámara de
                      código de barras sin pasar por ningún modal, con o sin
                      DATA fijada. Al leer, el código se asigna al instante y (si
                      hay DATA) se resuelve en segundo plano. */}
                  <button
                    type="button"
                    onClick={() => setShowTrayScanner(true)}
                    className="flex-shrink-0 flex items-center gap-1 px-3 py-1.5 rounded-full bg-amber-400/90 text-black text-xs font-semibold active:scale-95"
                    aria-label="Escanear código de barras del producto">
                    <QrCode className="w-3.5 h-3.5" /> Escanear
                  </button>
                  {current && (
                    <button type="button"
                      onClick={() => setTrayPhotoProducts((prev) => { const n = [...prev]; while (n.length <= trayFullIdx) n.push(null); n[trayFullIdx] = null; return n })}
                      aria-label="Quitar producto"
                      className="flex-shrink-0 w-8 h-8 rounded-full bg-white/10 flex items-center justify-center text-white/80">
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              )
            })()}

            {/* Opción 6: leer la etiqueta de ESTA foto con OCR y autocompletar.
                Vincula el producto detectado y vuelca PO/SKU/SSCC/DESC en el
                comentario. Trabaja sobre la foto ya tomada (no reabre cámara). */}
            <button
              type="button"
              onClick={() => void runTrayLabelOcr()}
              disabled={trayOcrRunning}
              className="w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-full bg-sky-500/90 text-white text-xs font-semibold active:scale-95 disabled:opacity-50">
              {trayOcrRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
              {trayOcrRunning ? 'Leyendo etiqueta…' : 'Leer etiqueta (OCR)'}
            </button>

            {/* Opción 8: plantillas de comentario rápido. Chips de los textos
                más usados: un toque aplica la plantilla al comentario de ESTA
                foto. Se alimentan solos con lo que escribes (ver onBlur). */}
            {templates.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {templates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => { saveTemplate(tpl.text); setTemplates(getFrequentTemplates()); setTrayCommentAt(trayFullIdx!, tpl.text) }}
                    className="flex-shrink-0 px-3 py-1 rounded-full bg-white/10 text-white/80 text-xs whitespace-nowrap active:scale-95 max-w-[11rem] truncate">
                    {tpl.text}
                  </button>
                ))}
              </div>
            )}

            {/* Barra de comentario */}
            <div className="flex items-center gap-2 bg-white/10 rounded-full px-3 py-2">
              <MessageCircle className="w-4 h-4 text-white/60 flex-shrink-0" />
              <input
                type="text"
                value={trayComments[trayFullIdx] ?? ''}
                onChange={(e) => setTrayCommentAt(trayFullIdx!, e.target.value)}
                onBlur={() => {
                  // Guarda el comentario como plantilla reutilizable (igual que
                  // la barra de chat), para que la próxima vez esté a un toque.
                  const t = (trayComments[trayFullIdx!] ?? '').trim()
                  if (t.length > 3) { saveTemplate(t); setTemplates(getFrequentTemplates()) }
                }}
                placeholder="Añade un comentario…"
                className="flex-1 bg-transparent text-white text-sm placeholder-white/50 focus:outline-none"
              />
            </div>

            {/* Tira de miniaturas (solo navegación entre fotos tomadas) */}
            <div className="flex items-center gap-1.5 overflow-x-auto py-1">
              {captureTray.map((src, i) => (
                <button key={i} type="button" onClick={() => setTrayFullIdx(i)}
                  className={`relative w-11 h-11 rounded-md overflow-hidden flex-shrink-0 ${i === trayFullIdx ? 'ring-2 ring-white' : 'opacity-70'}`}>
                  <img src={traySrc(src)} className="w-full h-full object-cover" />
                  {trayComments[i]?.trim() && (
                    <span className="absolute bottom-0 right-0 w-3 h-3 rounded-tl bg-[var(--color-primary)] flex items-center justify-center">
                      <MessageCircle className="w-2 h-2 text-white" />
                    </span>
                  )}
                </button>
              ))}
            </div>

            {/* Acciones principales: "Tomar otra" (ráfaga de un toque) + Enviar.
                La cámara nativa exige un gesto del usuario para reabrirse, así
                que en vez de reabrir sola tras cada disparo mostramos un botón
                grande y prominente: un toque = otra foto, sin buscar el icono
                pequeño ni cerrar el visor (Opción 2a "tomar y seguir"). */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => openNativeCamera()}
                disabled={captureTray.length >= MAX_TRAY_PHOTOS}
                className="flex-1 h-12 rounded-full bg-white/15 text-white font-semibold text-sm flex items-center justify-center gap-2 active:scale-95 disabled:opacity-40">
                <Camera className="w-5 h-5" />
                {captureTray.length >= MAX_TRAY_PHOTOS ? 'Límite alcanzado' : 'Tomar otra'}
              </button>
              {/* Agregar desde la galería sin salir del visor */}
              <label aria-label="Agregar fotos de la galería" title="Galería"
                className={`w-12 h-12 rounded-full bg-white/15 text-white flex items-center justify-center flex-shrink-0 cursor-pointer active:scale-95 ${captureTray.length >= MAX_TRAY_PHOTOS ? 'opacity-40 pointer-events-none' : ''}`}>
                <ImagePlus className="w-5 h-5" />
                <input type="file" accept="image/*" multiple className="hidden"
                  onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ''; void addImageFilesToTray(files) }} />
              </label>
              <button
                onClick={() => void sendCaptureTray()}
                disabled={traySending || captureTray.length === 0}
                aria-label="Enviar"
                className="w-12 h-12 rounded-full bg-[var(--color-primary)] text-white flex items-center justify-center flex-shrink-0 disabled:opacity-50 active:scale-95 shadow-lg">
                {traySending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
              </button>
            </div>

            {/* Opción 10: progreso real de subida (fotos confirmadas / total). */}
            {trayUploadProgress && trayUploadProgress.total > 0 && (
              <div className="space-y-1 pt-0.5">
                <div className="flex items-center justify-between text-[11px] text-white/70">
                  <span>Subiendo fotos…</span>
                  <span>{trayUploadProgress.done} / {trayUploadProgress.total}</span>
                </div>
                <div className="h-1.5 rounded-full bg-white/15 overflow-hidden">
                  <div
                    className="h-full bg-[var(--color-primary)] transition-all duration-300"
                    style={{ width: `${Math.round((trayUploadProgress.done / trayUploadProgress.total) * 100)}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      ))(Math.min(Math.max(0, trayFullIdx ?? captureTray.length - 1), captureTray.length - 1))}

      {/* Escáner de código de barras en la bandeja de fotos (sin base de datos fijada) */}
      {showTrayScanner && features.scannerEnabled && (
        <BarcodeScanner
          onResult={(code) => {
            setShowTrayScanner(false)
            // Opción 5: asigna el código al instante y, si hay DATA fijada, lo
            // resuelve en segundo plano al código canónico. También recuerda el
            // producto (Opción 4) y lo hereda para las siguientes fotos.
            applyScannedProductToTray(code)
          }}
          onClose={() => setShowTrayScanner(false)}
        />
      )}

      {/* Buscar en la base de datos (DATA) desde la bandeja: uno/varios/ninguno.
          z-[99] para quedar POR ENCIMA del visor a pantalla completa (z-98),
          así se puede cambiar de producto sin cerrar el visor. */}
      {showTrayDbSearch && recordSettings.dbSheetId && (
        <div className="ui-overlay fixed inset-0 z-[99] bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div role="dialog" aria-modal="true" className="ui-sheet ui-scroll w-full sm:max-w-sm bg-[var(--color-surface)] rounded-t-2xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl max-h-[92dvh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-gray-800 flex items-center gap-2">
                <Database className="w-4 h-4 text-emerald-600" /> Buscar producto en la base de datos
              </h3>
              <button onClick={() => setShowTrayDbSearch(false)} className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center">
                <X className="w-4 h-4 text-gray-500" />
              </button>
            </div>
            <DbProductSearch
              sheetId={recordSettings.dbSheetId}
              sheetName={recordSettings.dbSheetName}
              codeColumn={dbCodeCol}
              descColumn={dbPrimaryDescCol}
              initialValue={trayDbSearchInitial}
              onSelect={handleTrayDbSelect}
            />
          </div>
        </div>
      )}

      {/* Catálogo DATA para vincular producto al grupo de fotos */}
      <CatalogPicker
        open={showTrayCatalog}
        onClose={() => setShowTrayCatalog(false)}
        onSelect={(productCode) => {
          setShowTrayCatalog(false)
          setTrayProductCode(productCode)
          setTrayProductPrefilled(false)
          rememberLastProduct(operation?.companyId || getCompanyId(), productCode)
        }}
        existingCodes={[]}
      />

      {/* Editor de imagen para una foto de la bandeja (marcar/dibujar antes de enviar) */}
      {trayEditIdx !== null && captureTray[trayEditIdx] && (
        <ImageEditor
          imageSrc={captureTray[trayEditIdx]}
          onConfirm={(editedBase64) => {
            const dataUrl = editedBase64.startsWith('data:') ? editedBase64 : `data:image/jpeg;base64,${editedBase64}`
            setCaptureTray((prev) => prev.map((src, i) => (i === trayEditIdx ? dataUrl : src)))
            setTrayEditIdx(null)
          }}
          onCancel={() => setTrayEditIdx(null)}
        />
      )}

      {/* Camera for general photos — misma cámara in-app, en modo multi-captura:
          permite tomar varias fotos seguidas y, sin salir, escanear/buscar un
          producto en la DATA para vincularlas. */}
      {showCamera && !preferNativeMobileCamera && (
        <CameraCapture stepName="Registro fotográfico" stepIndex={0}
          stamp={stampOpts.stamp} stampParts={stampOpts.stampParts}
          multi
          allowProductLink
          dbConfig={recordSettings.dbSheetId ? {
            sheetId: recordSettings.dbSheetId,
            sheetName: recordSettings.dbSheetName,
            codeColumn: getDbCols().codeColumn,
            descColumn: dbPrimaryDescCol,
          } : undefined}
          onCaptureMulti={(r) => void handleMultiCapture(r)}
          onCancel={() => setShowCamera(false)} />
      )}

      {/* Editor de imagen (marcador) — se abre si la función está activa */}
      {imgEditor && (
        <ImageEditor
          imageSrc={imgEditor.src}
          onConfirm={(editedBase64) => {
            const b64 = editedBase64.includes(',') ? editedBase64.split(',')[1] : editedBase64
            const comment = imgEditor.comment
            setImgEditor(null)
            void savePhotoGeneral(b64, comment)
          }}
          onCancel={() => setImgEditor(null)}
        />
      )}

      {/* Editor de imagen para re-editar una foto ya guardada en el servidor */}
      {photoEditTarget && (
        <ImageEditor
          imageSrc={photoEditTarget.src}
          onConfirm={(editedBase64) => void handleConfirmPhotoReEdit(editedBase64)}
          onCancel={() => {
            if (photoEditTarget.src.startsWith('blob:')) URL.revokeObjectURL(photoEditTarget.src)
            setPhotoEditTarget(null)
          }}
        />
      )}

      {/* Camera for Línea Blanca — multi-captura para el producto activo.
          Permite escanear/buscar y cambiar de producto sin cortar la secuencia. */}
      {lbCameraOpen && activeLbProduct && !preferNativeMobileCamera && (
        <CameraCapture stepName={`Foto de ${activeLbProduct}`} stepIndex={activeLbData?.photos.length ?? 0}
          stamp={stampOpts.stamp} stampParts={stampOpts.stampParts}
          multi
          allowProductLink
          dbConfig={recordSettings.dbSheetId ? {
            sheetId: recordSettings.dbSheetId,
            sheetName: recordSettings.dbSheetName,
            codeColumn: getDbCols().codeColumn,
            descColumn: dbPrimaryDescCol,
          } : undefined}
          initialProductCode={activeLbProduct}
          onCaptureMulti={(r) => void handleMultiCapture(r)}
          onCancel={() => setLbCameraOpen(false)} />
      )}

      {/* Barcode Scanner */}
      {showScanner && features.scannerEnabled && <BarcodeScanner onResult={handleScanResult} onClose={() => setShowScanner(false)} />}

      {/* Confirm scanned product */}
      {scanConfirmOpen && (
        <div className="fixed inset-0 z-[90] bg-gray-700 flex items-end justify-center p-4">
          <div className="w-full max-w-md bg-[var(--color-surface)] rounded-2xl p-4 space-y-3 shadow-xl max-h-[85vh] overflow-y-auto">
            <h3 className="text-sm font-bold text-[var(--color-text)]">Producto escaneado</h3>
            <div className="px-3 py-2 bg-gray-50 rounded-lg border border-gray-200">
              <span className="text-lg font-bold text-[var(--color-primary)]">{scannedCode}</span>
            </div>

            {/* Verificación de existencia del código */}
            {scanCheck.loading ? (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-gray-50 text-[var(--color-text-2)] text-xs">
                <LoadingState inline size="sm" label="Verificando código…" /> Verificando si el código ya existe...
              </div>
            ) : scanCheck.match ? (
              <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-red-50 text-red-700 text-xs">
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                <span>
                  Este código <strong>ya existe</strong> en la operación {scanCheck.match.trackingCode}
                  {scanCheck.match.descripcion ? ` (${scanCheck.match.descripcion})` : ''}. Debe ser único.
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-50 text-emerald-700 text-xs">
                <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" /> Código disponible, no existe aún.
              </div>
            )}

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--color-text-2)]">Nombre del producto</label>
              <input type="text" value={scanObservation} onChange={(e) => setScanObservation(e.target.value.toUpperCase())}
                placeholder="EJ: NEVERA ELECTROLUX 522LB..."
                className="w-full px-3 py-2.5 rounded-lg border border-[var(--color-border)] text-sm uppercase focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30" autoFocus />
            </div>

            {/* Volver a escanear el código de barras */}
            <button onClick={() => { setScanConfirmOpen(false); setScanObservation(''); setScanCheck({ loading: false }); setShowScanner(true) }}
              className="w-full py-2 rounded-lg border border-[var(--color-border)] text-[var(--color-primary)] text-xs font-medium flex items-center justify-center gap-2">
              <QrCode className="w-4 h-4" /> Volver a escanear código
            </button>

            {/* Escanear el texto de la foto y escribirlo en el nombre */}
            <label className="w-full py-2.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-700 text-sm font-medium flex items-center justify-center gap-2 cursor-pointer">
              {ocrRunning ? <LoadingState inline size="sm" label="Leyendo texto…" /> : <QrCode className="w-4 h-4" />}
              {ocrRunning ? 'Leyendo texto...' : 'Escanear texto (foto → nombre)'}
              <input type="file" accept="image/*" capture="environment" className="hidden" disabled={ocrRunning}
                onChange={(e) => void handleScanLabelOCR(e)} />
            </label>

            <div className="flex gap-2 pt-1">
              <button onClick={() => { setScanConfirmOpen(false); setScanObservation(''); setScanCheck({ loading: false }) }}
                className="flex-1 py-2.5 rounded-lg border border-[var(--color-border)] text-sm font-medium text-[var(--color-text-2)]">Cancelar</button>
              <button onClick={confirmScannedProduct} disabled={Boolean(scanCheck.match)}
                className="flex-1 py-2.5 rounded-lg bg-[var(--color-primary)] text-white text-sm font-medium disabled:opacity-50">
                {scanCheck.match ? 'Código duplicado' : 'Agregar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Link product to another operation modal */}
      {linkProductCode && (
        <div className="fixed inset-0 z-[90] bg-gray-700 flex items-end justify-center p-4">
          <div className="w-full max-w-md bg-[var(--color-surface)] rounded-2xl p-4 space-y-3 shadow-xl max-h-[80vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[var(--color-text)]">Vincular producto</h3>
                <p className="text-xs text-[var(--color-text-2)]">
                  <strong>{linkProductCode}</strong> → Selecciona la operación destino
                </p>
              </div>
              <button onClick={() => { setLinkProductCode(null); setLinkSearch(''); setLinkResults([]) }}
                className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center">
                <X className="w-4 h-4 text-gray-500" />
              </button>
            </div>

            {/* Search */}
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                value={linkSearch}
                onChange={(e) => void searchForLink(e.target.value)}
                placeholder="Buscar por código, operador o placa..."
                className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-[var(--color-border)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30"
                autoFocus
              />
            </div>

            {/* Results */}
            {linkSearching ? (
              <LoadingState label="Buscando operaciones…" />
            ) : linkResults.length === 0 ? (
              <p className="text-xs text-center text-[var(--color-text-3)] py-4">
                No se encontraron operaciones en proceso
              </p>
            ) : (
              <div className="space-y-2">
                {linkResults.map((op) => (
                  <button
                    key={op.trackingCode}
                    onClick={() => void handleLinkProduct(op.trackingCode)}
                    disabled={linkLoading}
                    className="w-full flex items-center gap-3 p-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-primary)] hover:bg-[var(--color-primary-bg)] transition-all text-left disabled:opacity-50"
                  >
                    <div className={`w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold ${
                      op.operationType === 'PRODUCTOS_ENTRANTES' ? 'bg-blue-100 text-blue-600' : 'bg-purple-100 text-purple-600'
                    }`}>
                      {op.operationType === 'PRODUCTOS_ENTRANTES' ? '↓' : '↑'}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold text-[var(--color-text)] truncate">{op.trackingCode}</p>
                      <p className="text-[10px] text-[var(--color-text-3)] truncate">
                        {(op.operationType as OperationType) === 'PRODUCTOS_ENTRANTES' ? 'Entrantes' : 'Salientes'} · {op.operatorName}
                        {op.vehiclePlate ? ` · ${op.vehiclePlate}` : ''}
                      </p>
                    </div>
                    <Link2 className="w-4 h-4 text-[var(--color-primary)] flex-shrink-0" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Rename product modal */}
      {renamingProduct && (
        <div className="fixed inset-0 z-[90] bg-gray-700 flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-[var(--color-surface)] rounded-2xl p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--color-text)]">Editar nombre del producto</h3>
              <button onClick={() => setRenamingProduct(null)}
                className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center">
                <X className="w-4 h-4 text-gray-500" />
              </button>
            </div>

            <p className="text-xs text-[var(--color-text-2)]">Nombre actual: <strong>{renamingProduct}</strong></p>

            <fieldset className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--color-text-2)]">Nuevo nombre</label>
              <input
                type="text"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value.toUpperCase())}
                placeholder="INGRESA EL NUEVO NOMBRE..."
                className="w-full px-3 py-2.5 rounded-lg border border-[var(--color-border)] text-sm uppercase focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30"
                autoFocus
                onKeyDown={(e) => { if (e.key === 'Enter') void handleRenameProduct(renamingProduct) }}
              />
            </fieldset>

            <div className="flex gap-2 pt-1">
              <button onClick={() => setRenamingProduct(null)}
                className="flex-1 py-2.5 rounded-lg border border-[var(--color-border)] text-sm font-medium text-[var(--color-text-2)]">
                Cancelar
              </button>
              <button onClick={() => void handleRenameProduct(renamingProduct)}
                disabled={!renameValue.trim() || renameValue.trim() === renamingProduct}
                className="flex-1 py-2.5 rounded-lg bg-[var(--color-primary)] text-white text-sm font-medium disabled:opacity-50">
                Guardar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal de comentarios de las fotos de un producto (feed estilo IG/Facebook) ── */}
      {commentsProduct && (() => {
        const prod = lbProducts.find((p) => p.productCode === commentsProduct)
        if (!prod) return null
        const photos = prod.photos ?? []
        const withComment = photos.filter((ph) => (ph.comment ?? '').trim()).length
        return (
          <div className="ui-overlay fixed inset-0 z-[96] bg-black/55 flex items-end sm:items-center justify-center" onClick={() => setCommentsProduct(null)}>
            <div role="dialog" aria-modal="true" className="ui-sheet w-full sm:max-w-md bg-[var(--color-surface)] rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92dvh] pb-[env(safe-area-inset-bottom)] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
              {/* Cabecera */}
              <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-gray-800 truncate flex items-center gap-2">
                    <MessageCircle className="w-4 h-4 text-sky-500 flex-shrink-0" /> Comentarios
                  </h3>
                  <p className="text-[11px] text-gray-500 truncate">
                    {prod.productCode} · {withComment} de {photos.length} foto(s) con comentario
                  </p>
                </div>
                <button onClick={() => setCommentsProduct(null)} className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center flex-shrink-0">
                  <X className="w-4 h-4 text-gray-500" />
                </button>
              </div>

              {/* Feed de fotos + comentarios */}
              <div className="overflow-y-auto p-3 space-y-3 bg-gray-50">
                {photos.length === 0 ? (
                  <p className="text-sm text-gray-400 text-center py-8">Este producto aún no tiene fotos.</p>
                ) : (
                  photos.map((ph, phIdx) => {
                    const src = photoSrc(ph, 400)
                    const isEditing = prodCommentEditIdx === phIdx
                    const comment = (ph.comment ?? '').trim()
                    const when = ph.timestamp ? new Date(ph.timestamp) : null
                    return (
                      <div key={phIdx} className="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-sm">
                        {/* Imagen */}
                        {src ? (
                          <a href={src} target="_blank" rel="noopener noreferrer" className="block bg-gray-100">
                            <img src={src} alt={`Foto ${phIdx + 1}`} loading="lazy"
                              className="w-full max-h-72 object-contain"
                              onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }} />
                          </a>
                        ) : (
                          <div className="w-full h-40 flex items-center justify-center bg-gray-100 text-gray-400 text-xs">
                            🕐 Imagen subiendo…
                          </div>
                        )}

                        {/* Cuerpo: comentario */}
                        <div className="p-3 space-y-2">
                          {when && (
                            <p className="text-[10px] text-gray-400">
                              {when.toLocaleString('es-CO', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })}
                            </p>
                          )}

                          {isEditing ? (
                            <div className="space-y-2">
                              <textarea
                                value={prodCommentDraft}
                                onChange={(e) => setProdCommentDraft(e.target.value)}
                                rows={3}
                                autoFocus
                                placeholder="Escribe un comentario…"
                                className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-sky-400/40"
                              />
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={() => void handleEditProductComment(prod.productCode, phIdx, prodCommentDraft.trim())}
                                  disabled={prodCommentSaving}
                                  className="px-3 py-1.5 rounded-lg bg-sky-500 text-white text-xs font-semibold disabled:opacity-50 flex items-center gap-1.5">
                                  {prodCommentSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                                  Guardar
                                </button>
                                <button
                                  onClick={() => { setProdCommentEditIdx(null); setProdCommentDraft('') }}
                                  disabled={prodCommentSaving}
                                  className="px-3 py-1.5 rounded-lg border border-gray-200 text-xs font-medium text-gray-600 disabled:opacity-50">
                                  Cancelar
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              {comment ? (
                                <p className="text-sm text-gray-800 whitespace-pre-wrap break-words">{comment}</p>
                              ) : (
                                <p className="text-sm text-gray-400 italic">Sin comentario</p>
                              )}
                              {/* Barra de acciones estilo red social */}
                              <div className="flex items-center gap-3 pt-1 border-t border-gray-100">
                                <button
                                  onClick={() => { setProdCommentEditIdx(phIdx); setProdCommentDraft(comment) }}
                                  className="flex items-center gap-1 text-[11px] font-medium text-sky-600 hover:text-sky-700 py-1">
                                  <Edit3 className="w-3.5 h-3.5" /> {comment ? 'Editar' : 'Agregar'}
                                </button>
                                {comment && (
                                  <button
                                    onClick={() => void handleClearProductComment(prod.productCode, phIdx)}
                                    disabled={prodCommentSaving}
                                    className="flex items-center gap-1 text-[11px] font-medium text-amber-600 hover:text-amber-700 py-1 disabled:opacity-50">
                                    <X className="w-3.5 h-3.5" /> Quitar comentario
                                  </button>
                                )}
                                <button
                                  onClick={() => void handleDeleteProductPhoto(prod.productCode, phIdx)}
                                  disabled={prodCommentSaving}
                                  className="flex items-center gap-1 text-[11px] font-medium text-red-500 hover:text-red-600 py-1 ml-auto disabled:opacity-50">
                                  <Trash2 className="w-3.5 h-3.5" /> Eliminar foto
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })
                )}
              </div>

              {/* Pie */}
              <div className="px-4 py-3 border-t border-gray-200">
                <button onClick={() => setCommentsProduct(null)}
                  className="w-full py-2.5 rounded-xl bg-gray-100 text-sm font-medium text-gray-700">
                  Cerrar
                </button>
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}
