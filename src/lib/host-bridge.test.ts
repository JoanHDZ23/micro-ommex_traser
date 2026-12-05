import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAllowedHostOrigin } from './host-bridge.ts'

test('acepta Klock en producción, sus despliegues de Vercel y localhost', () => {
  assert.equal(isAllowedHostOrigin('https://asignacion-register.vercel.app', []), true)
  assert.equal(isAllowedHostOrigin('https://asignacion-register-git-main-abc.vercel.app', []), true)
  assert.equal(isAllowedHostOrigin('http://localhost:5173', []), true)
})

test('rechaza otros orígenes salvo los configurados', () => {
  assert.equal(isAllowedHostOrigin('https://evil.vercel.app', []), false)
  assert.equal(isAllowedHostOrigin('https://asignacion-register.vercel.app.evil.com', []), false)
  assert.equal(isAllowedHostOrigin('null', []), false)
  assert.equal(isAllowedHostOrigin('https://klock.miempresa.com', ['https://klock.miempresa.com']), true)
})
