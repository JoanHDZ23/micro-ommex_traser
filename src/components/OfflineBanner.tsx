/**
 * OfflineBanner — barra de estado de conexión y sincronización.
 *
 * - Muestra "Sin red" cuando el dispositivo está offline.
 * - Muestra "N cambio(s) pendiente(s)" y el botón Sincronizar al reconectar.
 * - Al montar: si ya hay pendientes y hay red, inicia sync automático.
 * - Al reconectar (evento 'online'): inicia sync automático.
 * - Deduplicado con main.tsx: el flush ocurre UNA sola vez aquí.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, RefreshCw, Wifi, WifiOff } from 'lucide-react'
import { count as queueCount, flush, type QueuedRequest } from '../lib/sync-queue'
import { uploadPendingInBackground, countPendingUploads, hasFailedUploads, resetPendingForRetry } from '../lib/photo-cache'
import { withTimeout } from '../lib/upload-chunks'
import { apiRequest } from '../lib/api'

export function OfflineBanner() {
  const [isOnline, setIsOnline] = useState(navigator.onLine)
  const [pending, setPending]   = useState(0)      // cola de mutaciones + fotos pendientes
  const [failedPhotos, setFailedPhotos] = useState(false) // alguna foto agotó reintentos
  const [syncing, setSyncing]   = useState(false)
  const [syncMsg, setSyncMsg]   = useState<string | null>(null)
  const [discarded, setDiscarded] = useState(0)   // items descartados por error HTTP
  const syncingRef = useRef(false)                  // guard contra doble flush

  const refreshCount = useCallback(async () => {
    try {
      const [q, photos, failed] = await Promise.all([
        queueCount().catch(() => 0),
        countPendingUploads().catch(() => 0),
        hasFailedUploads().catch(() => false),
      ])
      setPending(q + photos)
      setFailedPhotos(failed)
    } catch { /* IDB no listo */ }
  }, [])

  /** Sincroniza fotos pendientes y cola de mutaciones. Idempotente.
   *  Con `force` (reintento manual) reinicia el backoff de las fotos fallidas. */
  const autoSync = useCallback(async (force = false) => {
    if (syncingRef.current) return
    syncingRef.current = true
    setSyncing(true)
    setSyncMsg(null)
    setDiscarded(0)
    let discardCount = 0
    // Pantalla encendida mientras se envía: si la PDA se apaga sola, Android
    // suspende la página y la subida se corta a medias.
    let wake: { release: () => Promise<void> } | null = null
    try {
      const wl = (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock
      if (wl && document.visibilityState === 'visible') wake = await wl.request('screen').catch(() => null)
    } catch { /* sin soporte */ }
    try {
      // Reintento manual: reinicia el backoff para subir ya mismo.
      if (force) { try { await resetPendingForRetry() } catch { /* noop */ } }
      // 1. Fotos capturadas offline → photo-cache → backend
      // Con tiempo máximo: una subida colgada ya no bloquea la sincronización
      // hasta recargar la página (sigue en el siguiente ciclo).
      const uploadedPhotos = await withTimeout(uploadPendingInBackground(
        (url, opts) => apiRequest(url as string, opts as { method: string; body?: unknown }),
      ), 6 * 60_000).catch(() => 0)
      // 2. Mutaciones encoladas → sync-queue → backend
      const result = await flush(
        (ep, opts) => apiRequest(ep, opts),
        (sent, total) => setSyncMsg(`Sincronizando ${sent + 1} / ${total}…`),
        (_item: QueuedRequest, _err: unknown) => { discardCount++ },
      )
      setDiscarded(discardCount)
      const total = uploadedPhotos + result.sent
      if (total > 0) {
        setSyncMsg(`✓ ${total} elemento(s) sincronizado(s)${discardCount > 0 ? ` · ${discardCount} rechazado(s)` : ''}`)
        setTimeout(() => setSyncMsg(null), 5000)
      } else if (discardCount > 0) {
        setSyncMsg(`⚠ ${discardCount} cambio(s) rechazado(s) por el servidor`)
        setTimeout(() => setSyncMsg(null), 8000)
      } else {
        setSyncMsg(null)
      }
    } catch {
      setSyncMsg('No se pudo sincronizar. Reintentando cuando haya red.')
    } finally {
      try { await wake?.release() } catch { /* ya liberado */ }
      syncingRef.current = false
      setSyncing(false)
      await refreshCount()
    }
  }, [refreshCount])

  // Pide al navegador que NO borre el almacenamiento del equipo (fotos sin
  // enviar) cuando le falte espacio. Chrome lo concede a apps instaladas/usadas.
  useEffect(() => {
    try { void navigator.storage?.persist?.().catch(() => false) } catch { /* sin soporte */ }
  }, [])

  useEffect(() => {
    // Al montar: refrescar el conteo y, si ya hay pendientes con red, sincronizar.
    void refreshCount().then(async () => {
      if (navigator.onLine) {
        const [q, photos] = await Promise.all([queueCount().catch(() => 0), countPendingUploads().catch(() => 0)])
        if (q + photos > 0) void autoSync()
      }
    })

    const handleOnline  = () => { setIsOnline(true);  void autoSync() }
    const handleOffline = () => { setIsOnline(false) }
    const handleEnqueue = () => { void refreshCount() }
    // Fotos que no se pudieron enviar desde el registro: reintento pronto, sin recargar.
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    const handlePhotoPending = () => {
      void refreshCount()
      if (retryTimer) clearTimeout(retryTimer)
      retryTimer = setTimeout(() => { if (navigator.onLine) void autoSync() }, 8000)
    }

    // Al volver a la app (la PDA suspende la página con la pantalla apagada) o
    // cuando cambia la señal (Wi-Fi ↔ datos, mejora la cobertura): se reintenta
    // enseguida en vez de esperar al siguiente ciclo de 30 s.
    const syncIfPending = () => {
      if (!navigator.onLine || syncingRef.current) return
      void Promise.all([queueCount().catch(() => 0), countPendingUploads().catch(() => 0)])
        .then(([q, photos]) => { if (q + photos > 0) void autoSync() })
        .catch(() => {})
    }
    const handleVisible = () => { if (document.visibilityState === 'visible') syncIfPending() }
    const conn = (navigator as unknown as { connection?: EventTarget }).connection
    document.addEventListener('visibilitychange', handleVisible)
    conn?.addEventListener?.('change', syncIfPending)

    window.addEventListener('online',  handleOnline)
    window.addEventListener('offline', handleOffline)
    // Evento disparado por api.ts cuando encola una mutation offline
    window.addEventListener('sync-queue:enqueued', handleEnqueue)
    // Evento disparado cuando se cachea una foto que quedó pendiente de subir.
    window.addEventListener('photo-cache:pending', handleEnqueue)
    // Lo emite el registro cuando una tanda no terminó de subir.
    window.addEventListener('photo-cache:retry-soon', handlePhotoPending)

    // Poll cada 30 s para detectar pendientes en conexiones intermitentes
    const poll = setInterval(() => {
      void refreshCount()
      // Si hay pendientes (cola o fotos) y hay red, intentar sync silencioso
      if (navigator.onLine && !syncingRef.current) {
        void Promise.all([queueCount().catch(() => 0), countPendingUploads().catch(() => 0)])
          .then(([q, photos]) => { if (q + photos > 0) void autoSync() })
          .catch(() => {})
      }
    }, 30_000)

    return () => {
      document.removeEventListener('visibilitychange', handleVisible)
      conn?.removeEventListener?.('change', syncIfPending)
      window.removeEventListener('online',  handleOnline)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('sync-queue:enqueued', handleEnqueue)
      window.removeEventListener('photo-cache:pending', handleEnqueue)
      window.removeEventListener('photo-cache:retry-soon', handlePhotoPending)
      if (retryTimer) clearTimeout(retryTimer)
      clearInterval(poll)
    }
  }, [autoSync, refreshCount])

  // No mostrar nada si está online, sin pendientes y sin mensaje
  if (isOnline && pending === 0 && !syncMsg) return null

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed top-0 inset-x-0 z-[200] flex items-center justify-between gap-2 px-4 py-2 text-xs font-medium shadow-sm transition-all ${
        isOnline
          ? (discarded > 0 || failedPhotos)
            ? 'bg-amber-500 text-white'
            : 'bg-emerald-600 text-white'
          : 'bg-amber-500 text-white'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        {isOnline
          ? discarded > 0
            ? <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
            : <Wifi className="w-3.5 h-3.5 flex-shrink-0" />
          : <WifiOff className="w-3.5 h-3.5 flex-shrink-0" />}
        <span className="truncate">
          {syncMsg
            ? syncMsg
            : isOnline
              ? pending > 0
                ? failedPhotos
                  ? `${pending} elemento(s) sin enviar — toca Reintentar`
                  : `${pending} elemento(s) pendiente(s) de sincronizar`
                : '¡Conectado!'
              : pending > 0
                ? `Sin red · ${pending} elemento(s) guardado(s) — se enviarán al reconectar`
                : 'Sin red · los cambios se guardan automáticamente'}
        </span>
      </div>

      <div className="flex items-center gap-2 flex-shrink-0">
        {isOnline && pending > 0 && !syncing && (
          <button
            onClick={() => void autoSync(true)}
            className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/20 hover:bg-white/30 transition-colors text-[11px] font-semibold"
          >
            <RefreshCw className="w-3 h-3" /> {failedPhotos ? 'Reintentar' : 'Sincronizar'}
          </button>
        )}
        {syncing && (
          <span className="flex items-center gap-1 text-[11px]">
            <RefreshCw className="w-3 h-3 animate-spin" /> Sincronizando…
          </span>
        )}
        {syncMsg?.startsWith('✓') && !syncing && (
          <CheckCircle2 className="w-3.5 h-3.5" />
        )}
      </div>
    </div>
  )
}
