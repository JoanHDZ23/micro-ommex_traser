import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createAutoLearner, forgetTriggers, getLearnedTriggers, isLearnableKey, isScanTrigger, isTriggerLearning, isUnnamedKey, learnTrigger,
  noteLearnScan, onLearnScan, setTriggerLearning, triggerSignature,
} from './trigger-keys'

// localStorage mínimo para node (el módulo lo lee recién al usarlo).
const mem = new Map<string, string>()
;(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, String(v)) },
  removeItem: (k: string) => { mem.delete(k) },
  clear: () => mem.clear(),
  key: () => null,
  length: 0,
} as Storage

test('firma de la tecla: keyCode, si no code, si no key', () => {
  assert.equal(triggerSignature({ keyCode: 523, key: 'Unidentified' }), 'k523')
  assert.equal(triggerSignature({ keyCode: 229, code: 'F13', key: 'F13' }), 'cF13')
  assert.equal(triggerSignature({ keyCode: 0, key: 'Scan' }), 'nScan')
  assert.equal(triggerSignature({ keyCode: 0, key: 'Unidentified' }), null)
})

test('letras, Enter, flechas y volumen nunca son el gatillo', () => {
  assert.equal(isLearnableKey({ key: 'a', keyCode: 65 }), false)
  assert.equal(isLearnableKey({ key: '7', keyCode: 55 }), false)
  assert.equal(isLearnableKey({ key: 'Enter', keyCode: 13 }), false)
  assert.equal(isLearnableKey({ key: 'ArrowDown', keyCode: 40 }), false)
  assert.equal(isLearnableKey({ key: 'AudioVolumeUp', keyCode: 175 }), false)
  assert.equal(isLearnableKey({ key: 'F9', keyCode: 120 }), true)
  assert.equal(isLearnableKey({ key: 'Unidentified', keyCode: 520 }), true)
})

test('aprender a mano: el gatillo de otro modelo queda reconocido', () => {
  forgetTriggers()
  const urovo = { key: 'Unidentified', keyCode: 520 }
  assert.equal(isScanTrigger(urovo), false)
  assert.equal(learnTrigger(urovo), 'k520')
  assert.equal(isScanTrigger(urovo), true)
  assert.deepEqual(getLearnedTriggers(), ['k520'])
  assert.equal(learnTrigger({ key: 'a', keyCode: 65 }), null, 'una letra no se guarda')
  forgetTriggers()
  assert.equal(isScanTrigger(urovo), false)
})

test('botón "sin nombre" (Unidentified, keyCode 0): solo se guarda a mano', () => {
  forgetTriggers()
  const unnamed = { key: 'Unidentified', keyCode: 0, code: '' }
  const ime = { key: 'Unidentified', keyCode: 229, code: '' }
  assert.equal(isUnnamedKey(unnamed), true)
  assert.equal(isUnnamedKey(ime), false, 'el teclado en pantalla usa 229')
  assert.equal(learnTrigger(unnamed), null, 'sin permiso explícito no se guarda')
  assert.equal(isScanTrigger(unnamed), false)
  assert.equal(learnTrigger(unnamed, { allowUnnamed: true }), 'u0')
  assert.equal(isScanTrigger(unnamed), true)
  assert.equal(isScanTrigger(ime), false, 'escribir con el teclado no abre el lector')
  assert.equal(isScanTrigger({ key: 'a', keyCode: 65 }), false)
  forgetTriggers()
})

test('modo aprender: las lecturas se avisan en vez de buscarse', () => {
  const got: string[] = []
  const off = onLearnScan((c) => got.push(c))
  setTriggerLearning(true)
  assert.equal(isTriggerLearning(), true)
  noteLearnScan('PDVT000294432')
  setTriggerLearning(false)
  off()
  noteLearnScan('otro')
  assert.deepEqual(got, ['PDVT000294432'])
  assert.equal(isTriggerLearning(), false)
})

test('aprender solo: tecla especial justo antes de la lectura', () => {
  forgetTriggers()
  const l = createAutoLearner(2500)
  l.keyDown({ key: 'F10', keyCode: 121 }, 1000)
  l.keyDown({ key: 'P', keyCode: 80 }, 1100) // los caracteres del código no borran al candidato
  assert.equal(l.scanned(1800), 'k121')
  assert.equal(isScanTrigger({ key: 'F10', keyCode: 121 }), true)
  // Demasiado tiempo entre la tecla y la lectura: no se aprende.
  l.keyDown({ key: 'F11', keyCode: 122 }, 5000)
  assert.equal(l.scanned(9000), null)
  // Gatillo ya conocido de fábrica (Chainway 293): no se duplica.
  l.keyDown({ keyCode: 293 }, 10_000)
  assert.equal(l.scanned(10_100), null)
  forgetTriggers()
})
