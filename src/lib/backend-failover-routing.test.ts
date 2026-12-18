import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  FALLBACK_ORIGIN, PRIMARY_ORIGIN, activeOrigin, activeServer, backendPath, isPlatformFailure,
  failoverAllowed, preferredServer, routingFromHealth, setPreferredServer,
} from './backend-failover.ts'

const res = (status: number, type?: string) => ({ status, headers: new Headers(type ? { 'content-type': type } : {}) })

describe('backend-failover', () => {
  it('lee el servidor preferido de /health', () => {
    assert.equal(routingFromHealth({ status: 'ok', routing: { preferred: 'fallback' } }), 'fallback')
    assert.equal(routingFromHealth({ status: 'ok', routing: { preferred: 'primary' } }), 'primary')
    assert.equal(routingFromHealth({ status: 'ok' }), null, 'backend viejo sin routing')
    assert.equal(routingFromHealth({ routing: { preferred: 'otro' } }), null)
    assert.equal(routingFromHealth(null), null)
  })

  it('detecta las fallas de la plataforma Render (incluido el 503 vacío de hibernate-wake-error)', () => {
    assert.equal(isPlatformFailure(res(503)), true, '503 sin cuerpo ni tipo')
    assert.equal(isPlatformFailure(res(503, 'text/html')), true, 'servicio suspendido')
    assert.equal(isPlatformFailure(res(502, 'text/plain')), true)
    assert.equal(isPlatformFailure(res(503, 'application/json; charset=utf-8')), false, 'un 503 de nuestra app no es de la plataforma')
    assert.equal(isPlatformFailure(res(500)), false)
    assert.equal(isPlatformFailure(res(200, 'text/html')), false)
  })

  it('reconoce URLs de los dos servidores', () => {
    assert.equal(backendPath(`${PRIMARY_ORIGIN}/turnos/api/x?y=1`), '/turnos/api/x?y=1')
    assert.equal(backendPath(`${FALLBACK_ORIGIN}/health`), '/health')
    assert.equal(backendPath('https://otro.com/api'), null)
  })

  it('el servidor en uso sigue la preferencia del root', () => {
    assert.equal(preferredServer(), 'primary')
    assert.equal(activeOrigin(), PRIMARY_ORIGIN)
    setPreferredServer('fallback')
    assert.equal(preferredServer(), 'fallback')
    assert.equal(activeOrigin(), FALLBACK_ORIGIN)
    assert.equal(activeServer(), 'fallback')
    setPreferredServer('primary')
    assert.equal(activeOrigin(), PRIMARY_ORIGIN)
  })
  it('solo el panel root cambia solo de servidor; las compañías usan el elegido', () => {
    assert.equal(failoverAllowed('/root-panel'), true)
    assert.equal(failoverAllowed('/root-panel/empresas'), true)
    assert.equal(failoverAllowed('/dashboard'), false)
    assert.equal(failoverAllowed('/panel-root'), true, 'la otra dirección del panel')
    assert.equal(failoverAllowed('/root-panelx'), false)
    assert.equal(failoverAllowed('/'), false)
    assert.equal(failoverAllowed(undefined), false)
  })
})
