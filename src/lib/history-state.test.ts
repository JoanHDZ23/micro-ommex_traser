import assert from 'node:assert/strict'
import { test } from 'node:test'
const h = await import('./history-state.ts')

function memStore() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } }
}

test('URL ↔ estado: solo se escriben los valores usados; la página 1 no', () => {
  const s = { page: 2, type: 'ENTRANTE', date: '2026-12-14', operator: 'Ana', product: '' }
  const p = h.toUrl(s)
  assert.equal(p.toString(), 'pagina=2&tipo=ENTRANTE&fecha=2026-12-14&operador=Ana')
  assert.deepEqual(h.fromUrl(p), s)
  assert.equal(h.toUrl(h.EMPTY_HISTORY_STATE).toString(), '')
})

test('valores inválidos de la URL se descartan', () => {
  const s = h.fromUrl(new URLSearchParams('pagina=-3&fecha=ayer&operador=' + 'x'.repeat(500)))
  assert.equal(s.page, 1)
  assert.equal(s.date, '')
  assert.equal(s.operator.length, 120)
  assert.equal(h.fromUrl(new URLSearchParams('pagina=abc')).page, 1)
})

test('"Volver al historial" sin parámetros recupera la página y los filtros guardados en la pestaña', () => {
  const store = memStore()
  h.save('c1', { page: 2, type: 'SALIENTE', date: '', operator: 'Luis', product: '', lastOpened: 'OP-9' }, store)
  assert.deepEqual(h.initialState(new URLSearchParams(), 'c1', store), { page: 2, type: 'SALIENTE', date: '', operator: 'Luis', product: '', lastOpened: 'OP-9' })
  // Otra empresa no comparte el estado
  assert.deepEqual(h.initialState(new URLSearchParams(), 'c2', store), h.EMPTY_HISTORY_STATE)
})

test('la URL manda sobre lo guardado, pero se conserva la última operación abierta', () => {
  const store = memStore()
  h.save('c1', { page: 5, type: 'X', date: '', operator: '', product: '', lastOpened: 'OP-1' }, store)
  assert.deepEqual(h.initialState(new URLSearchParams('pagina=3'), 'c1', store), { page: 3, type: '', date: '', operator: '', product: '', lastOpened: 'OP-1' })
})

test('almacenamiento dañado o ausente: estado vacío sin errores', () => {
  const broken = { getItem: () => '{no json', setItem: () => { throw new Error('lleno') } }
  assert.deepEqual(h.initialState(new URLSearchParams(), 'c1', broken), h.EMPTY_HISTORY_STATE)
  h.save('c1', h.EMPTY_HISTORY_STATE, broken)
  assert.deepEqual(h.initialState(new URLSearchParams(), 'c1', null), h.EMPTY_HISTORY_STATE)
})
