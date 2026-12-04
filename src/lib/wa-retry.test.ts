import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countMissing, mergeMissing, missingLabel, readMissing } from './wa-missing'

test('fotos faltantes: se unen por chat y grupo sin repetir', () => {
  const merged = mergeMissing([
    { to: 'g1', item: { label: 'Producto A', kind: 'product', productCode: 'A', photoIndices: [3, 1] } },
    { to: 'g1', item: { label: 'Producto A', kind: 'product', productCode: 'A', photoIndices: [1, 4] } },
    { to: 'g2', item: { label: 'Producto A', kind: 'product', productCode: 'A', photoIndices: [1] } },
    { to: 'g1', item: { label: 'Fotos generales', kind: 'general', photoIndices: [0, 2] } },
  ])
  assert.equal(merged.length, 3)
  assert.deepEqual(merged[0].item.photoIndices, [1, 3, 4])
  assert.equal(countMissing(merged), 6)
  assert.equal(missingLabel(2), 'Reenviar 2 foto(s) faltante(s)')
})

test('readMissing ignora respuestas sin faltantes o mal formadas', () => {
  assert.deepEqual(readMissing({ photosSent: 3 }), [])
  assert.deepEqual(readMissing(null), [])
  assert.deepEqual(readMissing({ missing: [{ label: 'x', kind: 'general', photoIndices: [] }, { nope: 1 }] }), [])
  assert.equal(readMissing({ missing: [{ label: 'P', kind: 'product', productCode: 'P', photoIndices: [2] }] }).length, 1)
})
