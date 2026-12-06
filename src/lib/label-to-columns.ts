/**
 * Reparte el texto leído de una etiqueta (OCR) entre las columnas de la DATA
 * principal. Busca líneas «Nombre: valor» (o «NOMBRE valor») cuyo nombre se
 * parezca al encabezado de la columna o a uno de sus sinónimos. Lo que no se
 * reconoce queda como «líneas sueltas» para que el usuario las asigne a mano.
 */
import { normKey } from './append-rows'

/** Sinónimos frecuentes en etiquetas (ES/EN) por tipo de columna. */
const SYNONYMS: [RegExp, string[]][] = [
  [/codigo|cod\b|barra|ean|gtin|upc/, ['codigo', 'cod', 'code', 'ean', 'gtin', 'upc', 'codigo etiqueta', 'cod barras', 'barcode']],
  [/desc|producto|articulo|nombre|item/, ['descripcion', 'desc', 'description', 'producto', 'product', 'articulo', 'nombre', 'item']],
  [/ref|sku|modelo|parte|np\b/, ['referencia', 'ref', 'sku', 'modelo', 'model', 'np', 'n/p', 'p/n', 'pn', 'part', 'parte']],
  [/cant|qty|unid|piezas|stock/, ['cantidad', 'cant', 'qty', 'quantity', 'unidades', 'und', 'uds', 'piezas', 'pcs']],
  [/lote|lot|batch/, ['lote', 'lot', 'batch']],
  [/venc|exp|caduc/, ['vencimiento', 'venc', 'fecha venc', 'exp', 'expiry', 'expiration', 'caducidad', 'best before']],
  [/fabric|elabor|prod.*fecha|mfg/, ['fabricacion', 'f fabricacion', 'elaboracion', 'mfg', 'mfd', 'fecha prod']],
  [/proveedor|marca|fabricante|vendor|supplier/, ['proveedor', 'marca', 'brand', 'fabricante', 'vendor', 'supplier']],
  [/serie|serial|sscc/, ['serie', 'serial', 's/n', 'sn', 'sscc']],
  [/pedido|orden|po\b|oc\b/, ['pedido', 'orden', 'po', 'oc', 'purchase order']],
  [/peso|weight/, ['peso', 'weight', 'peso neto', 'net weight', 'nw', 'gw']],
  [/color/, ['color', 'colour']],
  [/talla|size/, ['talla', 'size']],
  [/destin|cliente/, ['destinatario', 'destino', 'to', 'cliente', 'ship to']],
  [/transport|carr/, ['transportadora', 'carr', 'carrier']],
]

/** Nombres con los que puede aparecer la columna en una etiqueta. */
export function headerAliases(header: string): string[] {
  const h = normKey(header).replace(/[.:#°º]/g, '').trim()
  const out = new Set<string>(h ? [h] : [])
  for (const [re, names] of SYNONYMS) if (re.test(h)) names.forEach((n) => out.add(n))
  return [...out]
}

export interface LabelLine { text: string; key?: string; value?: string }

/** Líneas no vacías del OCR, separando «clave: valor» cuando lo hay. */
export function splitLabelLines(raw: string): LabelLine[] {
  return raw.split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 1)
    .map((text) => {
      const m = text.match(/^([^:=]{1,30})\s*[:=]\s*(.+)$/)
      return m ? { text, key: normKey(m[1]).replace(/[.#°º]/g, '').trim(), value: m[2].trim() } : { text }
    })
}

/**
 * Valores propuestos por columna. `code` va siempre en la columna de código.
 * Devuelve también las líneas que no se usaron, para asignarlas a mano.
 */
export function mapLabelToColumns(raw: string, headers: string[], code: string, codeColumn: number): {
  values: string[]
  unused: string[]
} {
  const values = headers.map(() => '')
  if (codeColumn >= 0 && codeColumn < headers.length) values[codeColumn] = code
  const lines = splitLabelLines(raw)
  const used = new Set<number>()
  const aliases = headers.map(headerAliases)

  headers.forEach((_, col) => {
    if (col === codeColumn) return
    for (let i = 0; i < lines.length; i++) {
      if (used.has(i)) continue
      const line = lines[i]
      const lineNorm = normKey(line.text)
      for (const a of aliases[col]) {
        // 1) «Clave: valor» con la clave igual al nombre o sinónimo.
        if (line.key && line.value && (line.key === a || (a.length >= 4 && line.key.startsWith(a)))) {
          values[col] = line.value; used.add(i); return
        }
        // 2) «CLAVE valor» sin dos puntos (p. ej. «LOTE L2611», «QTY 12»).
        if (!line.key && a.length >= 2) {
          const m = lineNorm.match(new RegExp(`^${a.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\b[\\s#-]*(.+)$`))
          if (m && m[1].trim()) {
            values[col] = line.text.slice(line.text.length - m[1].length).trim(); used.add(i); return
          }
        }
      }
    }
  })

  // La línea que ES el código no se ofrece como suelta.
  const codeNorm = normKey(code)
  const unused = lines
    .filter((l, i) => !used.has(i) && normKey(l.text) !== codeNorm)
    .map((l) => l.text)
  return { values, unused }
}
