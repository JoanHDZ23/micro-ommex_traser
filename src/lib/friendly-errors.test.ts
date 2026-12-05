import { test } from 'node:test'
import assert from 'node:assert/strict'
import { friendlyError } from './friendly-errors'

test('traduce errores técnicos de PDF a lenguaje simple y conserva el detalle', () => {
  const f = friendlyError('Invalid PDF structure.')
  assert.equal(f.title, 'No pudimos leer este PDF')
  assert.equal(f.detail, 'Invalid PDF structure.')
})

test('reconoce falta de tabla, red y servidor', () => {
  assert.equal(friendlyError('No se encontró ninguna tabla en el documento.').title, 'No encontramos una tabla en el documento')
  assert.equal(friendlyError('Failed to fetch').title, 'Sin conexión con el servidor')
  assert.equal(friendlyError('Error 503 · Service Unavailable').title, 'El servidor no respondió')
})

test('un mensaje desconocido se muestra tal cual con el título de respaldo', () => {
  const f = friendlyError('La tabla ya existe', 'No se pudo importar')
  assert.equal(f.title, 'No se pudo importar')
  assert.equal(f.message, 'La tabla ya existe')
  assert.equal(f.detail, undefined)
})
