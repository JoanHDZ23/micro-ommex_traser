/**
 * Acceso del usuario a Trazabilidad según lo que decide el administrador de su
 * empresa en Klock (permisos por usuario).
 *
 *  - "Sin acceso" (MODULE_DENIED): se muestra una pantalla de bloqueo y NO se
 *    vuelve al inicio de sesión antiguo (que no pide credenciales).
 *  - "Solo lectura" (accessLevel 'view' / READ_ONLY): se puede consultar, pero
 *    las escrituras se bloquean ANTES de encolarse; la cola sin conexión
 *    descarta lo que el servidor rechaza con 4xx y el trabajo se perdería.
 *
 * Lógica pura + sessionStorage, para poder probarla sin navegador.
 */

export type AccessLevel = 'view' | 'edit' | 'full'

export const READ_ONLY_MESSAGE = 'Tienes acceso de solo lectura en Trazabilidad.'
export const MODULE_DENIED_MESSAGE = 'No tienes acceso a Trazabilidad. Pide acceso al administrador de tu empresa.'

const SS_LEVEL = 'ommex_tracer_access_level'
const SS_DENIED = 'ommex_tracer_access_denied'

export const ACCESS_DENIED_EVENT = 'tracer:access-denied'
export const ACCESS_CHANGED_EVENT = 'tracer:access-changed'

const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])

/** ¿Hay que bloquear esta petición en el cliente por ser de solo lectura? */
export function shouldBlockWrite(level: AccessLevel | null, method: string): boolean {
  return level === 'view' && WRITE_METHODS.has(method.toUpperCase())
}

export function parseAccessLevel(value: unknown): AccessLevel | null {
  return value === 'view' || value === 'edit' || value === 'full' ? value : null
}

function read(key: string): string | null {
  try { return sessionStorage.getItem(key) } catch { return null }
}
function write(key: string, value: string | null): void {
  try { if (value === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, value) } catch { /* modo privado */ }
}
function emit(name: string): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(name))
}

export function getAccessLevel(): AccessLevel | null {
  return parseAccessLevel(read(SS_LEVEL))
}

export function isReadOnly(): boolean {
  return getAccessLevel() === 'view'
}

export function setAccessLevel(level: AccessLevel | null): void {
  const prev = getAccessLevel()
  write(SS_LEVEL, level)
  if (prev !== level) emit(ACCESS_CHANGED_EVENT)
}

export function isAccessDenied(): boolean {
  return read(SS_DENIED) === '1'
}

/** Marca el acceso como denegado y avisa a la pantalla de bloqueo. */
export function markAccessDenied(): void {
  write(SS_DENIED, '1')
  emit(ACCESS_DENIED_EVENT)
}

/** Quita el bloqueo (p. ej. el usuario pulsa "Reintentar" tras recibir el permiso). */
export function clearAccessDenied(): void {
  write(SS_DENIED, null)
  emit(ACCESS_CHANGED_EVENT)
}
