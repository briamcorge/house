import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { logOperation, pageLabel } from '../lib/operation-log'

const CLICKABLE_SELECTOR = [
  'button',
  'a',
  '[role="button"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="menuitem"]',
  'label',
  'select',
  'input[type="checkbox"]',
  'input[type="radio"]',
].join(',')

function cleanText(value: string | null | undefined): string {
  return (value || '').replace(/\s+/g, ' ').trim()
}

function currentPath(): string {
  const hash = window.location.hash
  if (hash) return hash.replace(/^#/, '').split('?')[0] || '/'
  return window.location.pathname
}

function readableLabel(el: Element): string {
  const aria = cleanText(el.getAttribute('aria-label') || el.getAttribute('title'))
  if (aria) return aria

  const tag = el.tagName
  if (tag === 'SELECT') {
    const select = el as HTMLSelectElement
    return cleanText(select.options[select.selectedIndex]?.text) || '下拉选择'
  }
  if (tag === 'INPUT') {
    const input = el as HTMLInputElement
    const id = input.id
    const forLabel = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null
    const wrapLabel = el.closest('label')
    return cleanText(forLabel?.textContent || wrapLabel?.textContent) || input.name || '勾选项'
  }
  return cleanText(el.textContent)
}

/**
 * 全局操作采集（只在本机）：页面切换 + 点击可交互元素。
 * 不渲染任何 UI；数据写入独立的 localStorage，不参与云端同步。
 */
export default function OperationLogger() {
  const location = useLocation()

  useEffect(() => {
    logOperation('navigate', location.pathname, `打开「${pageLabel(location.pathname)}」`)
  }, [location.pathname])

  useEffect(() => {
    const onClick = (event: Event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      const el = target.closest(CLICKABLE_SELECTOR)
      if (!el || el.closest('[data-op-ignore]')) return
      // 勾选框/下拉框只在 change 时记一次，避免 click+change 重复
      if (el.matches('input[type="checkbox"], input[type="radio"], select')) return
      const label = readableLabel(el)
      if (!label) return
      logOperation('click', currentPath(), `点击「${label.slice(0, 40)}」`)
    }

    const onChange = (event: Event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (!target.matches('input[type="checkbox"], input[type="radio"], select')) return
      if (target.closest('[data-op-ignore]')) return
      const label = readableLabel(target)
      if (!label) return
      logOperation('click', currentPath(), `切换「${label.slice(0, 40)}」`)
    }

    document.addEventListener('click', onClick, true)
    document.addEventListener('change', onChange, true)
    return () => {
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('change', onChange, true)
    }
  }, [])

  return null
}
