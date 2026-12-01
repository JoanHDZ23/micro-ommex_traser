import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isMarkRequest, queuedMarkKeys } from './pending-marks'

// Misma regla que `receivedKey` (received-store).
const keyOf = (code: string, rowKey: string) => {
  const c = code.trim().toLowerCase()
  return rowKey ? `${c}#${rowKey}` : c
}

const q = (body: unknown, endpoint = '/received', method = 'POST') => ({ endpoint, method, body })

test('solo cuenta cambios de marca (POST /received)', () => {
  assert.equal(isMarkRequest({ endpoint: '/received', method: 'POST' }), true)
  assert.equal(isMarkRequest({ endpoint: '/received/undo', method: 'POST' }), false)
  assert.equal(isMarkRequest({ endpoint: '/operations', method: 'POST' }), false)
})

test('marcas en cola de esta empresa y recepción → claves protegidas al refrescar', () => {
  const items = [
    q({ companyId: 'C1', scope: '', productCode: 'PDVT0001 ', rowKey: 'S1', delta: 2, opId: 'm-1' }),
    q({ companyId: 'C1', scope: '', productCode: '99-1', rowKey: 'S1:2', delta: 1 }),
    q({ companyId: 'C2', scope: '', productCode: 'X1', rowKey: 'S9', delta: 1 }), // otra empresa
    q({ companyId: 'C1', scope: 'R7', productCode: 'X2', rowKey: 'S1', delta: 1 }), // otra recepción
    q({ companyId: 'C1', scope: '', productCode: 'OP-1' }, '/operations'), // no es marca
    q({ companyId: 'C1', scope: '', productCode: '', rowKey: 'S1' }), // sin código
  ]
  assert.deepEqual(queuedMarkKeys(items, 'C1', '', keyOf), ['pdvt0001#S1', '99-1#S1:2'])
  assert.deepEqual(queuedMarkKeys(items, 'C1', 'R7', keyOf), ['x2#S1'])
})

test('cuerpo sin scope cuenta como recepción General', () => {
  assert.deepEqual(queuedMarkKeys([q({ companyId: 'C1', productCode: 'A1' })], 'C1', '', keyOf), ['a1'])
})
