import { test } from 'node:test'
import assert from 'node:assert/strict'
import { brandCss, parseBrandMessage } from './brand.ts'

const set = { brand: '#0E7C66', brandHover: '#0B614F', brandOn: '#FFFFFF', brandText: '#0D735E', brandSoft: 'rgba(14,124,102,0.08)' }
const ok = { type: 'brand:update', v: 1, companyId: 'c1', mode: 'light', tokens: { light: set, dark: set } }

test('acepta un mensaje válido y uno de restablecer', () => {
  assert.ok(parseBrandMessage(ok))
  assert.deepEqual(parseBrandMessage({ ...ok, tokens: null }), { mode: 'light', tokens: null })
})
test('ignora tipos, versiones y valores inválidos', () => {
  assert.equal(parseBrandMessage({ ...ok, type: 'otro' }), null)
  assert.equal(parseBrandMessage({ ...ok, v: 2 }), null)
  assert.equal(parseBrandMessage({ ...ok, tokens: { light: { ...set, brand: 'red;}body{display:none' }, dark: set } }), null)
  assert.equal(parseBrandMessage({ ...ok, tokens: { light: { ...set, brandSoft: 'url(x)' }, dark: set } }), null)
  assert.equal(parseBrandMessage(null), null)
})
test('genera CSS con las variables de la app', () => {
  const css = brandCss({ light: set, dark: set }, { brand: '--a', brandHover: '--b', brandOn: '--c', brandText: '--d', brandSoft: '--e' })
  assert.match(css, /--a:#0E7C66;/)
  assert.equal(brandCss(null, { brand: '', brandHover: '', brandOn: '', brandText: '', brandSoft: '' }), '')
})
