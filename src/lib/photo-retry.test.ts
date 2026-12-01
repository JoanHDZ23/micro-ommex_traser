import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_REJECTIONS, afterFailure, isReadyToUpload, isTransientError, isWeakConnection, networkBackoffMs, noteNetworkFailure,
  noteUploadSuccess, photosPerRequest,
} from './photo-retry'

test('fallos pasajeros vs rechazos del servidor', () => {
  const net = Object.assign(new Error('x'), { name: 'NetworkError' })
  assert.equal(isTransientError(net, true), true)
  assert.equal(isTransientError(Object.assign(new Error('t'), { name: 'TimeoutError' }), true), true)
  assert.equal(isTransientError(new TypeError('Failed to fetch'), true), true)
  assert.equal(isTransientError(Object.assign(new Error('503'), { status: 503 }), true), true)
  assert.equal(isTransientError(Object.assign(new Error('429'), { status: 429 }), true), true)
  assert.equal(isTransientError(Object.assign(new Error('400'), { status: 400 }), true), false)
  assert.equal(isTransientError(Object.assign(new Error('404'), { status: 404 }), true), false)
  assert.equal(isTransientError(new Error('cualquiera'), false), true, 'sin red: siempre pasajero')
})

test('la señal débil NUNCA agota los reintentos', () => {
  let s = {}
  for (let i = 0; i < 50; i++) s = afterFailure(s, true, 1000 * i)
  assert.equal((s as { uploadAttempts: number }).uploadAttempts, 0)
  // Tras 50 fallos de red sigue lista pasado 1 minuto.
  assert.equal(isReadyToUpload(s, 49_000 + 60_000), true)
  assert.equal(isReadyToUpload(s, 49_000 + 30_000), false, 'espera entre intentos')
})

test('los rechazos sí tienen tope', () => {
  let s = {}
  for (let i = 0; i < MAX_REJECTIONS; i++) s = afterFailure(s, false, 0)
  assert.equal(isReadyToUpload(s, 10 ** 12), false)
})

test('esperas tras fallos de red: 0, 5, 15, 30 s y máximo 60 s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(networkBackoffMs), [0, 5000, 15000, 30000, 60000, 60000])
  assert.equal(isReadyToUpload({}, 0), true, 'foto nueva: de inmediato')
})

test('fotos por petición según la señal', () => {
  noteUploadSuccess()
  assert.equal(photosPerRequest(3, 0, { effectiveType: '4g', downlink: 10 }), 3)
  assert.equal(photosPerRequest(3, 0, { effectiveType: '3g' }), 1)
  assert.equal(photosPerRequest(3, 0, { saveData: true }), 1)
  assert.equal(photosPerRequest(3, 0, null), 3)
  noteNetworkFailure(1_000)
  assert.equal(photosPerRequest(3, 2_000, { effectiveType: '4g' }), 1, 'fallo reciente: de 1 en 1')
  assert.equal(photosPerRequest(3, 1_000 + 11 * 60_000, { effectiveType: '4g' }), 3, 'pasados 10 min vuelve a lo normal')
  noteUploadSuccess()
  assert.equal(isWeakConnection({ downlink: 0.5 }), true)
  assert.equal(isWeakConnection({ downlink: 0 }), false)
})
