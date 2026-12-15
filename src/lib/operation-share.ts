/**
 * Envío de un registro completo por WhatsApp o correo, en segundo plano.
 * Lo usan el registro (WizardPage) y el detalle (OperationDetailPage).
 */
import { apiRequest } from './api'
import { runSendInBackground, sendMany } from './background-send'
import { missingAction, waSendTracked, type MissingSink } from './wa-retry'

type OperationSendResult = {
  message?: string; partial?: boolean; sent?: number; failedParts?: number
  photosSent?: number; photosTotal?: number; shortfalls?: Array<{ label: string; missing: number }>
}

/**
 * Envía el registro por WhatsApp. `tos` vacío = chat por defecto del backend.
 * Regresa de inmediato; el resultado se avisa con una notificación flotante.
 */
export function sendOperationWhatsAppInBackground(trackingCode: string, tos: string[], headerFields?: string[]): boolean {
  const targets: Array<string | null> = tos.length ? tos : [null]
  return runSendInBackground({
    channel: 'whatsapp',
    label: `Registro ${trackingCode}`,
    key: `wa:op:${trackingCode}:${targets.join(',')}`,
    chats: targets,
    run: async () => {
      // Resumen de fotos del último envío (para la notificación).
      let photos = ''
      let missing = ''
      const sink: MissingSink = []
      const out = await sendMany(
        targets,
        async (to) => {
          const r = await waSendTracked<OperationSendResult>('/whatsapp-web/send-operation', {
            trackingCode, ...(to ? { to } : {}), ...(headerFields ? { headerFields } : {}),
          }, to, sink)
          if (typeof r?.photosTotal === 'number') photos = `${r.photosSent ?? 0} de ${r.photosTotal} foto(s)`
          const lack = (r?.shortfalls ?? []).filter((s) => s.missing > 0)
          if (lack.length) missing = `Faltaron: ${lack.map((s) => `${s.label} (${s.missing})`).join(', ')}.`
          return { partial: Boolean(r?.partial) }
        },
        (ok, total, partial) => {
          const base = total === 1 && targets[0] === null ? 'Enviado al chat configurado' : `${ok} de ${total} chat(s)`
          const withPhotos = photos ? `${base} · ${photos}` : base
          return partial > 0 ? `${withPhotos}${missing ? ` · ${missing}` : ' (contenido parcial)'}` : withPhotos
        },
        { parallel: true },
      )
      // Botón para reenviar SOLO las fotos que no llegaron.
      return { ...out, action: missingAction(trackingCode, sink) }
    },
  })
}

/** Envía el registro por correo a los correos escritos (o, sin ellos, al de la empresa), en segundo plano. */
export function sendOperationEmailInBackground(trackingCode: string, emails?: string[]): boolean {
  const list = emails?.filter(Boolean) ?? []
  return runSendInBackground({
    channel: 'email',
    label: `Registro ${trackingCode}`,
    key: `mail:op:${trackingCode}:${list.join(',')}`,
    run: async () => {
      const r = await apiRequest<{ message?: string; to?: string }>(`/operations/${trackingCode}/send-email`, {
        method: 'POST', ...(list.length ? { body: { to: list } } : {}),
      })
      const to = r?.to ?? (list.length ? list.join(', ') : undefined)
      return { status: 'success', message: to ? `a ${to}` : (r?.message ?? 'Correo enviado') }
    },
  })
}
