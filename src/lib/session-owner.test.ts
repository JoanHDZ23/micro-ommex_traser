import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ownerKey, shouldDiscardToken } from './session-owner'

const A = { companyId: 'c1', user: 'Ana', role: 'admin' }
const B = { companyId: 'c1', user: 'Beto', role: 'operativo' }
// Sesión verificada: el nombre lo pone el servidor (puede diferir del portal).
const verifiedTokenOfA = { companyId: 'c1', user: 'Ana María Pérez', role: 'admin', verified: true }

test('PDA compartida: si entra otro usuario de la misma empresa, la sesión se descarta', () => {
  assert.equal(shouldDiscardToken(verifiedTokenOfA, ownerKey(A), B), true)
})

test('el mismo usuario conserva su sesión verificada aunque el nombre del servidor sea otro', () => {
  assert.equal(shouldDiscardToken(verifiedTokenOfA, ownerKey(A), A), false)
  assert.equal(shouldDiscardToken(verifiedTokenOfA, ownerKey(A), { ...A, user: ' Ana ' }), false, 'espacios no cuentan')
})

test('otra empresa o rol distinto descarta', () => {
  assert.equal(shouldDiscardToken(verifiedTokenOfA, ownerKey(A), { ...A, companyId: 'c2' }), true)
  assert.equal(shouldDiscardToken(verifiedTokenOfA, ownerKey(A), { ...A, role: 'operativo' }), true)
})

test('token de una versión anterior (sin dueño guardado)', () => {
  assert.equal(shouldDiscardToken(verifiedTokenOfA, null, A), true, 'verificada sin dueño: se vuelve a canjear')
  const legacy = { companyId: 'c1', user: 'Ana', role: 'admin', verified: false }
  assert.equal(shouldDiscardToken(legacy, null, A), false)
  assert.equal(shouldDiscardToken(legacy, null, B), true)
})

test('sin identidad del portal no se descarta; token ilegible sí', () => {
  assert.equal(shouldDiscardToken(verifiedTokenOfA, ownerKey(A), { companyId: '', user: '', role: '' }), false)
  assert.equal(shouldDiscardToken(null, ownerKey(A), A), true)
})
