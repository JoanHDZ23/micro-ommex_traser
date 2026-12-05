/**
 * Garantiza que la sesión de WhatsApp de la empresa esté conectada ANTES de
 * intentar enviar un registro, fotos o productos.
 *
 * Problema que resuelve: el usuario pulsaba "Compartir" / "Enviar por WhatsApp"
 * y la sesión estaba caída (Render spin-down, reconexión pendiente). El envío
 * fallaba con errores confusos y no se enviaban todas las imágenes.
 *
 * Estrategia:
 *  1. Consulta el estado actual.
 *  2. Si ya está 'open', devuelve true de inmediato.
 *  3. Si está 'qr' (requiere escanear), no va a conectar solo: devuelve false
 *     rápido para no hacer esperar al usuario.
 *  4. Si no, dispara /whatsapp-web/start (reutiliza credenciales guardadas;
 *     solo pedirá QR si de verdad no hay sesión).
 *  5. Hace polling del estado hasta que quede 'open' o se agote el tiempo.
 *  6. Devuelve true si quedó conectado; false si no (quien llama decide si
 *     abrir el panel de vinculación para que el usuario escanee el QR).
 */
import { apiRequest } from './api'
import { getCompanyId, getOperatorName } from './context'

type WaStatus = 'disconnected' | 'connecting' | 'qr' | 'open'
interface StatusResp {
  status: WaStatus
  hasQr: boolean
  linked?: boolean
  hasPairingCode?: boolean
  pairingCode?: string | null
  error: string | null
}

const POLL_INTERVAL_MS = 1500

/**
 * Asegura la conexión de WhatsApp.
 *
 * Estrategia:
 *  1. Consulta el estado actual.
 *  2. Si ya está 'open', devuelve true de inmediato.
 *  3. Si está 'qr' (requiere escanear), no va a conectar solo: devuelve false
 *     rápido para no hacer esperar al usuario.
 *  4. Si no, dispara /whatsapp-web/start (reutiliza credenciales guardadas;
 *     solo pedirá QR si de verdad no hay sesión).
 *  5. Hace polling del estado hasta que quede 'open' o se agote el tiempo.
 *
 * @param timeoutMs Tiempo máximo de espera (por defecto 30s: suficiente para
 *                  que Baileys reconecte con credenciales guardadas; si requiere
 *                  QR no va a conectar solo y devolverá false).
 * @returns true si la sesión quedó conectada, false si no.
 */
export async function ensureWhatsAppConnected(timeoutMs = 30_000): Promise<boolean> {
  const companyId = getCompanyId()
  const userId = getOperatorName()
  if (!companyId) return false

  const cq = `companyId=${encodeURIComponent(companyId)}&userId=${encodeURIComponent(userId)}`

  // 1. Estado actual.
  try {
    const s = await apiRequest<StatusResp>(`/whatsapp-web/status?${cq}`)
    if (s.status === 'open') return true
    // Si requiere QR, no conectará solo: salir rápido.
    if (s.status === 'qr') return false
    // Sin vincular: no hay nada que reconectar (se mostrará la vinculación).
    if (s.linked === false) return false
  } catch {
    // Si el backend no responde (p. ej. cold start de Render), seguimos: el
    // start a continuación puede despertarlo.
  }

  // 2. Intentar arrancar la sesión (reutiliza credenciales guardadas).
  try {
    // resumeOnly: reconecta con las credenciales guardadas; si no hay sesión
    // vinculada no abre un QR (de eso se encarga la ventana de vinculación).
    const r = await apiRequest<StatusResp>('/whatsapp-web/start', { method: 'POST', body: { companyId, userId, resumeOnly: true } })
    if (r?.status === 'open') return true
    if (r?.linked === false) return false
  } catch {
    // Si falla el start, igual hacemos polling: tal vez otra pestaña ya lo
    // arrancó o el backend lo está reconectando por su cuenta.
  }

  // 3. Polling hasta 'open' o timeout.
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
    try {
      const s = await apiRequest<StatusResp>(`/whatsapp-web/status?${cq}`)
      if (s.status === 'open') return true
      // Si requiere QR, no va a conectar solo: salir para no hacer esperar.
      if (s.status === 'qr' || s.linked === false) return false
    } catch {
      // Error transitorio: seguimos intentando hasta el timeout.
    }
  }

  return false
}
