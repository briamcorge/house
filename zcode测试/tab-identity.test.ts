import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function createStorage() {
  const map = new Map<string, string>()
  return {
    map,
    api: {
      getItem: (key: string) => map.has(key) ? map.get(key)! : null,
      setItem: (key: string, value: string) => { map.set(key, String(value)) },
      removeItem: (key: string) => { map.delete(key) },
      clear: () => map.clear(),
      key: (index: number) => Array.from(map.keys())[index] ?? null,
      get length() { return map.size },
    },
  }
}

let local: ReturnType<typeof createStorage>
let session: ReturnType<typeof createStorage>
let navigationType = 'navigate'

beforeEach(() => {
  vi.resetModules()
  local = createStorage()
  session = createStorage()
  navigationType = 'navigate'
  vi.stubGlobal('localStorage', local.api)
  vi.stubGlobal('sessionStorage', session.api)
  vi.stubGlobal('performance', {
    getEntriesByType: (type: string) => type === 'navigation' ? [{ type: navigationType }] : [],
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('标签页身份', () => {
  it('复制标签页时，源标签仍活跃则分配新 tabId，避免两页共用缓存和 dirty', async () => {
    session.map.set('property-manager-tab-id', 'copied-tab')
    local.map.set('property-manager-tab-presence:copied-tab', JSON.stringify({
      pageId: 'source-page',
      seenAt: Date.now(),
    }))
    const { getCurrentTabId } = await import('../src/lib/account-cache')

    const tabId = getCurrentTabId()

    expect(tabId).not.toBe('copied-tab')
    expect(session.map.get('property-manager-tab-id')).toBe(tabId)
    expect(local.map.has(`property-manager-tab-presence:${tabId}`)).toBe(true)
  })

  it('同标签页刷新保留原 tabId，并接管活跃租约', async () => {
    navigationType = 'reload'
    session.map.set('property-manager-tab-id', 'same-tab')
    local.map.set('property-manager-tab-presence:same-tab', JSON.stringify({
      pageId: 'old-page',
      seenAt: Date.now(),
    }))
    const { getCurrentTabId } = await import('../src/lib/account-cache')

    expect(getCurrentTabId()).toBe('same-tab')
  })

  it('源标签活跃租约已过期时，重启后的同账号页面可复用原 tabId 读取自己的缓存', async () => {
    session.map.set('property-manager-tab-id', 'restored-tab')
    local.map.set('property-manager-tab-presence:restored-tab', JSON.stringify({
      pageId: 'crashed-page',
      seenAt: Date.now() - 10 * 60 * 1000,
    }))
    const { getCurrentTabId } = await import('../src/lib/account-cache')

    expect(getCurrentTabId()).toBe('restored-tab')
  })
})
