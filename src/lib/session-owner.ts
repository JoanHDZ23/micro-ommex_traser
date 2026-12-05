/**
 * ¿La sesión guardada sigue siendo del usuario que tiene abierta la app?
 * (Lógica pura, sin navegador, para poder probarla.)
 *
 * Junto al token se guarda el "dueño": empresa|usuario|rol tal como los
 * entregó el portal al crear la sesión. Si en la misma pestaña entra otra
 * persona (p. ej. una PDA compartida: A cierra sesión en Klock y entra B), el
 * dueño cambia y la sesión se descarta. Antes, en las sesiones verificadas solo
 * se comparaba la empresa y B seguía trabajando con la sesión (y el rol) de A.
 */

export interface TokenIdentity {
  companyId: string
  user: string
  role: string
  verified: boolean
}

export interface PortalIdentity {
  companyId: string
  user: string
  role: string
}

/** Clave estable del usuario del portal (recortada, como la guarda el servidor). */
export function ownerKey(p: PortalIdentity): string {
  return [p.companyId, p.user, p.role].map((s) => String(s ?? '').trim()).join('|')
}

/**
 * true si el token guardado ya no corresponde al usuario actual y debe
 * descartarse (se crea una sesión nueva).
 *  - storedOwner: dueño guardado junto al token (null si el token es de una
 *    versión anterior de la app, que no lo guardaba).
 */
export function shouldDiscardToken(id: TokenIdentity | null, storedOwner: string | null, current: PortalIdentity): boolean {
  const cid = String(current.companyId ?? '').trim()
  if (!cid) return false // sin identidad del portal no se puede comparar
  if (!id || id.companyId !== cid) return true
  if (storedOwner !== null) return storedOwner !== ownerKey(current)
  // Token sin dueño guardado (versión anterior): una sesión verificada no se
  // puede atribuir con seguridad → se descarta y se canjea de nuevo. Una legacy
  // lleva el usuario/rol del portal en el propio token.
  if (id.verified) return true
  return id.user !== String(current.user ?? '').trim() || id.role !== String(current.role ?? '').trim()
}
