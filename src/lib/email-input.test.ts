import assert from 'node:assert/strict'
import { test } from 'node:test'
const m = await import('./email-input.ts')

test('splitEmails: separadores, minúscula y sin repetidos', () => {
  assert.deepEqual(m.splitEmails('Ana@X.co, juan@y.com;ana@x.co\npedro@z.org'), ['ana@x.co', 'juan@y.com', 'pedro@z.org'])
})

test('addEmails: agrega los válidos y deja los inválidos en el campo', () => {
  const r = m.addEmails(['ana@x.co'], 'juan@y.com, malo@, ana@x.co')
  assert.deepEqual(r.list, ['ana@x.co', 'juan@y.com'])
  assert.equal(r.rest, 'malo@')
  assert.equal(r.full, false)
})

test('addEmails: respeta el máximo', () => {
  const many = Array.from({ length: m.MAX_EMAILS }, (_, i) => `u${i}@x.co`)
  const r = m.addEmails(many, 'otro@x.co')
  assert.equal(r.list.length, m.MAX_EMAILS)
  assert.equal(r.full, true)
})

test('isEmail', () => {
  assert.equal(m.isEmail('a@b.co'), true)
  assert.equal(m.isEmail('a@b'), false)
  assert.equal(m.isEmail('sin arroba'), false)
})
