import { useCallback, useState, useSyncExternalStore } from 'react'
import { CheckCircle2, MessageCircle } from 'lucide-react'
import { isLinkRequested, resolveLinkRequest, subscribeLinkRequest } from '../lib/wa-send'
import { WhatsAppSync } from './WhatsAppSync'
import { Modal } from './ui'

/**
 * "Vincula tu WhatsApp": aparece cuando se intenta enviar y la cuenta del
 * usuario no está vinculada o conectada. Al conectarse, el envío continúa solo.
 */
export function WhatsAppLinkGate() {
  const open = useSyncExternalStore(subscribeLinkRequest, isLinkRequested, () => false)
  const [connected, setConnected] = useState(false)

  const onStatus = useCallback((s: string) => {
    if (s !== 'open' || !isLinkRequested()) return
    setConnected(true)
    // Breve confirmación y se continúa con el envío.
    setTimeout(() => { setConnected(false); resolveLinkRequest(true) }, 900)
  }, [])

  if (!open) return null
  return (
    <Modal
      open
      onClose={() => resolveLinkRequest(false)}
      z={120}
      title="Vincula tu WhatsApp"
      icon={<MessageCircle className="w-4 h-4 text-[var(--color-wa)]" />}
      footer={
        <button type="button" onClick={() => resolveLinkRequest(false)}
          className="w-full py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-600">
          Cancelar envío
        </button>
      }
    >
      <div className="space-y-3">
        {connected ? (
          <div className="flex items-center gap-2 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
            <CheckCircle2 className="w-5 h-5" /> WhatsApp conectado. Enviando…
          </div>
        ) : (
          <p className="text-xs text-gray-600">
            Tu WhatsApp no está vinculado o se desconectó. Vincúlalo con el código QR o con tu número y el envío
            continuará automáticamente.
          </p>
        )}
        <WhatsAppSync syncOnly onStatus={onStatus} />
      </div>
    </Modal>
  )
}
