import { useCallback, useRef } from 'react'

/**
 * Publica la altura de una barra de acciones fija abajo en la variable CSS
 * `--wizard-bar-h`, para que el botón flotante de escaneo (Layout) se apoye
 * encima y no tape los botones. Devuelve un callback ref para la barra; al
 * desmontarse deja la variable en 0.
 */
export function useBottomBarRef(): (el: HTMLElement | null) => void {
  const observer = useRef<ResizeObserver | null>(null)
  return useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    const root = document.documentElement
    if (!el) { root.style.setProperty('--wizard-bar-h', '0px'); delete root.dataset.bottomBar; return }
    // Con una barra de acciones propia (importar/editar) el botón flotante de
    // escaneo se oculta: taparía campos del formulario y la barra ya tiene sus
    // botones. El gatillo SCAN de la PDA sigue funcionando.
    root.dataset.bottomBar = 'on'
    const publish = () => root.style.setProperty('--wizard-bar-h', `${el.offsetHeight}px`)
    publish()
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(publish)
      ro.observe(el)
      observer.current = ro
    }
  }, [])
}
