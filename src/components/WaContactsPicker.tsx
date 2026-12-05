import { useEffect, useState } from 'react'
import { BookUser, CheckCircle2, UserPlus, X } from 'lucide-react'
import { apiRequest } from '../lib/api'
import {
  formatPhone, loadContacts, normalizePhone, rememberContact, saveContacts, type WaContact,
} from '../lib/wa-contacts'

/**
 * Sección "Contactos" del selector de chats de WhatsApp: permite enviar a
 * personas (número) además de a los grupos guardados.
 *  - Contactos recordados en este equipo (marcar/desmarcar, quitar).
 *  - Agregar uno nuevo con nombre (opcional) y número.
 *  - En Android/Chrome: elegir de la agenda del teléfono.
 * La selección es la misma `Set` de destinos que usan los grupos.
 */

/** Número escrito pero aún sin pulsar "Agregar" (el envío también lo incluye). */
export type PendingContact = { name: string; number: string }
export const EMPTY_PENDING: PendingContact = { name: '', number: '' }

/** Destino listo del contacto pendiente ('' si no es un número válido). */
export function pendingTo(p: PendingContact): string {
  return normalizePhone(p.number)
}

/** Al enviar: recuerda el contacto pendiente y devuelve su destino (o ''). */
export function commitPending(companyId: string, p: PendingContact): string {
  const to = pendingTo(p)
  if (to && companyId) rememberContact(companyId, { name: p.name.trim(), to })
  return to
}

type ContactPickerNav = Navigator & {
  contacts?: { select: (props: string[], opts?: { multiple?: boolean }) => Promise<Array<{ name?: string[]; tel?: string[] }>> }
}
const canPickFromAgenda = (): boolean =>
  typeof navigator !== 'undefined' && typeof (navigator as ContactPickerNav).contacts?.select === 'function'

interface Props {
  companyId: string
  selected: Set<string>
  onSelectedChange: (next: Set<string>) => void
  pending: PendingContact
  onPendingChange: (p: PendingContact) => void
}

