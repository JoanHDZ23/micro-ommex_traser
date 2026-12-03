import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatLabel, formatPhone, isGroupJid, loadContacts, mergeContact, normalizePhone, saveContacts } from './wa-contacts'

test('normalizePhone: celular colombiano recibe el 57; internacionales se respetan', () => {
  assert.equal(normalizePhone('300 123 4567'), '573001234567')
  assert.equal(normalizePhone('+57 300-123-4567'), '573001234567')
  assert.equal(normalizePhone('573001234567'), '573001234567')
  assert.equal(normalizePhone('0015551234567'), '15551234567')
  assert.equal(normalizePhone('+52 1 55 1234 5678'), '5215512345678')
  assert.equal(normalizePhone('12345'), '', 'muy corto')
  assert.equal(normalizePhone(''), '')
})

test('formatPhone e isGroupJid', () => {
  assert.equal(formatPhone('573001234567'), '+57 300 123 4567')
  assert.equal(formatPhone('15551234567'), '+15551234567')
  assert.ok(isGroupJid('120363407718351188@g.us'))
  assert.ok(!isGroupJid('573001234567'))
})

test('mergeContact: sin duplicados, el último va primero y conserva el nombre', () => {
  let l = mergeContact([], { name: 'Ana', to: '573001112233' })
  l = mergeContact(l, { name: 'Luis', to: '573004445566' })
  l = mergeContact(l, { name: '', to: '573001112233' })
  assert.deepEqual(l, [{ name: 'Ana', to: '573001112233' }, { name: 'Luis', to: '573004445566' }])
  assert.equal(mergeContact(l, { name: 'X', to: '573009999999' }, 2).length, 2)
})

test('chatLabel: usa el nombre del grupo cuando la etiqueta es el id', () => {
  const id = '120363407718351188@g.us'
  assert.equal(chatLabel({ label: id, to: id }, { [id]: 'Bodega Norte' }), 'Bodega Norte')
  assert.equal(chatLabel({ label: id, to: id }), 'Grupo de WhatsApp')
  assert.equal(chatLabel({ label: 'Despachos', to: id }, { [id]: 'Otro' }), 'Despachos')
  assert.equal(chatLabel({ label: '', to: '573001234567' }), '+57 300 123 4567')
})

test('loadContacts/saveContacts por empresa, ignora datos dañados', () => {
  const m = new Map<string, string>()
  const kv = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } }
  saveContacts('c1', [{ name: 'Ana', to: '573001112233' }], kv)
  assert.deepEqual(loadContacts('c1', kv), [{ name: 'Ana', to: '573001112233' }])
  assert.deepEqual(loadContacts('c2', kv), [])
  m.set('ommex:wa-contacts:c3', '{mal')
  assert.deepEqual(loadContacts('c3', kv), [])
  m.set('ommex:wa-contacts:c4', JSON.stringify([{ to: '1' }, { name: 'B', to: '3004445566' }]))
  assert.deepEqual(loadContacts('c4', kv), [{ name: 'B', to: '573004445566' }])
})
