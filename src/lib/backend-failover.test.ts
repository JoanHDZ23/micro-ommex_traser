import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MIN_API_LEVEL, isCompatibleHealth } from './backend-failover'

test('servidor con código al día: apiLevel igual o mayor al mínimo', () => {
  assert.equal(isCompatibleHealth({ status: 'ok', apiLevel: MIN_API_LEVEL }), true)
  assert.equal(isCompatibleHealth({ status: 'ok', apiLevel: MIN_API_LEVEL + 1 }), true)
  assert.equal(isCompatibleHealth({ status: 'ok', apiLevel: String(MIN_API_LEVEL) }), true, 'acepta número como texto')
})

test('servidor con código viejo: sin apiLevel o menor se trata como caído', () => {
  // Así responde hoy ommex-backend.onrender.com (código anterior al 19-nov).
  assert.equal(isCompatibleHealth({ status: 'ok', service: 'ommex-backend', timestamp: '2026-12-01T12:28:12.372Z' }), false)
  assert.equal(isCompatibleHealth({ status: 'ok', apiLevel: MIN_API_LEVEL - 1 }), false)
  assert.equal(isCompatibleHealth({ apiLevel: 'x' }), false)
  assert.equal(isCompatibleHealth(null), false)
  assert.equal(isCompatibleHealth('ok'), false)
})
