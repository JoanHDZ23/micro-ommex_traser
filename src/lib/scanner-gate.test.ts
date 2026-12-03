import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isScannerAllowed, setScannerAllowed, subscribeScannerAllowed } from './scanner-gate'

test('scanner-gate: encendido por defecto y avisa solo cuando cambia', () => {
  assert.equal(isScannerAllowed(), true)
  let calls = 0
  const off = subscribeScannerAllowed(() => { calls++ })
  setScannerAllowed(true)
  assert.equal(calls, 0, 'sin cambio no avisa')
  setScannerAllowed(false)
  assert.equal(isScannerAllowed(), false)
  assert.equal(calls, 1)
  off()
  setScannerAllowed(true)
  assert.equal(calls, 1, 'tras desuscribir no avisa')
  assert.equal(isScannerAllowed(), true)
})
