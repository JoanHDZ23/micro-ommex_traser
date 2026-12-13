import assert from 'node:assert/strict'
import { test } from 'node:test'
// tracer-features importa el cliente HTTP (usa window al cargarse): se prueba la lógica pura aislada.
const mod = await import('./data-flags.ts')

test('dataImport/dataExport heredan sheetsEnabled si el servidor no las envía', () => {
  assert.deepEqual(mod.inheritDataFlags({ sheetsEnabled: true }), { dataImport: true, dataExport: true, dataWhatsapp: true })
  assert.deepEqual(mod.inheritDataFlags({ sheetsEnabled: false }), { dataImport: false, dataExport: false, dataWhatsapp: false })
  assert.deepEqual(mod.inheritDataFlags({}), { dataImport: false, dataExport: false, dataWhatsapp: false })
})

test('valores explícitos mandan, pero nunca sin la principal', () => {
  assert.deepEqual(mod.inheritDataFlags({ sheetsEnabled: true, dataImport: false, dataExport: true }), { dataImport: false, dataExport: true, dataWhatsapp: true })
  assert.deepEqual(mod.inheritDataFlags({ sheetsEnabled: false, dataImport: true, dataExport: true }), { dataImport: false, dataExport: false, dataWhatsapp: false })
})
