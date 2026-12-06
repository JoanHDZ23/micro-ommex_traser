import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeCsv, parseFileLocally } from './local-tables.ts'

const csv = (bytes: Uint8Array) => new File([bytes], 'pedido.csv', { type: 'text/csv' })

test('CSV en UTF-8 sin BOM conserva tildes y eñes', async () => {
  const t = await parseFileLocally(csv(new TextEncoder().encode('Código,Descripción\nA1,Pequeño\n')))
  assert.deepEqual(t.headers, ['Código', 'Descripción'])
  assert.equal(t.rows[0][1], 'Pequeño')
})

test('CSV de Excel en Windows-1252 separado por punto y coma', async () => {
  const t = await parseFileLocally(csv(new Uint8Array(Buffer.from('Código;Descripción\nA1;Niño\n', 'latin1'))))
  assert.deepEqual(t.headers, ['Código', 'Descripción'])
  assert.equal(t.rows[0][1], 'Niño')
})

test('decodeCsv quita el BOM', () => {
  assert.equal(decodeCsv(new Uint8Array([0xef, 0xbb, 0xbf, 0x41])), 'A')
})
