import test from 'node:test'
import assert from 'node:assert/strict'
import { registroEnvioFlags } from './registro-envio.ts'

test('sin WhatsApp de Trazabilidad no se envía por WhatsApp aunque el cargo lo tenga', () => {
  assert.equal(registroEnvioFlags({ whatsappTrazabilidad: false, sendWhatsapp: true }).sendWhatsapp, false)
})

test('servidor viejo sin la clave: hereda de whatsappTrazabilidad', () => {
  assert.equal(registroEnvioFlags({ whatsappTrazabilidad: true }).sendWhatsapp, true)
})

test('el cargo puede negar WhatsApp', () => {
  assert.equal(registroEnvioFlags({ whatsappTrazabilidad: true, sendWhatsapp: false }).sendWhatsapp, false)
  assert.equal(registroEnvioFlags({ whatsappTrazabilidad: true, registroEnvio: { whatsapp: false } }).sendWhatsapp, false)
})

test('correo: permitido salvo negación explícita del cargo', () => {
  assert.equal(registroEnvioFlags({}).emailAllowed, true)
  assert.equal(registroEnvioFlags({ registroEnvio: { correo: true } }).emailAllowed, true)
  assert.equal(registroEnvioFlags({ registroEnvio: { correo: false } }).emailAllowed, false)
})

test('correo: el root o el cargo lo apagan con sendCorreo, independiente de WhatsApp', () => {
  assert.equal(registroEnvioFlags({ sendCorreo: false, registroEnvio: { correo: false } }).emailAllowed, false)
  assert.equal(registroEnvioFlags({ sendCorreo: false }).emailAllowed, false)
  const f = registroEnvioFlags({ whatsappTrazabilidad: true, sendWhatsapp: false, sendCorreo: true })
  assert.equal(f.sendWhatsapp, false); assert.equal(f.emailAllowed, true)
})
