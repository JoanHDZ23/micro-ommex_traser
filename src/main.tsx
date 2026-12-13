import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import { getCompanyId } from './lib/context'
import { startLocationWatch } from './lib/photo-stamp'
import { initAuth } from './lib/auth'
import { isAllowedHostOrigin, listenForHostToken } from './lib/host-bridge'
import { listenForBrand } from './lib/brand'

/** Mantiene una variable CSS con la altura REAL visible del dispositivo. */
function installAppHeightVar(): void {
  const apply = () => {
    const vv = window.visualViewport
    const height = vv?.height ?? window.innerHeight
    document.documentElement.style.setProperty('--app-height', `${Math.round(height)}px`)
  }
  apply()
  const vv = window.visualViewport
  vv?.addEventListener('resize', apply)
  vv?.addEventListener('scroll', apply)
  window.addEventListener('resize', apply)
  window.addEventListener('orientationchange', apply)
}

/**
 * Detecta errores de carga de CHUNKS del bundle (deploy nuevo con SW viejo).
 * Es estricto a propósito: NO incluye "Failed to fetch dynamically imported
 * module" genérico, porque ese mensaje también aparece cuando una librería lazy
 * puntual (OCR, scanner) no carga por red lenta DURANTE una acción del usuario
 * (p. ej. al tomar/subir fotos), y recargar ahí cerraba la vista a mitad del
 * flujo. Solo recargamos ante errores inequívocos de chunk del router.
 */
function isStaleAssetError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  return /ChunkLoadError|Loading chunk [\d]+ failed|Importing a module script failed/i.test(msg)
}

// ── Detección de entorno iframe ─────────────────────────────────────────────
// Cuando trazabilidad corre dentro del iframe del panel de turnos, ciertos
// comportamientos de la PWA (Service Worker, recarga automática) no solo no
// ayudan sino que rompen la carga: los SW están bloqueados en iframes en la
// mayoría de navegadores móviles, y un reload() desde un iframe puede dejar
// la sesión atrapada. Si window.top !== window, la app está embebida.
const isEmbeddedInIframe = (() => {
  try { return window.top !== window } catch { return true }
})()

/** Limpia el SW y los caches antes de recargar una sola vez. */
async function clearCachesAndReload(): Promise<void> {
  // No recargar si estamos dentro de un iframe (el reload puede romper la
  // sesión del host o quedar en bucle sin poder salir del iframe).
  if (isEmbeddedInIframe) return
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations()
      await Promise.all(regs.map((r) => r.unregister()))
    }
    if ('caches' in window) {
      const keys = await caches.keys()
      await Promise.all(keys.map((k) => caches.delete(k)))
    }
  } catch {
    // Aunque falle la limpieza, la recarga suele resolver si el HTML ya cambió.
  }
  window.location.reload()
}

/** Evita bucles de recarga cuando el bundle quedó viejo en caché. */
function recoverFromStaleAssets(reason: unknown): void {
  if (!isStaleAssetError(reason)) return
  if (sessionStorage.getItem('ommex_tracer_chunk_reloaded')) return
  sessionStorage.setItem('ommex_tracer_chunk_reloaded', '1')
  void clearCachesAndReload()
}

// Initialize context (captures companyId from URL before router changes it)
getCompanyId()
installAppHeightVar()

// Escucha desde ya el token que entrega el portal (Klock) por postMessage.
listenForHostToken()
// Hereda el color de la empresa que envía Klock (brand:update); sin mensaje se queda el azul.
listenForBrand((o) => isAllowedHostOrigin(o), { brand: '--color-primary', brandHover: '--color-primary-dark', brandText: '--color-primary-light', brandSoft: '--color-primary-bg', brandOn: '--color-on-primary' })

// Valida la identidad y obtiene el token de sesión. Arranca el heartbeat que
// mantiene vivo el backend mientras la app esté abierta. La sesión no expira.
// No bloquea el render.
void initAuth()

// Arranca el seguimiento de ubicación en segundo plano desde el inicio, para
// que al capturar una foto el sello GPS esté listo sin que la captura espere.
startLocationWatch()

// ── Service Worker ─────────────────────────────────────────────────────────
// vite-plugin-pwa genera /sw.js en el build. Solo lo registramos en producción
// o cuando VITE_SW_DEV=true (para pruebas locales).
// NO se registra si la app está dentro de un iframe (los SW están bloqueados en
// iframes en móviles y causan la pantalla rota).
// La sincronización offline (fotos + mutaciones encoladas) la gestiona
// OfflineBanner.tsx para evitar llamadas duplicadas.
if (!isEmbeddedInIframe && 'serviceWorker' in navigator && (import.meta.env.PROD || import.meta.env.VITE_SW_DEV === 'true')) {
  import('virtual:pwa-register').then(({ registerSW }) => {
    registerSW({
      onNeedRefresh() {
        console.info('[SW] Nueva versión disponible — se actualizará automáticamente.')
      },
      onOfflineReady() {
        console.info('[SW] App lista para funcionar sin conexión.')
        window.dispatchEvent(new CustomEvent('pwa:offline-ready'))
      },
    })
  }).catch(() => { /* dev mode sin SW */ })
}

// Si un import dinámico (chunk lazy) falla al precargar —típico tras un nuevo
// deploy mientras el Service Worker sirve el index viejo— Vite emite este
// evento. Recargamos una sola vez para traer el build nuevo y evitar la
// pantalla en blanco. (La ErrorBoundary cubre el resto de casos.)
window.addEventListener('vite:preloadError', () => {
  recoverFromStaleAssets(new Error('vite:preloadError'))
})

// Algunos WebView no disparan `vite:preloadError`; reportan el fallo como error
// global o rejection no manejada. Se cubren aquí para evitar la pantalla rota.
window.addEventListener('error', (event) => {
  // Ignora errores de CARGA de recursos (p. ej. una <img> de R2 que falla):
  // tienen `target` = el elemento y NO son errores de JS/chunks. Solo nos
  // interesan los errores de script para la recuperación por assets viejos.
  if (event.target && event.target !== window) return
  recoverFromStaleAssets(event.error ?? event.message)
})
window.addEventListener('unhandledrejection', (event) => {
  recoverFromStaleAssets(event.reason)
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
