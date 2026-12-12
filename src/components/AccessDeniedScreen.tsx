import { useState } from 'react'
import { Lock, RefreshCw } from 'lucide-react'
import { MODULE_DENIED_MESSAGE } from '../lib/access-level'
import { retryAfterDenied } from '../lib/auth'

/**
 * Pantalla de bloqueo cuando el administrador de la empresa quitó Trazabilidad
 * a este usuario. No ofrece entrar de otra forma: solo reintentar (por si ya
 * le dieron acceso) o volver al portal.
 */
export function AccessDeniedScreen() {
  const [busy, setBusy] = useState(false)
  const [stillDenied, setStillDenied] = useState(false)

  const retry = async () => {
    setBusy(true)
    setStillDenied(false)
    try {
      const token = await retryAfterDenied()
      if (token) window.location.reload()
      else setStillDenied(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="flex items-center justify-center p-4 bg-[var(--color-bg)]"
      style={{ minHeight: 'var(--app-height, 100dvh)', paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
    >
      <main
        role="alert"
        aria-labelledby="access-denied-title"
        className="w-full max-w-sm rounded-2xl p-6 space-y-4 shadow-xl text-center bg-[var(--color-surface)] border border-[var(--color-border)]"
      >
        <div className="w-16 h-16 rounded-2xl mx-auto flex items-center justify-center bg-[var(--color-primary-bg)] text-[var(--color-primary)]">
          <Lock className="w-8 h-8" aria-hidden="true" />
        </div>
        <h1 id="access-denied-title" className="text-lg font-bold text-[var(--color-text)]">Sin acceso a Trazabilidad</h1>
        <p className="text-base text-[var(--color-text-2)]">{MODULE_DENIED_MESSAGE}</p>
        {stillDenied && (
          <p className="text-sm text-[var(--color-danger)]" role="status">Todavía no tienes acceso. Si ya lo pediste, espera unos segundos e inténtalo de nuevo.</p>
        )}
        <button
          type="button"
          onClick={() => void retry()}
          disabled={busy}
          aria-busy={busy}
          className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--color-primary)] text-white text-base font-semibold disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]"
        >
          <RefreshCw className={`w-5 h-5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
          {busy ? 'Comprobando…' : 'Reintentar'}
        </button>
      </main>
    </div>
  )
}
