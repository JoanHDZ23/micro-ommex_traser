import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  base64Size, blobToBase64, defaultCaption, describeSendError, formatBytes, resolveDestination, sanitizeFileName, selectColumns,
  type ExportPrep,
} from './whatsapp-excel.ts'

const prep: ExportPrep = {
  headers: ['Código', 'Cliente', 'Teléfono', 'Cantidad marcada'],
  rows: [['A1', 'Ana', '300', '2'], ['B2', 'Beto', '311', '']],
  markedRows: new Set([0]),
  boldMarkedColumn: 3,
  textColumns: new Set([0, 2]),
  baseName: 'x',
  originalWidth: 3,
}

test('selectColumns quita columnas sensibles y reubica índices', () => {
  const s = selectColumns(prep, [3, 0, 1])
  assert.deepEqual(s.headers, ['Código', 'Cliente', 'Cantidad marcada'])
  assert.deepEqual(s.rows[0], ['A1', 'Ana', '2'])
  assert.equal(s.boldMarkedColumn, 2)
  assert.deepEqual([...s.textColumns!], [0])
  assert.deepEqual([...s.markedRows], [0])
})

test('selectColumns: sin la columna de cantidad no hay negrita', () => {
  assert.equal(selectColumns(prep, [0, 1]).boldMarkedColumn, undefined)
})

test('nombre de archivo seguro con .xlsx', () => {
  assert.equal(sanitizeFileName('Mi tabla/2026: v1'), 'Mi tabla_2026_ v1.xlsx')
  assert.equal(sanitizeFileName('  reporte.XLSX '), 'reporte.xlsx')
  assert.equal(sanitizeFileName('???'), '_.xlsx')
  assert.equal(sanitizeFileName('   '), 'documento.xlsx')
  assert.ok(sanitizeFileName('a'.repeat(200)).length <= 85)
})

test('base64 y tamaños', async () => {
  assert.equal(await blobToBase64(new Blob([new Uint8Array([1, 2, 3, 250])])), 'AQID+g==')
  assert.equal(base64Size(3), 4)
  assert.equal(base64Size(4), 8)
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB')
})

test('mensaje por defecto', () => {
  assert.equal(defaultCaption('Inventario', 'Todo', 1), 'Tabla "Inventario": 1 fila.')
  assert.equal(defaultCaption('Inventario', 'Marcados', 12), 'Tabla "Inventario" (marcados): 12 filas.')
})

test('errores del envío: cada caso con su mensaje y si se puede reintentar', () => {
  assert.equal(describeSendError({ status: 413, code: 'FILE_TOO_LARGE' }).kind, 'too-large')
  assert.equal(describeSendError({ httpStatus: 415 }).kind, 'unsupported')
  const f = describeSendError({ status: 403, code: 'FEATURE_DISABLED' })
  assert.equal(f.kind, 'forbidden'); assert.equal(f.retry, false)
  assert.equal(describeSendError({ httpStatus: 429 }).kind, 'rate-limit')
  const d = describeSendError({ status: 409, code: 'WHATSAPP_DISCONNECTED' })
  assert.equal(d.kind, 'disconnected'); assert.equal(d.retry, true)
  assert.equal(describeSendError({ status: 404 }).kind, 'not-deployed')
  assert.equal(describeSendError({ name: 'NetworkError', message: 'x' }).kind, 'network')
  const u = describeSendError(new Error('El envío está tardando más de lo normal. Revisa el chat de WhatsApp antes de reenviar.'))
  assert.equal(u.ambiguous, true); assert.equal(u.retry, false)
  const o = describeSendError(new Error('Error 500 · TypeError: x is undefined'))
  assert.equal(o.kind, 'other'); assert.doesNotMatch(o.message, /TypeError|500/)
})

test('errores nuevos del servidor: destino no permitido, 502, 503 y espera del límite', () => {
  assert.equal(describeSendError({ status: 403, code: 'DESTINATION_NOT_ALLOWED' }).kind, 'no-destination')
  assert.equal(describeSendError({ status: 400, code: 'NO_DESTINATION' }).retry, false)
  assert.equal(describeSendError({ status: 502, code: 'WHATSAPP_SEND_FAILED' }).retry, true)
  assert.equal(describeSendError({ status: 503, code: 'SETTINGS_UNAVAILABLE' }).kind, 'unavailable')
  assert.match(describeSendError({ status: 429, code: 'RATE_LIMITED', details: { retryAfterSeconds: 1500 } }).message, /25 min/)
})

test('destino: número escrito manda sobre el guardado; inválido da error', () => {
  const norm = (s: string) => s.replace(/\D/g, '').length >= 8 ? '57' + s.replace(/\D/g, '') : ''
  assert.deepEqual(resolveDestination('', '', norm), {})
  assert.deepEqual(resolveDestination('123@g.us', '', norm), { to: '123@g.us' })
  assert.deepEqual(resolveDestination('123@g.us', '3001234567', norm), { to: '573001234567' })
  assert.match(resolveDestination('', '12', norm).error!, /no es válido/)
})
