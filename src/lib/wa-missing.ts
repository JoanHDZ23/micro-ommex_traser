/**
 * Fotos que no llegaron por WhatsApp (lógica pura, sin red): el servidor
 * informa en `missing` cuáles faltaron, por chat y por grupo.
 */

export interface MissingItem {
  label: string
  kind: 'general' | 'product'
  productCode?: string
  /** Posición de la foto en el registro (generales) o en el producto. */
  photoIndices: number[]
}

export type MissingEntry = { to: string | null; item: MissingItem }
export type MissingSink = MissingEntry[]

/** Lee `missing` de una respuesta del servidor (ignora datos mal formados). */
export function readMissing(result: unknown): MissingItem[] {
  const m = (result as { missing?: unknown } | null)?.missing
  if (!Array.isArray(m)) return []
  return m.filter((x): x is MissingItem => Boolean(x) && Array.isArray((x as MissingItem).photoIndices) && (x as MissingItem).photoIndices.length > 0)
}

/** Une las fotos faltantes del mismo grupo y chat (sin repetir). */
export function mergeMissing(entries: MissingSink): MissingSink {
  const map = new Map<string, MissingEntry>()
  for (const e of entries) {
    const k = `${e.to ?? ''}|${e.item.kind}|${e.item.productCode ?? ''}`
    const cur = map.get(k)
    if (cur) cur.item = { ...cur.item, photoIndices: [...new Set([...cur.item.photoIndices, ...e.item.photoIndices])].sort((a, b) => a - b) }
    else map.set(k, { to: e.to, item: { ...e.item, photoIndices: [...new Set(e.item.photoIndices)].sort((a, b) => a - b) } })
  }
  return [...map.values()]
}

export function countMissing(entries: MissingSink): number {
  return entries.reduce((s, e) => s + e.item.photoIndices.length, 0)
}

export function missingLabel(n: number): string {
  return `Reenviar ${n} foto(s) faltante(s)`
}
