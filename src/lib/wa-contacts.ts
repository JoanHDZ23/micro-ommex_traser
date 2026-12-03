/**
 * Contactos de WhatsApp para enviar registros a personas (no solo a grupos).
 *
 * WhatsApp Web (Baileys) no entrega la agenda del teléfono vinculado, así que
 * los contactos se escriben a mano o se toman de la agenda del dispositivo
 * (Contact Picker de Android/Chrome) y se recuerdan en este equipo.
 */

export type WaContact = { name: string; to: string }

/** Prefijo por defecto para números locales (Colombia). */
export const DEFAULT_COUNTRY = '57'
const MAX_CONTACTS = 30

/**
 * Normaliza un teléfono a dígitos en formato internacional, como lo pide el
 * backend (`573001234567`). Un celular colombiano de 10 dígitos (3xx…) recibe
 * el 57. Devuelve '' si no parece un número válido (8 a 15 dígitos).
 */
export function normalizePhone(input: string, country = DEFAULT_COUNTRY): string {
  let d = (input || '').replace(/[^\d]/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 10 && d.startsWith('3')) d = country + d
  if (d.length < 8 || d.length > 15) return ''
  return d
}

export function isGroupJid(to: string): boolean {
  return /@g\.us$/i.test((to || '').trim())
}

/** "573001234567" → "+57 300 123 4567"; otros números: "+" y los dígitos. */
export function formatPhone(to: string): string {
  const d = (to || '').replace(/@.*$/, '').replace(/[^\d]/g, '')
  if (!d) return to
  if (d.length === 12 && d.startsWith('57')) return `+57 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}`
  return `+${d}`
}

/** Agrega (o sube al inicio) un contacto, sin duplicar por número. */
export function mergeContact(list: WaContact[], c: WaContact, max = MAX_CONTACTS): WaContact[] {
  const rest = list.filter((x) => x.to !== c.to)
  const prev = list.find((x) => x.to === c.to)
  const name = c.name.trim() || prev?.name || ''
  return [{ name, to: c.to }, ...rest].slice(0, max)
}

/**
 * Nombre a mostrar de un chat guardado. Si la etiqueta es el propio id
 * (`1203…@g.us`) se usa el nombre real del grupo cuando se conoce.
 */
export function chatLabel(d: { label?: string; to: string }, groupNames: Record<string, string> = {}): string {
  const label = (d.label ?? '').trim()
  const looksRaw = !label || label === d.to || /@(g\.us|s\.whatsapp\.net)$/i.test(label)
  if (!looksRaw) return label
  if (groupNames[d.to]) return groupNames[d.to]
  if (isGroupJid(d.to)) return 'Grupo de WhatsApp'
  return formatPhone(d.to)
}

type KV = Pick<Storage, 'getItem' | 'setItem'>
const key = (companyId: string) => `ommex:wa-contacts:${companyId || 'default'}`
const store = (): KV | null => {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}

export function loadContacts(companyId: string, kv: KV | null = store()): WaContact[] {
  try {
    const raw = kv?.getItem(key(companyId))
    const arr = raw ? JSON.parse(raw) : []
    if (!Array.isArray(arr)) return []
    return arr
      .filter((c) => c && typeof c.to === 'string' && normalizePhone(c.to))
      .map((c) => ({ name: typeof c.name === 'string' ? c.name : '', to: normalizePhone(c.to) }))
  } catch { return [] }
}

/** Guarda un contacto en la lista de este equipo (lo sube al inicio). */
export function rememberContact(companyId: string, c: WaContact, kv: KV | null = store()): WaContact[] {
  const next = mergeContact(loadContacts(companyId, kv), c)
  saveContacts(companyId, next, kv)
  return next
}

export function saveContacts(companyId: string, list: WaContact[], kv: KV | null = store()): void {
  try { kv?.setItem(key(companyId), JSON.stringify(list.slice(0, MAX_CONTACTS))) } catch { /* sin espacio */ }
}
