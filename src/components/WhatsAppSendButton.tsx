import { useState, type ReactNode } from 'react'
import { Send, Loader2, CheckCircle2 } from 'lucide-react'
import { apiRequest } from '../lib/api'
import { notifyToast, runSendInBackground, sendMany } from '../lib/background-send'
import { getCompanyId } from '../lib/context'
import { waSend } from '../lib/wa-send'
import { missingAction, waSendTracked, type MissingSink } from '../lib/wa-retry'
import { ensureWhatsAppConnected } from '../lib/ensure-whatsapp-connected'
import { Modal } from './ui'
import { EMPTY_PENDING, WaContactsPicker, commitPending, pendingTo, useGroupNames, type PendingContact } from './WaContactsPicker'
import { chatLabel, formatPhone, isGroupJid } from '../lib/wa-contacts'

/**
 * Botón de envío por WhatsApp REUTILIZABLE.
 *
 * Donde se coloque, envía por WhatsApp lo que describa su `target`:
 *  - 'photo'   → una foto/nota/audio/documento por índice (si es nota, el backend la manda como texto).
 *  - 'album'   → un grupo de fotos (álbum) por sus índices.
 *  - 'product' → un producto completo (álbum + datos).
 *  - 'photos'  → varios mensajes seleccionados (cada uno por su índice).
 *
 * Siempre resuelve a qué chat(s) enviar: si hay varios configurados abre un
 * selector; además permite escribir otro número para enviar SIN guardarlo.
 */

export type SendTarget =
  | { kind: 'photo'; trackingCode: string; photoIndex: number }
  | { kind: 'album'; trackingCode: string; photoIndices: number[] }
  | { kind: 'product'; trackingCode: string; productCode: string }
  | { kind: 'photos'; trackingCode: string; photoIndices: number[] }
  // Selección mixta: varios mensajes (por índice) y/o varios productos (por code).
  | { kind: 'mixed'; trackingCode: string; photoIndices: number[]; productCodes: string[] }

interface WaDest { id: string; label: string; to: string }

interface Props {
  target: SendTarget
  /** Contenido del botón (por defecto "Enviar"). */
  children?: ReactNode
  /** Clases del botón (para adaptarlo a cada lugar). */
  className?: string
  title?: string
  disabled?: boolean
  /**
   * @deprecated El progreso y el resultado ahora se muestran en la notificación
   * flotante (envío en segundo plano). Se ignora; se conserva por compatibilidad.
   */
  onResult?: (msg: string) => void
  /** Se llama en cuanto el envío queda en marcha (segundo plano), p. ej. para salir del modo selección. */
  onSent?: () => void
  /** Se llama con el mensaje final cuando hubo al menos un envío exitoso. */
  onSuccess?: (msg: string) => void
  /** Se llama con el mensaje final cuando no hubo éxitos. */
  onError?: (msg: string) => void
  /**
   * Se invoca si WhatsApp no se pudo conectar automáticamente (requiere QR).
   * El padre debería abrir el panel de vinculación de WhatsApp.
   */
  onRequireSync?: () => void
}

