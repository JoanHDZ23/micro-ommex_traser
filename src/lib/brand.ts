/**
 * Color de marca de la empresa, recibido de Klock por postMessage `brand:update` (plan 2026-12-13, O7).
 *
 * Solo se aceptan mensajes del window padre y de un origen de Klock; cada valor se valida con una
 * expresión regular antes de tocar el CSS. Sin mensaje (Klock viejo) la app conserva su azul.
 */
export type BrandSet = { brand: string; brandHover: string; brandOn: string; brandText: string; brandSoft: string }
export type BrandMessage = { mode: 'light' | 'dark'; tokens: { light: BrandSet; dark: BrandSet } | null }

const HEX = /^#[0-9A-Fa-f]{6}$/
const RGBA = /^rgba\(\d{1,3},\d{1,3},\d{1,3},(0|1|0?\.\d+)\)$/
const KEYS: Array<keyof BrandSet> = ['brand', 'brandHover', 'brandOn', 'brandText', 'brandSoft']

function validSet(v: unknown): v is BrandSet {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return KEYS.every((k) => typeof o[k] === 'string' && (k === 'brandSoft' ? RGBA.test(o[k] as string) : HEX.test(o[k] as string)))
}

/** Devuelve el mensaje validado o null si no es un `brand:update` correcto. */
export function parseBrandMessage(data: unknown): BrandMessage | null {
  const d = data as { type?: unknown; v?: unknown; mode?: unknown; tokens?: unknown } | null
  if (!d || d.type !== 'brand:update' || d.v !== 1) return null
  const mode = d.mode === 'dark' ? 'dark' : d.mode === 'light' ? 'light' : null
  if (!mode) return null
  if (d.tokens === null) return { mode, tokens: null }
  const t = d.tokens as { light?: unknown; dark?: unknown } | undefined
  if (!t || !validSet(t.light) || !validSet(t.dark)) return null
  return { mode, tokens: { light: t.light, dark: t.dark } }
}

/** CSS con las variables de la app (`map` = nombre de variable por token). */
export function brandCss(tokens: { light: BrandSet; dark: BrandSet } | null, map: Record<keyof BrandSet, string>): string {
  if (!tokens) return ''
  const block = (s: BrandSet) => (Object.keys(map) as Array<keyof BrandSet>).map((k) => `${map[k]}:${s[k]};`).join('')
  return `html:root[data-theme="light"]{${block(tokens.light)}}html:root[data-theme="dark"]{${block(tokens.dark)}}`
}

const STYLE_ID = 'klock-brand-embed'

export function applyBrandCss(css: string): void {
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (!el) { el = document.createElement('style'); el.id = STYLE_ID; document.head.appendChild(el) }
  el.textContent = css
}

/** Escucha `brand:update` del padre. Llamar una vez al arrancar, solo si la app está embebida. */
export function listenForBrand(isAllowedOrigin: (origin: string) => boolean, map: Record<keyof BrandSet, string>): void {
  if (typeof window === 'undefined' || window.parent === window) return
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window.parent || !isAllowedOrigin(e.origin)) return
    const msg = parseBrandMessage(e.data)
    if (msg) applyBrandCss(brandCss(msg.tokens, map))
  })
}
