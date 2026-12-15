/**
 * Correos escritos en el modal "Enviar por correo". Funciones puras + memoria de correos recientes
 * por empresa (localStorage) para volver a elegirlos con un toque.
 */
export const MAX_EMAILS = 10
const EMAIL_RE = /^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()"]{2,}$/

export const isEmail = (s: string) => s.length <= 254 && EMAIL_RE.test(s.trim().toLowerCase())

/** Separa un texto (coma, punto y coma, espacio o salto de línea) en correos en minúscula, sin repetidos. */
export function splitEmails(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))]
}

/**
 * Agrega lo escrito a la lista: devuelve la lista nueva, lo que no es un correo válido (queda en el campo)
 * y si se llegó al máximo.
 */
export function addEmails(current: string[], text: string): { list: string[]; rest: string; full: boolean } {
  const list = [...current]
  const bad: string[] = []
  let full = false
  for (const e of splitEmails(text)) {
    if (!isEmail(e)) { bad.push(e); continue }
    if (list.includes(e)) continue
    if (list.length >= MAX_EMAILS) { full = true; continue }
    list.push(e)
  }
  return { list, rest: bad.join(', '), full }
}

const recentKey = (companyId: string) => `tracer.email.recent.${companyId || 'default'}`

export function recentEmails(companyId: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(recentKey(companyId)) ?? '[]')
    return Array.isArray(v) ? v.filter((e): e is string => typeof e === 'string' && isEmail(e)).slice(0, 8) : []
  } catch { return [] }
}

export function rememberEmails(companyId: string, used: string[]): void {
  try {
    const next = [...new Set([...used, ...recentEmails(companyId)])].slice(0, 8)
    localStorage.setItem(recentKey(companyId), JSON.stringify(next))
  } catch { /* almacenamiento lleno o bloqueado: no es crítico */ }
}