export function WhatsAppSendButton({
  target, children, className, title, disabled, onSent, onSuccess, onError, onRequireSync,
}: Props) {
  // Solo mientras se cargan los chats (el envío en sí corre en segundo plano).
  const [picking, setPicking] = useState(false)
  // Mientras se asegura la conexión de WhatsApp antes de enviar.
  const [connecting, setConnecting] = useState(false)
  // Selector de destino(s).
  const [modal, setModal] = useState<{ open: boolean; options: WaDest[]; resolve: ((tos: string[] | null) => void) | null }>(
    { open: false, options: [], resolve: null },
  )
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [manual, setManual] = useState<PendingContact>(EMPTY_PENDING)
  const groupNames = useGroupNames(getCompanyId() ?? '', modal.open)

  /** Carga destinos y resuelve a qué chat(s) enviar (abre el modal siempre). */
  const pickDestinations = async (): Promise<string[] | null | undefined> => {
    const companyId = getCompanyId()
    if (!companyId) return undefined
    try {
      const r = await apiRequest<{ destinations?: WaDest[]; whatsappTo?: string }>(
        `/settings/whatsapp?companyId=${encodeURIComponent(companyId)}`,
      )
      const opts = (r.destinations ?? []).filter((d) => d?.to)
      if (opts.length === 0 && r.whatsappTo) opts.push({ id: 'legacy', label: 'Chat configurado', to: r.whatsappTo })
      // Nada preseleccionado: el usuario marca los chats a los que quiere enviar.
      setSelected(new Set())
      setManual(EMPTY_PENDING)
      return await new Promise<string[] | null>((resolve) => setModal({ open: true, options: opts, resolve }))
    } catch {
      return undefined
    }
  }

  const confirmDest = () => {
    const tos = new Set(selected)
    const m = commitPending(getCompanyId() ?? '', manual)
    if (m) tos.add(m)
    modal.resolve?.([...tos])
    setManual(EMPTY_PENDING)
    setModal({ open: false, options: [], resolve: null })
  }
  const cancelDest = () => {
    modal.resolve?.(null)
    setManual(EMPTY_PENDING)
    setModal({ open: false, options: [], resolve: null })
  }
  const toggle = (to: string) => setSelected((prev) => { const n = new Set(prev); n.has(to) ? n.delete(to) : n.add(to); return n })

  /**
   * Envía por WhatsApp UNA sola vez.
   *
   * Estos endpoints NO son idempotentes: reintentar tras un error/timeout
   * duplicaba el mensaje y las fotos en el chat (el servidor seguía enviando
   * aunque el cliente abortara). Por eso no se reintenta aquí: se envía una vez
   * con el margen amplio configurado en api.ts (y el backend deduplica).
   */
  const sendOnce = async (endpoint: string, body: Record<string, unknown>): Promise<void> => {
    // Verifica que el WhatsApp esté conectado y envía como trabajo del servidor.
    await waSend(endpoint, body)
  }

  /** Ejecuta un envío a un chat concreto (o default del backend si to=null). */
  const sendOne = async (to: string | null, t: SendTarget, sink: MissingSink): Promise<{ partial?: boolean } | void> => {
    const toBody = to ? { to } : {}
    if (t.kind === 'product') {
      // Anota las fotos que no llegaron para ofrecer "Reenviar faltantes".
      return waSendTracked<{ partial?: boolean }>('/whatsapp-web/send-product', { trackingCode: t.trackingCode, productCode: t.productCode, ...toBody }, to, sink)
    } else if (t.kind === 'album') {
      return waSendTracked<{ partial?: boolean }>('/whatsapp-web/send-photo-group', { trackingCode: t.trackingCode, photoIndices: t.photoIndices, ...toBody }, to, sink)
    } else if (t.kind === 'photos') {
      for (const idx of t.photoIndices) {
        await sendOnce('/whatsapp-web/send-photo', { trackingCode: t.trackingCode, photoIndex: idx, ...toBody })
      }
    } else if (t.kind === 'mixed') {
      for (const idx of t.photoIndices) {
        await sendOnce('/whatsapp-web/send-photo', { trackingCode: t.trackingCode, photoIndex: idx, ...toBody })
      }
      for (const code of t.productCodes) {
        await sendOnce('/whatsapp-web/send-product', { trackingCode: t.trackingCode, productCode: code, ...toBody })
      }
    } else {
      await sendOnce('/whatsapp-web/send-photo', { trackingCode: t.trackingCode, photoIndex: t.photoIndex, ...toBody })
    }
  }

  /** Texto corto de lo que se envía, para la notificación flotante. */
  const describeTarget = (t: SendTarget): string => {
    if (t.kind === 'product') return `Producto ${t.productCode}`
    if (t.kind === 'album') return `Álbum de ${t.photoIndices.length} foto(s)`
    if (t.kind === 'photos') return `${t.photoIndices.length} mensaje(s)`
    if (t.kind === 'mixed') {
      const parts: string[] = []
      if (t.photoIndices.length) parts.push(`${t.photoIndices.length} mensaje(s)`)
      if (t.productCodes.length) parts.push(`${t.productCodes.length} producto(s)`)
      return parts.join(' y ') || 'Selección'
    }
    return 'Mensaje'
  }
  const targetKey = (t: SendTarget): string => {
    if (t.kind === 'product') return `product:${t.productCode}`
    if (t.kind === 'photo') return `photo:${t.photoIndex}`
    if (t.kind === 'mixed') return `mixed:${t.photoIndices.join(',')}|${t.productCodes.join(',')}`
    return `${t.kind}:${t.photoIndices.join(',')}`
  }

  const handleClick = async () => {
    if (picking || connecting) return
    let tos: string[] | null | undefined
    setPicking(true)
    try { tos = await pickDestinations() } catch {
      notifyToast('error', 'No se pudieron cargar los chats de WhatsApp', undefined, 'whatsapp'); return
    } finally { setPicking(false) }
    if (tos === null) return // canceló
    if (tos !== undefined && tos.length === 0) {
      notifyToast('error', 'No hay destino de WhatsApp', 'Configura un chat en Configuración o escribe un número.', 'whatsapp'); return
    }
    // Asegura que la sesión de WhatsApp esté conectada antes de enviar.
    // Si no se pudo reconectar sola, avisa y ofrece abrir la vinculación
    // (así se evita que el envío falle y no se envíen todas las imágenes).
    setConnecting(true)
    const connected = await ensureWhatsAppConnected()
    setConnecting(false)
    if (!connected) {
      notifyToast(
        'error',
        'WhatsApp no conectado',
        'No se pudo reconectar la sesión de WhatsApp. Toca para abrir la vinculación y volver a conectar.',
        'whatsapp',
        { label: 'Abrir vinculación', run: () => onRequireSync?.() },
      )
      return
    }
    const targets = tos && tos.length ? tos : [null]
    // Se captura el destino AHORA: si la pantalla cambia, el envío no se altera.
    const t = target
    const label = describeTarget(t)
    // El envío corre en segundo plano: la app sigue usable y una notificación
    // flotante avisa el resultado. La selección se libera de inmediato.
    runSendInBackground({
      channel: 'whatsapp',
      label,
      key: `wa:${t.trackingCode}:${targetKey(t)}:${targets.join(',')}`,
      run: async () => {
        const sink: MissingSink = []
        const out = await sendMany(targets, (to) => sendOne(to, t, sink), (ok) => `${ok} chat(s)`)
        return { ...out, action: missingAction(t.trackingCode, sink) }
      },
      chats: targets,
      // El resultado se muestra en la notificación flotante; los callbacks
      // quedan para quien necesite reaccionar (no se repite el mensaje).
      onDone: (o) => {
        if (o.status === 'error') onError?.(o.message)
        else onSuccess?.(o.message)
      },
    })
    onSent?.()
  }

  const manualTo = pendingTo(manual)
  const total = selected.size + (manualTo && !selected.has(manualTo) ? 1 : 0)

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={disabled || picking || connecting}
        title={title ?? 'Enviar por WhatsApp'}
        className={className ?? 'flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--color-wa)] text-white text-[11px] font-semibold hover:bg-[var(--color-wa-dark)] disabled:opacity-50'}
      >
        {picking || connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
        {children ?? (connecting ? 'Conectando…' : 'Enviar')}
      </button>

      {/* Selector de chats destino */}
      <Modal
        open={modal.open}
        onClose={cancelDest}
        z={97}
        title="¿A qué chats enviar?"
        icon={<Send className="w-4 h-4 text-[var(--color-wa)]" />}
        footer={
          <div className="flex items-center gap-2">
            <button onClick={cancelDest} className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600">Cancelar</button>
            <button onClick={confirmDest} disabled={total === 0}
              className="flex-1 py-2.5 rounded-xl bg-[var(--color-wa)] text-white font-semibold text-sm disabled:opacity-50 flex items-center justify-center gap-2">
              <Send className="w-4 h-4" /> Enviar ({total})
            </button>
          </div>
        }
      >
        <div className="space-y-2">
          {modal.options.length === 0 && (
            <p className="text-[12px] text-gray-500 bg-gray-50 border border-gray-100 rounded-lg px-3 py-2">
              No hay chats guardados. Elige un contacto o escribe un número abajo.
            </p>
          )}
          {modal.options.length > 0 && (
            <p className="text-[11px] font-semibold text-gray-500 uppercase">Grupos y chats guardados</p>
          )}
          {modal.options.map((d) => {
            const on = selected.has(d.to)
            return (
              <button key={d.id} onClick={() => toggle(d.to)}
                className={`w-full flex items-center gap-3 p-3 rounded-xl border transition-colors text-left ${on ? 'border-[var(--color-wa)] bg-emerald-50' : 'border-gray-200 hover:bg-gray-50'}`}>
                <div className={`w-5 h-5 rounded border flex items-center justify-center flex-shrink-0 ${on ? 'bg-[var(--color-wa)] border-[var(--color-wa)]' : 'border-gray-300'}`}>
                  {on && <CheckCircle2 className="w-4 h-4 text-white" />}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-800 truncate">{chatLabel(d, groupNames)}</p>
                  <p className="text-[11px] text-gray-400 truncate">{isGroupJid(d.to) ? 'Grupo' : formatPhone(d.to)}</p>
                </div>
              </button>
            )
          })}
          <WaContactsPicker companyId={getCompanyId() ?? ''} selected={selected} onSelectedChange={setSelected}
            pending={manual} onPendingChange={setManual} />
        </div>
      </Modal>
    </>
  )
}
