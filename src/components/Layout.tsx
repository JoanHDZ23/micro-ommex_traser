import { useEffect, useSyncExternalStore } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { ScanLine } from 'lucide-react'
import { invalidateTracerFeaturesCache, useTracerFeatures } from '../lib/tracer-features'
import { openScanLookup } from '../lib/scan-lookup'
import { resolveScanMethod } from '../lib/scan-method'
import { getSinkMode, installScanSink, sinkEnabled, subscribeSinkMode } from '../lib/scan-sink'
import { onScanDelivered } from '../lib/hardware-scanner'
import { noteKeyForTrigger, noteScanArrived } from '../lib/trigger-keys'
import { OfflineBanner } from './OfflineBanner'
import { ReadOnlyBanner } from './ReadOnlyBanner'
import { UpdateBanner } from './UpdateBanner'
import { ScanLookupModal } from './ScanLookupModal'
import { WhatsAppLinkGate } from './WhatsAppLinkGate'
import { isAllowedHostOrigin } from '../lib/host-bridge'

export function Layout() {
  const location = useLocation()
  const { scannerEnabled } = useTracerFeatures()
  // El registro (wizard) tiene una barra fija abajo: el botón sube para no taparla.
  const inWizard = location.pathname.startsWith('/wizard')

  // Captura invisible para PDAs que "escriben" el código (modo IME / llenar campo).
  const sinkMode = useSyncExternalStore(subscribeSinkMode, getSinkMode, () => 'auto' as const)
  useEffect(() => {
    if (!scannerEnabled || !sinkEnabled(sinkMode)) return
    return installScanSink()
  }, [scannerEnabled, sinkMode])

  // Aprende solo el botón SCAN de cualquier PDA: la tecla especial que llega
  // justo antes de una lectura se guarda como gatillo de este equipo.
  useEffect(() => {
    if (!scannerEnabled) return
    const onKey = (e: KeyboardEvent) => noteKeyForTrigger(e)
    window.addEventListener('keydown', onKey, true)
    const off = onScanDelivered(noteScanArrived)
    return () => { window.removeEventListener('keydown', onKey, true); off() }
  }, [scannerEnabled])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isAllowedHostOrigin(event.origin)) return
      if (event.data?.type === 'trazabilidad:refresh') {
        invalidateTracerFeaturesCache()
        window.dispatchEvent(new CustomEvent('tracer:refresh'))
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  return (
    <div className="app-shell flex flex-col">
      <UpdateBanner />
      <OfflineBanner />
      <ReadOnlyBanner />
      <main className="app-main flex-1 min-h-0 overflow-y-auto">
        <Outlet />
      </main>
      {/* Escanear desde cualquier vista: gatillo SCAN o cámara según el equipo */}
      {scannerEnabled && <button
        type="button"
        onClick={() => openScanLookup(undefined, { camera: resolveScanMethod() === 'camera' })}
        aria-label="Escanear producto"
        title="Escanear producto"
        className={`scan-fab fixed right-3 sm:right-5 z-[900] rounded-full bg-amber-600 text-white shadow-lg shadow-amber-900/20 ring-4 ring-white/70 flex items-center justify-center active:scale-95 transition ${inWizard ? 'w-12 h-12' : 'w-14 h-14'}`}
        // Si la vista tiene una barra de acciones fija abajo (registro, importar
        // o editar una tabla), el botón se apoya justo encima: su altura real se
        // publica en --wizard-bar-h (0 cuando no hay barra).
        style={inWizard
          ? { bottom: 'calc(var(--wizard-bar-h, 6rem) + 0.75rem)' }
          : { bottom: 'calc(var(--wizard-bar-h, 0px) + 1.25rem)', marginBottom: 'env(safe-area-inset-bottom)' }}
      >
        <ScanLine className="w-6 h-6" />
      </button>}
      {/* Lo que lee el escáner fuera de la base de datos: buscar y marcar */}
      {scannerEnabled && <ScanLookupModal />}
      {/* "Vincula tu WhatsApp" cuando se intenta enviar sin cuenta conectada */}
      <WhatsAppLinkGate />
    </div>
  )
}
