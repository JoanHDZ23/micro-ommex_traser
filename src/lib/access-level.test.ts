import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseAccessLevel, shouldBlockWrite } from './access-level.ts'

test('solo lectura bloquea escrituras y deja pasar lecturas', () => {
  assert.equal(shouldBlockWrite('view', 'POST'), true)
  assert.equal(shouldBlockWrite('view', 'patch'), true)
  assert.equal(shouldBlockWrite('view', 'DELETE'), true)
  assert.equal(shouldBlockWrite('view', 'GET'), false)
})

test('edit, full o sin dato no bloquean (comportamiento de hoy)', () => {
  assert.equal(shouldBlockWrite('edit', 'POST'), false)
  assert.equal(shouldBlockWrite('full', 'DELETE'), false)
  assert.equal(shouldBlockWrite(null, 'POST'), false)
})

test('parseAccessLevel ignora valores desconocidos', () => {
  assert.equal(parseAccessLevel('view'), 'view')
  assert.equal(parseAccessLevel('admin'), null)
  assert.equal(parseAccessLevel(undefined), null)
})
