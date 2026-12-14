/**
 * Permisos del cargo para enviar registros. `sendWhatsapp` hereda de `whatsappTrazabilidad` si el servidor
 * aún no la envía; el correo manual queda permitido salvo que el servidor lo niegue explícitamente.
 */
export function registroEnvioFlags(feat: {
  whatsappTrazabilidad?: boolean
  sendWhatsapp?: boolean
  /** "Enviar registros por correo": la apaga el root o el cargo. */
  sendCorreo?: boolean
  registroEnvio?: { whatsapp?: boolean; correo?: boolean }
}): { sendWhatsapp: boolean; emailAllowed: boolean } {
  const parent = feat.whatsappTrazabilidad ?? false
  const own = typeof feat.sendWhatsapp === 'boolean' ? feat.sendWhatsapp : feat.registroEnvio?.whatsapp
  return {
    sendWhatsapp: parent && own !== false,
    emailAllowed: feat.sendCorreo !== false && feat.registroEnvio?.correo !== false,
  }
}
