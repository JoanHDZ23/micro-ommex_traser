import { useEffect, useMemo, useRef, useState } from 'react'
import { Mail, Plus, Send, X } from 'lucide-react'
import { apiRequest } from '../lib/api'
import { addEmails, isEmail, MAX_EMAILS, recentEmails, rememberEmails, splitEmails } from '../lib/email-input'

/**
 * Modal "Enviar por correo": se escriben uno o varios correos (Enter, coma o espacio los agrega).
 * Los correos de la empresa y los usados hace poco salen como sugerencias de un toque, sin marcar.
 */
export function EmailRecipientsModal({ open, companyId, title = 'Enviar por correo', onClose, onSend }: {
  open: boolean
  companyId: string
  title?: string
  onClose: () => void
  onSend: (emails: string[]) => void
}) {
  const [list, setList] = useState<string[]>([])
  const [text, setText] = useState('')
  const [hint, setHint] = useState<string | null>(null)
  const [company, setCompany] = useState<string[]>([])
  const [recent, setRecent] = useState<string[]>([])
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setList([]); setText(''); setHint(null)
    setRecent(recentEmails(companyId))
    setTimeout(() => inputRef.current?.focus(), 50)
    if (!companyId) { setCompany([]); return }
    let cancelled = false
    apiRequest<{ emailTo?: string }>(`/settings/email?companyId=${encodeURIComponent(companyId)}`)
      .then((r) => { if (!cancelled) setCompany(splitEmails(r.emailTo ?? '').filter(isEmail)) })
      .catch(() => { if (!cancelled) setCompany([]) })
    return () => { cancelled = true }
  }, [open, companyId])

  const suggestions = useMemo(
    () => [...new Set([...company, ...recent])].filter((e) => !list.includes(e)).slice(0, 8),
    [company, recent, list],
  )

  if (!open) return null

  const commit = (raw = text) => {
    if (!raw.trim()) return list
    const r = addEmails(list, raw)
    setList(r.list); setText(r.rest)
    setHint(r.full ? `Máximo ${MAX_EMAILS} correos por envío.` : r.rest ? 'Revisa el correo: no parece válido.' : null)
    return r.list
  }

  const add = (e: string) => { const r = addEmails(list, e); setList(r.list); setHint(r.full ? `Máximo ${MAX_EMAILS} correos por envío.` : null) }
  const remove = (e: string) => setList((l) => l.filter((x) => x !== e))

  const pendingValid = text.trim() !== '' && splitEmails(text).every(isEmail)
  const total = list.length + (pendingValid ? splitEmails(text).filter((e) => !list.includes(e)).length : 0)

  const send = () => {
    const final = commit()
    if (!final.length || text.trim() && !pendingValid) return
    rememberEmails(companyId, final)
    onSend(final)
  }

  return (
    <div className="fixed inset-0 z-[96] bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="email-modal-title">
      <div className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-xl max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
          <h3 id="email-modal-title" className="text-sm font-bold text-gray-800 flex items-center gap-2">
            <Mail className="w-4 h-4 text-indigo-500" /> {title}
          </h3>
          <button onClick={onClose} className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center" aria-label="Cerrar">
            <X className="w-4 h-4 text-gray-500" />
          </button>
        </div>

        <div className="overflow-y-auto p-4 space-y-3">
          <label htmlFor="email-modal-input" className="block text-xs font-semibold text-gray-600">Correo(s) de destino</label>
          <div className="flex flex-wrap gap-1.5 p-2 min-h-[48px] rounded-xl border border-gray-300 focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-100"
            onClick={() => inputRef.current?.focus()}>
            {list.map((e) => (
              <span key={e} className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full bg-indigo-50 text-indigo-700 text-xs font-semibold max-w-full">
                <span className="truncate">{e}</span>
                <button type="button" onClick={() => remove(e)} className="w-6 h-6 rounded-full hover:bg-indigo-100 flex items-center justify-center" aria-label={`Quitar ${e}`}>
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            ))}
            <input id="email-modal-input" ref={inputRef} type="email" inputMode="email" autoComplete="email" multiple
              value={text} placeholder={list.length ? 'Agregar otro…' : 'nombre@empresa.com'}
              className="flex-1 min-w-[150px] h-8 px-1 text-sm outline-none bg-transparent"
              onChange={(e) => { const v = e.target.value; if (/[\s,;]$/.test(v)) commit(v); else { setText(v); setHint(null) } }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); if (text.trim()) commit(); else if (list.length) send() }
                if (e.key === 'Backspace' && !text && list.length) remove(list[list.length - 1])
              }}
              onBlur={() => { if (pendingValid) commit() }}
              onPaste={(e) => { const t = e.clipboardData.getData('text'); if (/[\s,;]/.test(t.trim())) { e.preventDefault(); commit(`${text}${t}`) } }} />
          </div>
          <p className={`text-[11px] ${hint ? 'text-red-600 font-semibold' : 'text-gray-400'}`}>
            {hint ?? `Escribe el correo y pulsa Enter o coma para agregar otro. Hasta ${MAX_EMAILS}.`}
          </p>

          {suggestions.length > 0 && (
            <div>
              <p className="text-[11px] font-semibold text-gray-500 uppercase mb-1.5">Sugerencias</p>
              <div className="flex flex-wrap gap-1.5">
                {suggestions.map((e) => (
                  <button key={e} type="button" onClick={() => add(e)}
                    className="inline-flex items-center gap-1 px-2.5 min-h-[36px] rounded-full border border-gray-200 text-xs text-gray-700 hover:border-indigo-300 hover:bg-indigo-50 max-w-full">
                    <Plus className="w-3.5 h-3.5 text-indigo-500 flex-shrink-0" /><span className="truncate">{e}</span>
                    {company.includes(e) ? <span className="text-[10px] text-gray-400">· empresa</span> : null}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="p-4 border-t border-gray-200 flex gap-2">
          <button onClick={onClose} className="flex-1 h-11 rounded-xl border border-gray-200 text-sm font-semibold text-gray-700">Cancelar</button>
          <button onClick={send} disabled={total === 0}
            className="flex-1 h-11 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50">
            <Send className="w-4 h-4" /> Enviar{total ? ` (${total})` : ''}
          </button>
        </div>
      </div>
    </div>
  )
}
