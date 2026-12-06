import { test } from 'node:test'
import assert from 'node:assert/strict'
import { headerAliases, mapLabelToColumns } from './label-to-columns.ts'

const HEADERS = ['Código', 'Descripción', 'Referencia', 'Cant. esperada', 'Lote', 'Proveedor', 'Bodega']

test('reparte «clave: valor» y «CLAVE valor» por columnas', () => {
  const raw = [
    'MABE COLOMBIA',
    'DESCRIPCIÓN: Nevera No Frost 251 L gris',
    'REF: NV-251G',
    'QTY 2',
    'Lote: L2614',
    'Proveedor: Mabe',
    '7702001045100',
    'Hecho en Colombia',
  ].join('\n')
  const { values, unused } = mapLabelToColumns(raw, HEADERS, '7702001045100', 0)
  assert.deepEqual(values, ['7702001045100', 'Nevera No Frost 251 L gris', 'NV-251G', '2', 'L2614', 'Mabe', ''])
  assert.deepEqual(unused, ['MABE COLOMBIA', 'Hecho en Colombia'])
})

test('el código escaneado siempre va en la columna de código', () => {
  const { values } = mapLabelToColumns('Código: 999', HEADERS, 'ABC', 0)
  assert.equal(values[0], 'ABC')
})

test('sin texto deja las demás columnas vacías', () => {
  const { values, unused } = mapLabelToColumns('', ['Cod', 'Desc'], 'X1', 0)
  assert.deepEqual(values, ['X1', ''])
  assert.deepEqual(unused, [])
})

test('alias por sinónimos del encabezado', () => {
  assert.ok(headerAliases('Cant. esperada').includes('qty'))
  assert.ok(headerAliases('Fecha de vencimiento').includes('exp'))
})
