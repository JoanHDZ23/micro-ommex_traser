/**
 * Garantiza que la sesión de WhatsApp de la empresa esté conectada ANTES de
 * intentar enviar un registro, fotos o productos.
 *
 * Problema que resuelve: el usuario pulsaba "Compartir" / "Enviar por WhatsApp"
 * sin haber abierto el panel de sincronización, y la sesión estaba caída
 * (Render spin-down, reconexión pendiente). El envío fallaba con errores
 * confusos y no se enviaban todas las imágenes.
 *
 * Estrategia:
 *  1. Consulta el estado actual.
 *  2. Si ya está 'open', devuelve true de inmediato.
 *  3. Si no, dispara /whatsapp-web/start (reutiliza credenciales guardadas;
 *     solo pedirá QR si de verdad no hay sesión).
 *  4. Hace polling del estado hasta que quede 'open' o se agote el tiempo.
 *  5. Devuelve true si quedó conectado; false si no (quien llama decide si
 *     abrir el modal de sincronización para que el usuario escanee el QR).
 */
import { apiRequest } from './api'
import { getCompanyId, getOperatorName } from './context'

type WaStatus = 'disconnected' | 'connecting' | 'qr' | 'open'
interface StatusResp {
  status: WaStatus
  hasQr: boolean
  hasPairingCode?: boolean
  pairingCode?: string | null
  error: string | null
}

const POLL_INTERVAL_MS = 2500

/**
 * Asegura la conexión de WhatsApp.
 *
 * @param timeoutMs Tiempo máximo de espera (por defecto 25s: suficiente para
 *                  que Baileys reconecte con credenciales guardadas; si requiere
 *                  QR no va a conectar solo y devolverá false).
 * @returns true si la sesión quedó conectada, false si no.
 */
export async function ensureWhatsAppConnected(timeoutMs = 25_000): Promise<boolean> {
  const companyId = getCompanyId()
  const userId = getOperatorName()
  if (!companyId) return false

  const cq = `companyId=${encodeURIComponent(companyId)}&userId=${encodeURIComponent(userId)}`

  // 1. Estado actual.
  try {
    const s = await apiRequest<StatusResp>(`/whatsapp-web/status?${cq}`)
    if (s.status === 'open') return true
  } catch {
    // Si el backend no responde, no podemos garantizar nada.
    return false
  }

  // 2. Intentar arrancar la sesión (reutiliza credenciales guardadas).
  try {
    await apiRequest('/whatsapp-web/start', { method: 'POST', body: { companyId, userId } })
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
    } catch {
      // Error transitorio: seguimos intentando hasta el timeout.
    }
  }

  return false
}