export function WaContactsPicker({ companyId, selected, onSelectedChange, pending, onPendingChange }: Props) {
  const [contacts, setContacts] = useState<WaContact[]>(() => loadContacts(companyId))
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { setContacts(loadContacts(companyId)) }, [companyId])

  const select = (tos: string[]) => {
    const n = new Set(selected)
    for (const t of tos) n.add(t)
    onSelectedChange(n)
  }
  const toggle = (to: string) => {
    const n = new Set(selected)
    if (n.has(to)) n.delete(to); else n.add(to)
    onSelectedChange(n)
  }

  const add = () => {
    const to = pendingTo(pending)
    if (!to) { setError('Número no válido. Ej: 3001234567 o 573001234567.'); return }
    setError(null)
    setContacts(rememberContact(companyId, { name: pending.name.trim(), to }))
    select([to])
    onPendingChange(EMPTY_PENDING)
  }

  const remove = (to: string) => {
    const next = contacts.filter((c) => c.to !== to)
    saveContacts(companyId, next)
    setContacts(next)
    if (selected.has(to)) toggle(to)
  }

  const fromAgenda = async () => {
    setError(null)
    try {
      const picked = await (navigator as ContactPickerNav).contacts!.select(['name', 'tel'], { multiple: true })
      let list = contacts
      const tos: string[] = []
      let skipped = 0
      for (const p of picked ?? []) {
        const to = (p.tel ?? []).map((t) => normalizePhone(t)).find(Boolean)
        if (!to) { skipped++; continue }
        list = rememberContact(companyId, { name: (p.name?.[0] ?? '').trim(), to })
        tos.push(to)
      }
      setContacts(list)
      if (tos.length) select(tos)
      if (skipped) setError(`${skipped} contacto(s) sin número válido.`)
    } catch {
      setError('No se pudo abrir la agenda del teléfono.')
    }
  }

  return (
    <div className="pt-2 mt-1 border-t border-gray-100 space-y-2">
      <p className="text-[11px] font-semibold text-gray-500 uppercase flex items-center gap-1.5">
        <BookUser className="w-3 h-3" /> Contactos
      </p>

      {contacts.map((c) => {
        const on = selected.has(c.to)
        return (
          <div key={c.to}
            className={`flex items-center gap-2 p-2.5 rounded-xl border transition-colors ${on ? 'border-[var(--color-wa)] bg-emerald-50' : 'border-gray-200'}`}>
            <button type="button" onClick={() => toggle(c.to)} className="flex-1 min-w-0 flex items-center gap-3 text-left">
              <div className={`w-5 h-5 rounded border flex items-center justify-center flex-shrink-0 ${on ? 'bg-[var(--color-wa)] border-[var(--color-wa)]' : 'border-gray-300'}`}>
                {on && <CheckCircle2 className="w-4 h-4 text-white" />}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-800 truncate">{c.name || formatPhone(c.to)}</p>
                {c.name && <p className="text-[11px] text-gray-400 truncate">{formatPhone(c.to)}</p>}
              </div>
            </button>
            <button type="button" onClick={() => remove(c.to)} aria-label={`Quitar ${c.name || c.to}`}
              className="w-7 h-7 rounded-full hover:bg-gray-100 flex items-center justify-center flex-shrink-0">
              <X className="w-3.5 h-3.5 text-gray-400" />
            </button>
          </div>
        )
      })}

      <div className="rounded-xl border border-dashed border-gray-300 p-2.5 space-y-2">
        <input type="text" value={pending.name} placeholder="Nombre (opcional)"
          onChange={(e) => onPendingChange({ ...pending, name: e.target.value })}
          className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-wa)]/30" />
        <div className="flex gap-2">
          <input type="tel" inputMode="tel" value={pending.number} placeholder="Número: 3001234567"
            onChange={(e) => { setError(null); onPendingChange({ ...pending, number: e.target.value.replace(/[^\d+\s-]/g, '') }) }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }}
            className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-wa)]/30" />
          <button type="button" onClick={add} disabled={!pending.number.trim()}
            className="px-3 py-2 rounded-lg bg-[var(--color-wa)] text-white text-sm font-semibold disabled:opacity-40 flex items-center gap-1">
            <UserPlus className="w-4 h-4" /> Agregar
          </button>
        </div>
        {canPickFromAgenda() && (
          <button type="button" onClick={() => void fromAgenda()}
            className="w-full py-2 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50 flex items-center justify-center gap-2">
            <BookUser className="w-4 h-4 text-[var(--color-wa)]" /> Elegir de la agenda del teléfono
          </button>
        )}
        <p className="text-[10px] text-gray-400">
          Celulares de Colombia: 10 dígitos (se agrega el 57). Otros países: con su indicativo. Se recuerdan en este equipo.
        </p>
        {error && <p className="text-[11px] text-red-600">{error}</p>}
      </div>
    </div>
  )
}

// ── Nombres de grupos ────────────────────────────────────────────────────
// Los chats guardados a veces tienen como etiqueta el id (`1203…@g.us`).
// Se piden los nombres reales a la sesión de WhatsApp (best-effort, 6 s).
const groupNameCache = new Map<string, Record<string, string>>()

export function useGroupNames(companyId: string, enabled: boolean): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>(() => groupNameCache.get(companyId) ?? {})
  useEffect(() => {
    if (!enabled || !companyId) return
    const hit = groupNameCache.get(companyId)
    if (hit) { setNames(hit); return }
    let alive = true
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 6000))
    const req = apiRequest<{ groups?: Array<{ id: string; name: string }> }>(
      `/whatsapp-web/groups?companyId=${encodeURIComponent(companyId)}`,
    ).catch(() => null)
    void Promise.race([req, timeout]).then((r) => {
      if (!r?.groups) return
      const map: Record<string, string> = {}
      for (const g of r.groups) if (g?.id && g.name && g.name !== g.id) map[g.id] = g.name
      groupNameCache.set(companyId, map)
      if (alive) setNames(map)
    })
    return () => { alive = false }
  }, [companyId, enabled])
  return names
}
