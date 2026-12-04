import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

/** Versión de este build: la app la compara con /version.json para avisar de una nueva. */
const APP_VERSION = new Date().toISOString()

/** Escribe /version.json en el build (no lo precacha el Service Worker). */
function versionFile(): Plugin {
  return {
    name: 'ommex-version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version: APP_VERSION }) })
    },
  }
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  plugins: [
    react(),
    tailwindcss(),
    versionFile(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,           // lo hacemos manualmente en main.tsx
      workbox: {
        // Precacha todo el shell de la app (JS/CSS/HTML)
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        globIgnores: ['**/pdf.worker*'],  // too large, skip
        skipWaiting: true,
        clientsClaim: true,
        // Límite por archivo: 8 MB (chunks grandes de la app)
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        runtimeCaching: [
          // Cache-first para imágenes de R2/GitHub (fotos de operaciones)
          {
            urlPattern: /^https:\/\/(raw\.githubusercontent\.com|.*\.r2\.cloudflarestorage\.com|pub-.*\.r2\.dev)/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'operation-photos',
              expiration: { maxEntries: 300, maxAgeSeconds: 7 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          // Network-first para la API (usa cache solo si hay error de red).
          // Matchea tanto la ruta relativa /api (dev) como la URL absoluta de producción.
          {
            // Incluye el Render principal y el alternativo (failover). /health
            // se excluye: la sonda de failover necesita la respuesta REAL, no
            // una copia cacheada que ocultaría que el principal está caído.
            // Tampoco tablas (/sheets) ni marcas (/received): con el servidor
            // lento (>8 s) el SW devolvía una copia VIEJA y la descarga salía
            // sin los últimos cambios. La app ya guarda su propia copia offline.
            //
            // EXCLUSIÓN CRÍTICA: envíos de WhatsApp (/whatsapp-web/send*) y
            // subidas de fotos (upload-batch, photo-batch, /photo) son POST
            // LARGOS (pueden durar 30-120 s enviando muchas imágenes). El
            // `networkTimeoutSeconds: 8` del SW los cortaba: al no haber
            // respuesta en 8s, el SW intentaba caché (miss para POST) y
            // devolvía un error de red ("Sin conexión a internet") aunque el
            // servidor SÍ estaba procesando el envío. Estos endpoints pasan
            // DIRECTO a la red, con su timeout propio en api.ts (900s WhatsApp,
            // 180s fotos).
            urlPattern: ({ url }) =>
              !url.pathname.endsWith('/health') &&
              !/\/(sheets|received)(\/|$)/.test(url.pathname) &&
              !/\/whatsapp-web\/send/.test(url.pathname) &&
              !/(upload-batch|photo-batch|\/photo(\?|$))/.test(url.pathname) && (
                url.pathname.startsWith('/api') ||
                url.hostname === 'ommex-backend.onrender.com' ||
                url.hostname === 'ommex-backend-2ea0.onrender.com'
              ),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-responses',
              networkTimeoutSeconds: 8,
              expiration: { maxEntries: 200, maxAgeSeconds: 48 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          // Cache-first para Google Drive thumbnails
          {
            urlPattern: /^https:\/\/lh3\.googleusercontent\.com/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'drive-thumbnails',
              expiration: { maxEntries: 200, maxAgeSeconds: 3 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
      manifest: {
        name: 'Ommex Tracer',
        short_name: 'Tracer',
        description: 'Registro fotográfico de operaciones de trazabilidad',
        theme_color: '#1e3a5f',
        background_color: '#ffffff',
        display: 'standalone',
        orientation: 'any',
        lang: 'es',
        start_url: '/',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
    }),
  ],
  build: {
    target: ['chrome87', 'safari13', 'firefox78', 'edge88'],
  },
  server: {
    port: 5174,
    proxy: {
      // El front local usa el backend UNIFICADO DE RENDER, no el local.
      // El backend expone cada dominio bajo su prefijo (/turnos, /trazabilidad,
      // /academia), así que reescribimos /api → /trazabilidad/api. Al ir por
      // proxy, el navegador sigue viendo el mismo origen (sin CORS).
      '/api': {
        target: 'https://ommex-backend.onrender.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, '/trazabilidad/api'),
        // Margen amplio: cubre el cold start del plan Free de Render.
        timeout: 120_000,
      },
    },
  },
})
