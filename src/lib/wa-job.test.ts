import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ensureReady, looksDisconnected, runWaJob, WaSendError, type JobView, type WaStatus } from './wa-job'

class NetErr extends Error {}
class NotFound extends Error {}

function deps(post: unknown, polls: Array<JobView | Error>) {
  let t = 0
  const calls = { polls: 0 }
  return {
    calls,
    d: {
      post: async () => post,
      poll: async () => {
        const v = polls[Math.min(calls.polls++, polls.length - 1)]
        if (v instanceof Error) throw v
        return v
      },
      sleep: async (ms: number) => { t += ms },
      now: () => t,
      isNetworkError: (e: unknown) => e instanceof NetErr,
      isNotFound: (e: unknown) => e instanceof NotFound,
    },
  }
}

test('el trabajo sigue aunque se caiga la red al consultar', async () => {
  const { d, calls } = deps({ jobId: 'j1', state: 'running' }, [
    { state: 'running' }, new NetErr('sin red'), new NetErr('sin red'), { state: 'done', result: { photosSent: 17 } },
  ])
  assert.deepEqual(await runWaJob(d), { photosSent: 17 })
  assert.equal(calls.polls, 4)
})

test('error del servidor llega con su mensaje', async () => {
  const { d } = deps({ jobId: 'j1' }, [{ state: 'error', httpStatus: 502, result: { message: 'WhatsApp no está conectado' } }])
  await assert.rejects(runWaJob(d), (e: unknown) => e instanceof WaSendError && e.httpStatus === 502 && /no está conectado/.test(e.message))
})

test('servidor antiguo (respuesta directa) y trabajo perdido', async () => {
  assert.deepEqual(await runWaJob(deps({ sent: 3 }, []).d), { sent: 3 })
  const { d } = deps({ jobId: 'j1' }, [new NotFound(), new NotFound(), new NotFound()])
  await assert.rejects(runWaJob(d), /No se pudo confirmar/)
})

test('ensureReady: conectado, reconecta solo o pide vincular', async () => {
  const run = async (seq: WaStatus[], linkResult = true) => {
    let i = 0
    let asked = false
    const ok = await ensureReady({
      status: async () => seq[Math.min(i++, seq.length - 1)],
      start: async () => {},
      sleep: async () => {},
      requestLink: async () => { asked = true; return linkResult },
    })
    return { ok, asked }
  }
  assert.deepEqual(await run(['open']), { ok: true, asked: false })
  assert.deepEqual(await run(['disconnected', 'connecting', 'open']), { ok: true, asked: false }, 'sesión guardada')
  assert.deepEqual(await run(['disconnected', 'qr'], false), { ok: false, asked: true }, 'sin sesión: vincular')
  assert.deepEqual(await run(['qr'], true), { ok: true, asked: true })
})

test('looksDisconnected reconoce los avisos de WhatsApp sin conexión', () => {
  assert.ok(looksDisconnected('WhatsApp no está conectado. Escanea el QR.'))
  assert.ok(looksDisconnected('Connection Closed'))
  assert.ok(!looksDisconnected('Operación no encontrada.'))
})
