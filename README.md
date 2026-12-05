# Ommex Tracer (trazabilidad fotográfica)

PWA en React 19 + Vite 6 + Tailwind 4. Sirve para registrar operaciones (recepción, despacho, traslado) con fotos selladas (hora y GPS), escaneo de códigos (cámara, PDA o lector), OCR, conteo contra Excel o Google Sheets y envío de evidencias por WhatsApp o correo. Funciona sin conexión: guarda en IndexedDB, mantiene una cola de sincronización y reintenta las fotos.

Normalmente se usa **embebida como iframe dentro de Klock** (`Asignacion-register`), en la sección Trazabilidad. Su backend es `/trazabilidad/api` del backend unificado (`back/backend`).

## Cómo correrlo

```bash
npm ci
npm run dev        # Vite; usa VITE_API_URL de .env.development (/api con proxy) o la que definas
npm test           # pruebas de lógica pura (node --test)
npm run build      # tsc -b + vite build + downlevel de CSS
```

CI (`.github/workflows/ci.yml`) ejecuta `npm ci`, `npm test` y `npm run build`.

## Identidad y sesión

1. Klock abre el iframe con `?companyId&user&role&mfeConfig`. Esos datos solo se usan para la interfaz y para el modo sin conexión.
2. Tracer pide el token al portal con `postMessage({ type: 'tracer:need-token' })`. Klock responde `tracer:token` **solo** a la ventana del iframe y a un origen de Tracer. Tracer acepta la respuesta solo si viene del `window.parent` y de un origen permitido (`src/lib/host-bridge.ts`).
3. El token se canjea en `POST /auth/exchange`, que devuelve una sesión "verificada": empresa y rol los decide el servidor.
4. Si Tracer no está embebido o el canje falla, se usa el flujo antiguo `POST /auth/session`. Ese respaldo existe mientras dura la migración y el backend lo desactiva con `TRAZABILIDAD_LEGACY_SESSION=false`.

Enlace público de un registro: `/share/:trackingCode?s=<firma>`, sin sesión. La firma se obtiene de `GET /operations/:code/share-link`.

## Variables de entorno (Vercel)

| Variable | Uso |
|---|---|
| `VITE_API_URL` | Base de la API de trazabilidad (producción: `https://ommex-backend.onrender.com/trazabilidad/api`, ver `.env.production`) |
| `VITE_BACKEND_PRIMARY_ORIGIN` / `VITE_BACKEND_FALLBACK_ORIGIN` | Servidor principal y de respaldo del failover (por defecto, los dos servicios de Render) |
| `VITE_HOST_ORIGINS` | Orígenes extra del portal que embebe Tracer, separados por comas (p. ej. un dominio propio de Klock). Ya se aceptan `https://asignacion-register.vercel.app`, sus despliegues de Vercel y localhost |
| `VITE_SW_DEV` | `true` para registrar el Service Worker en desarrollo |

## Despliegue

Vercel (`vercel.json`): build `npm run build`, salida `dist/` y reescritura SPA. La cabecera CSP `frame-ancestors` controla qué sitios pueden embeber Tracer.
