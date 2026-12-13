/**
 * Envío de un archivo (Excel) por WhatsApp: POST /whatsapp-web/send-file.
 * Soporte detectado una vez por sesión (si el servidor responde 404, la opción se oculta).
 */
import { useEffect, useState } from 'react'
import { apiRequest } from './api'
import { getCompanyId } from './context'
import { waSend } from './wa-send'
import { XLSX_MIME } from './whatsapp-excel'

export interface WaDestination { id: string; label: string; to: string }

type Support = 'unknown' | 'yes' | 'no'
let support: Support = 'unknown'
let probing: Promise<Support> | null = null
const listeners = new Set<(s: Support) => void>()
const set = (s: Support) => { support = s; listeners.forEach((l) => l(s)) }

/** El servidor respondió 404 sin código: la ruta no existe (servidor anterior). */
export function markSendFileMissing(): void { set('no') }

/**
 * Sondea la ruta con un cuerpo vacío (el servidor lo rechaza por validación, sin enviar nada):
 * 404 = no existe; cualquier otra respuesta = existe (o no se sabe, y se deja disponible).
 */
async function probe(): Promise<Support> {
  try {
    await apiRequest('/whatsapp-web/send-file', { method: 'POST', body: {}, timeoutMs: 10_000, retryDelays: [] })
    return 'yes'
  } catch (e) {
    const err = e as { status?: number; code?: string }
    return err.status === 404 && !err.code ? 'no' : 'yes'
  }
}

/** true = el servidor admite enviar archivos; false = no (se oculta la opción); null = aún se comprueba. */
export function useWhatsAppFileSupport(active: boolean): boolean | null {
  const [value, setValue] = useState<Support>(support)
  useEffect(() => {
    listeners.add(setValue)
    return () => { listeners.delete(setValue) }
  }, [])
  useEffect(() => {
    if (!active || support !== 'unknown') return
    probing ??= probe().then((s) => { probing = null; set(s); return s })
  }, [active])
  return value === 'unknown' ? null : value === 'yes'
}

/** Destinos guardados de la empresa (grupos/chats). */
export async function loadDestinations(): Promise<WaDestination[]> {
  const companyId = getCompanyId()
  if (!companyId) return []
  const r = await apiRequest<{ destinations?: WaDestination[]; whatsappTo?: string }>(`/settings/whatsapp?companyId=${encodeURIComponent(companyId)}`)
  const list = (r.destinations ?? []).filter((d) => d?.to)
  if (list.length === 0 && r.whatsappTo) list.push({ id: 'legacy', label: 'Chat configurado', to: r.whatsappTo })
  return list
}

export interface SendFileInput { base64: string; fileName: string; caption?: string; to?: string }

/** Envía el archivo (comprueba que WhatsApp esté vinculado, crea el trabajo y espera el resultado). */
export async function sendFileToWhatsApp(input: SendFileInput): Promise<{ ok?: boolean; messageId?: string }> {
  try {
    return await waSend<{ ok?: boolean; messageId?: string }>('/whatsapp-web/send-file', {
      base64: input.base64, fileName: input.fileName, mimetype: XLSX_MIME,
      ...(input.caption?.trim() ? { caption: input.caption.trim() } : {}),
      ...(input.to ? { to: input.to } : {}),
    })
  } catch (e) {
    const err = e as { status?: number; httpStatus?: number; code?: string }
    if ((err.status ?? err.httpStatus) === 404 && !err.code) markSendFileMissing()
    throw e
  }
}
