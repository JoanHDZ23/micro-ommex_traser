import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activeColumnFilters, filterRows, filterableColumns, foldText, matchColumnFilters } from './result-filter'

test('filtros por columna: AND entre columnas, sin tildes ni mayúsculas', () => {
  const table = rows.map((r) => r.row)
  assert.deepEqual(matchColumnFilters(table, {}), [0, 1, 2], 'sin filtros: todas')
  assert.deepEqual(matchColumnFilters(table, { 3: 'szm586' }), [0, 2])
  assert.deepEqual(matchColumnFilters(table, { 3: 'SZM586', 1: 'silla' }), [0])
  assert.deepEqual(matchColumnFilters(table, { 2: 'bogota' }), [2])
  assert.deepEqual(matchColumnFilters(table, { 2: 'santa marta' }), [1], 'varias palabras en la misma columna')
  assert.deepEqual(matchColumnFilters(table, { 3: 'qsv', 2: 'cartagena' }), [])
  assert.deepEqual(matchColumnFilters(table, { 1: '   ' }), [0, 1, 2], 'filtro vacío no cuenta')
  assert.deepEqual(activeColumnFilters({ 0: ' ', 2: 'Bogotá' }), [{ col: 2, words: ['bogota'] }])
})

const rows = [
  { rowIndex: 0, row: ['PDVT000294432', 'SILLA AUXILIAR', 'CARTAGENA', 'SZM586'] },
  { rowIndex: 1, row: ['PDVT000288673R', 'SILLA DAKOTA', 'Santa Marta', 'QSV605'] },
  { rowIndex: 2, row: ['99-38989777', 'CLOSET ATENAS', 'Bogotá', 'SZM586'] },
]

test('sin texto devuelve todo', () => {
  assert.equal(filterRows(rows, -1, '').length, 3)
  assert.equal(filterRows(rows, -1, '   ').length, 3)
})

test('cualquier columna, sin mayúsculas ni tildes', () => {
  assert.deepEqual(filterRows(rows, -1, 'szm586').map((r) => r.rowIndex), [0, 2])
  assert.deepEqual(filterRows(rows, -1, 'bogota').map((r) => r.rowIndex), [2])
  assert.deepEqual(filterRows(rows, -1, 'santa marta').map((r) => r.rowIndex), [1])
})

test('varias palabras deben estar todas (en cualquier columna)', () => {
  assert.deepEqual(filterRows(rows, -1, 'silla cartagena').map((r) => r.rowIndex), [0])
  assert.deepEqual(filterRows(rows, -1, 'silla bogota').map((r) => r.rowIndex), [])
})

test('una columna concreta', () => {
  assert.deepEqual(filterRows(rows, 2, 'mar').map((r) => r.rowIndex), [1])
  assert.deepEqual(filterRows(rows, 1, 'szm').map((r) => r.rowIndex), [], 'SZM no está en la columna 1')
})

test('columnas para el selector', () => {
  assert.deepEqual(filterableColumns(['Código', '', 'Ciudad'], rows).map((c) => c.label), ['Código', 'Columna 2', 'Ciudad', 'Columna 4'])
  assert.deepEqual(filterableColumns(['A', 'B', ''], [{ row: ['1', '2', ''] }]).map((c) => c.label), ['A', 'B'])
  assert.equal(foldText('  Bogotá '), 'bogota')
})
