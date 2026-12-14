import { useEffect, useState } from 'react'
import { apiRequest } from './api'
import { getCompanyId, getOperatorName } from './context'
import { setScannerAllowed } from './scanner-gate'
import { inheritDataFlags } from './data-flags'
import { registroEnvioFlags } from './registro-envio'

export { inheritDataFlags, registroEnvioFlags }

export type TracerFeatures = {
  sheetsEnabled: boolean
  /** Subir documentos a la base de datos (hija de sheetsEnabled; hereda su valor si el servidor no la envía). */
  dataImport: boolean
  /** Descargar documentos y reportes (Excel, no encontrados…) y enviarlos por WhatsApp (hija de sheetsEnabled). */
  dataExport: boolean
  /** Enviar documentos (Excel) por WhatsApp (hija de sheetsEnabled; requiere también dataExport). */
  dataWhatsapp: boolean
  scannerEnabled: boolean
  activityLog: boolean
  sendEmail: boolean
  emailTo: string
  whatsappTrazabilidad: boolean
  /** El cargo puede enviar registros por WhatsApp (hija de whatsappTrazabilidad; hereda si el servidor no la envía). */
  sendWhatsapp: boolean
  /** El cargo puede enviar registros por correo de forma manual (default-on si el servidor no lo envía). */
  emailAllowed: boolean
  whatsappUnified: boolean
  whatsappAudio: boolean
  whatsappCatalog: boolean
  whatsappDocument: boolean
  markerEditor: boolean
  registrarActividad: boolean
  /** Lugares/ubicaciones: identificar dónde se hace la operación. */
  locationsEnabled: boolean
  /** Acciones del menú "+" del registro (default-on). */
  addProduct: boolean
  selectImage: boolean
  pasteImage: boolean
  /** Marca de agua en fotos (peso del root). */
  watermark: boolean
  watermarkDate: boolean
  watermarkTime: boolean
  watermarkLocation: boolean
  loading: boolean
}

let cached: TracerFeatures | null = null
let cacheCompanyId = ''
/** Los valores son por usuario (según su cargo): la caché se separa por empresa Y usuario. */
const cacheKey = (companyId: string) => `${companyId}|${getOperatorName()}`
const subscribers = new Set<() => void>()

// Canal de comunicación entre pestañas para refrescar features al instante (Req 5.8).
const refreshChannel = typeof window !== 'undefined' ? new BroadcastChannel('ommex_tracer_refresh') : null
if (refreshChannel) {
  refreshChannel.onmessage = (event) => {
    if (event.data === 'refresh') invalidateTracerFeaturesCache()
  }
}

/**
 * Invalida la caché de features y notifica a los hooks activos para que
 * vuelvan a consultar el backend. Se usa cuando el panel root envía una
 * señal de refresco por postMessage o BroadcastChannel.
 */
export function invalidateTracerFeaturesCache() {
  for (const fn of subscribers) fn()
}

/**
 * Devuelve los features de trazabilidad de la empresa (cacheados en memoria).
 * Se usa para decidir si mostrar el log de actividad o enviar por correo.
 */
export function useTracerFeatures(): TracerFeatures {
  const companyId = getCompanyId()
  const [features, setFeatures] = useState<TracerFeatures>(() => {
    if (cached && cacheCompanyId === cacheKey(companyId)) return cached
    return {
      sheetsEnabled: false, dataImport: false, dataExport: false, dataWhatsapp: false, activityLog: false, sendEmail: false, emailTo: '',
      whatsappTrazabilidad: false, sendWhatsapp: false, emailAllowed: true, whatsappUnified: false, whatsappAudio: false, whatsappCatalog: false,
      whatsappDocument: false, markerEditor: false, registrarActividad: false,
      locationsEnabled: false,
      // Acciones base: default-on mientras carga, para no "parpadear" ocultándolas.
      // El escáner también: sin red (PDA en bodega) debe seguir funcionando.
      scannerEnabled: true,
      addProduct: true, selectImage: true, pasteImage: true,
      watermark: true, watermarkDate: true, watermarkTime: true, watermarkLocation: true,
      loading: true,
    }
  })

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      if (!companyId) return
      try {
        const next = await fetchFeatures(companyId)
        if (!cancelled) setFeatures(next)
      } catch {
        if (!cancelled) setFeatures((prev) => ({ ...prev, loading: false }))
      }
    }

    // Recarga en caliente SIN borrar la caché previa: load() solo reemplaza
    // `cached` si la petición tiene éxito; ante fallo se conserva lo anterior.
    const onInvalidate = () => { void load() }
    subscribers.add(onInvalidate)
    startAutoRefresh()

    if (!companyId) {
      setFeatures({
        sheetsEnabled: false, dataImport: false, dataExport: false, dataWhatsapp: false, activityLog: false, sendEmail: false, emailTo: '',
        whatsappTrazabilidad: false, sendWhatsapp: false, emailAllowed: true, whatsappUnified: false, whatsappAudio: false, whatsappCatalog: false,
        whatsappDocument: false, markerEditor: false, registrarActividad: false,
        locationsEnabled: false,
        scannerEnabled: true,
        addProduct: true, selectImage: true, pasteImage: true,
        watermark: true, watermarkDate: true, watermarkTime: true, watermarkLocation: true,
        loading: false,
      })
      return () => { cancelled = true; subscribers.delete(onInvalidate) }
    }
    if (cached && cacheCompanyId === cacheKey(companyId)) {
      setFeatures(cached)
    } else {
      void load()
    }
    return () => { cancelled = true; subscribers.delete(onInvalidate) }
  }, [companyId])

  return features
}

