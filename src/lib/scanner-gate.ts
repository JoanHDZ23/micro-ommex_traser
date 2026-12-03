/**
 * Interruptor global del escáner (función `scannerEnabled` de la empresa).
 *
 * Vive aparte y sin dependencias para que el lector (hardware-scanner) no
 * importe la capa de API. `tracer-features` lo actualiza al cargar las
 * funciones; encendido por defecto (sin red o con backend viejo sigue activo).
 */
let allowed = true
const listeners = new Set<() => void>()

export function isScannerAllowed(): boolean {
  return allowed
}

export function setScannerAllowed(value: boolean): void {
  if (allowed === value) return
  allowed = value
  for (const l of listeners) l()
}

export function subscribeScannerAllowed(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
