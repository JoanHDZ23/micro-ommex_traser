/**
 * Filtro de la lista de coincidencias del lector: deja las filas que contienen
 * el texto en CUALQUIER columna (col = -1) o en una columna concreta.
 * Sin distinguir mayúsculas ni tildes; varias palabras deben estar todas.
 */
export interface FilterableRow { row?: unknown[] }

/** Minúsculas y sin tildes, para comparar "Cartagena" con "CARTAGENA" o "Bogotá" con "bogota". */
export function foldText(v: unknown): string {
  return String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
}

export function filterRows<T extends FilterableRow>(items: T[], col: number, text: string): T[] {
  const words = foldText(text).split(/\s+/).filter(Boolean)
  if (words.length === 0) return items
  return items.filter((it) => {
    const cells = it.row ?? []
    const hay = col >= 0 ? foldText(cells[col]) : cells.map(foldText).join(' \u0001 ')
    return words.every((w) => hay.includes(w))
  })
}

/** Columnas que vale la pena ofrecer en el selector: con encabezado o con algún dato. */
export function filterableColumns(headers: string[], items: FilterableRow[]): Array<{ index: number; label: string }> {
  const n = Math.max(headers.length, ...items.map((it) => it.row?.length ?? 0), 0)
  const out: Array<{ index: number; label: string }> = []
  for (let i = 0; i < n; i++) {
    const label = String(headers[i] ?? '').trim()
    const hasData = items.some((it) => String(it.row?.[i] ?? '').trim())
    if (label || hasData) out.push({ index: i, label: label || `Columna ${i + 1}` })
  }
  return out
}