/**
 * Una sola petición a la vez por empresa: con varios componentes usando el hook,
 * una invalidación ya no dispara N peticiones iguales.
 */
const inflight = new Map<string, Promise<TracerFeatures>>()
function fetchFeatures(companyId: string): Promise<TracerFeatures> {
  const running = inflight.get(cacheKey(companyId))
  if (running) return running
  const p = loadFeatures(companyId).finally(() => inflight.delete(cacheKey(companyId)))
  inflight.set(cacheKey(companyId), p)
  return p
}

/**
 * Refresco automático: al volver a la app (pestaña visible / foco) y cada
 * 60 s mientras está visible. Así un cambio hecho en Configuración o en el
 * panel root llega a TODOS los equipos (PDAs) sin cerrar sesión ni recargar.
 */
const REFRESH_EVERY_MS = 60_000
let autoRefreshOn = false
let lastRefresh = 0
function refreshIfStale(minAgeMs: number) {
  if (subscribers.size === 0) return
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  if (Date.now() - lastRefresh < minAgeMs) return
  lastRefresh = Date.now()
  invalidateTracerFeaturesCache()
}
function startAutoRefresh() {
  if (autoRefreshOn || typeof window === 'undefined') return
  autoRefreshOn = true
  lastRefresh = Date.now()
  document.addEventListener('visibilitychange', () => refreshIfStale(5_000))
  window.addEventListener('focus', () => refreshIfStale(5_000))
  window.addEventListener('online', () => refreshIfStale(0))
  setInterval(() => refreshIfStale(REFRESH_EVERY_MS - 1_000), REFRESH_EVERY_MS)
}

async function loadFeatures(companyId: string): Promise<TracerFeatures> {
        const [feat, email] = await Promise.all([
          apiRequest<{
            sheetsEnabled: boolean; activityLog: boolean; sendEmail: boolean
            dataImport?: boolean; dataExport?: boolean; dataWhatsapp?: boolean
            scannerEnabled?: boolean
            whatsappTrazabilidad?: boolean
            sendWhatsapp?: boolean
            sendCorreo?: boolean
            registroEnvio?: { whatsapp?: boolean; correo?: boolean }
            whatsappUnified?: boolean; whatsappAudio?: boolean; whatsappCatalog?: boolean
            whatsappDocument?: boolean; markerEditor?: boolean; registrarActividad?: boolean
            locationsEnabled?: boolean
            addProduct?: boolean; selectImage?: boolean; pasteImage?: boolean
            watermark?: boolean; watermarkDate?: boolean; watermarkTime?: boolean; watermarkLocation?: boolean
          }>(`/settings/features?companyId=${encodeURIComponent(companyId)}`),
          apiRequest<{ emailTo: string }>(`/settings/email?companyId=${encodeURIComponent(companyId)}`),
        ])
        const next: TracerFeatures = {
          sheetsEnabled: feat.sheetsEnabled ?? false,
          ...inheritDataFlags(feat),
          // Default-on: un backend que aún no envía la clave no apaga el escáner.
          scannerEnabled: feat.scannerEnabled ?? true,
          activityLog: feat.activityLog ?? false,
          sendEmail: feat.sendEmail ?? false,
          emailTo: email.emailTo ?? '',
          whatsappTrazabilidad: feat.whatsappTrazabilidad ?? false,
          ...registroEnvioFlags(feat),
          whatsappUnified: feat.whatsappUnified ?? false,
          whatsappAudio: feat.whatsappAudio ?? false,
          whatsappCatalog: feat.whatsappCatalog ?? false,
          whatsappDocument: feat.whatsappDocument ?? false,
          markerEditor: feat.markerEditor ?? false,
          registrarActividad: feat.registrarActividad ?? false,
          locationsEnabled: feat.locationsEnabled ?? false,
          // Acciones base: default-on (si el backend no las envía, se asumen activas).
          addProduct: feat.addProduct ?? true,
          selectImage: feat.selectImage ?? true,
          pasteImage: feat.pasteImage ?? true,
          watermark: feat.watermark ?? true,
          watermarkDate: feat.watermarkDate ?? true,
          watermarkTime: feat.watermarkTime ?? true,
          watermarkLocation: feat.watermarkLocation ?? true,
          loading: false,
        }
        cached = next
        cacheCompanyId = cacheKey(companyId)
        setScannerAllowed(next.scannerEnabled)
        return next
}

