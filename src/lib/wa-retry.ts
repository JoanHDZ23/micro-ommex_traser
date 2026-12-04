/**
 * "Reenviar faltantes": envía SOLO las fotos que no llegaron (sin duplicar las
 * que ya están en el chat). La lógica pura está en wa-missing.ts.
 */
import { runSendInBackground, sendMany, type SendToast } from './background-send'
import { waSend, WaSendError } from './wa-send'
import { countMissing, mergeMissing, missingLabel, readMissing, type MissingSink } from './wa-missing'

export type { MissingItem, MissingSink } from './wa-missing'

/** Igual que waSend, pero anota en `sink` las fotos que faltaron (también si el envío falló). */
export async function waSendTracked<T>(endpoint: string, body: Record<string, unknown>, to: string | null, sink: MissingSink): Promise<T> {
  try {
    const r = await waSend<T>(endpoint, body)
    for (const item of readMissing(r)) sink.push({ to, item })
    return r
  } catch (err) {
    if (err instanceof WaSendError) for (const item of readMissing(err.result)) sink.push({ to, item })
    throw err
  }
}

/** Botón para el aviso: "Reenviar N foto(s) faltante(s)". */
export function missingAction(trackingCode: string, sink: MissingSink): SendToast['action'] | undefined {
  const items = mergeMissing(sink)
  const n = countMissing(items)
  if (!n) return undefined
  return { label: missingLabel(n), run: () => { retryMissingInBackground(trackingCode, items) } }
}

/** Reenvía solo las fotos faltantes (por chat y grupo), en segundo plano. */
export function retryMissingInBackground(trackingCode: string, entries: MissingSink): boolean {
  const items = mergeMissing(entries)
  const sink: MissingSink = []
  return runSendInBackground({
    channel: 'whatsapp',
    label: `${countMissing(items)} foto(s) faltante(s) de ${trackingCode}`,
    key: `wa:retry:${trackingCode}:${items.map((e) => `${e.to}|${e.item.kind}|${e.item.productCode ?? ''}|${e.item.photoIndices.join('.')}`).join(',')}`,
    chats: items.map((e) => e.to),
    run: async () => {
      const out = await sendMany(items, async ({ to, item }) => {
        const body = { trackingCode, photoIndices: item.photoIndices, ...(to ? { to } : {}) }
        const r = item.kind === 'product'
          ? await waSendTracked<{ partial?: boolean }>('/whatsapp-web/send-product', { ...body, productCode: item.productCode }, to, sink)
          : await waSendTracked<{ partial?: boolean }>('/whatsapp-web/send-photo-group', body, to, sink)
        return { partial: Boolean(r?.partial) }
      }, (ok, total) => (total === 1 ? 'Fotos faltantes enviadas' : `${ok} de ${total} grupo(s) reenviados`))
      return { ...out, action: missingAction(trackingCode, sink) }
    },
  })
}
