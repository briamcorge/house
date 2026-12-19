import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  const stub = {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, String(v)) },
    removeItem: (k: string) => { m.delete(k) },
    clear: () => m.clear(),
    key: (i: number) => Array.from(m.keys())[i] ?? null,
    get length() { return m.size },
  }
  try {
    Object.defineProperty(globalThis, 'localStorage', { value: stub, configurable: true, writable: true })
  } catch {
    try { (globalThis as any).localStorage = stub } catch { /* ignore */ }
  }
})

import {
  ACCOUNT_CACHE_OWNER_KEY,
  TAB_PRESENCE_PREFIX,
  activateAccountSession,
  clearTabCacheOwner,
  getAccountGeneration,
  getActiveAccountUserId,
  getCachedDataOwner,
  getCachedDataOwnerRecord,
  getCurrentTabId,
  getLegacyCacheQuarantineKey,
  getCacheOwnership,
  getTabScopedStorageKeyFor,
  ensureCachedDataOwner,
  isAccountGenerationCurrent,
  setCachedDataOwner,
  setTabCacheOwner,
  shouldResetAccountCache,
} from '../src/lib/account-cache'
import {
  applyCloudLoad,
  beginCloudLoad,
  prepareAccountCacheForUser,
  resetCloudAuthoritative,
} from '../src/lib/cloud-sync-context'
import { useStore } from '../src/store/useStore'
import { getLocalDirtyKey } from '../src/lib/supabase'
import { clearCloudBase, getCloudBase, setCloudBase } from '../src/lib/cloud-base'
import { getLocalDeletionReceipt } from '../src/lib/deletion-receipt'

const EMPTY_DATA = {
  properties: [],
  rooms: [],
  tenants: [],
  bills: [],
  landlordContracts: [],
  profitRecords: [],
  trash: [],
}

function property(id: string) {
  return { id, address: `地址-${id}`, createdAt: '2026-01-01T00:00:00.000Z' }
}

function seedOldTabDirtyCache(tabId: string, userId: string, version = 'v1') {
  setCachedDataOwner(userId, tabId)
  localStorage.setItem(
    getTabScopedStorageKeyFor('property-manager-data', tabId),
    JSON.stringify({
      state: {
        ...EMPTY_DATA,
        properties: [property('recovered-from-old-tab')],
        auditLogs: [],
        settings: { showPropertyBills: true },
      },
      version: 9,
    }),
  )
  localStorage.setItem(
    getTabScopedStorageKeyFor('property-manager-dirty-at', tabId),
    '2026-12-19T00:00:00.000Z',
  )
  localStorage.setItem(
    getTabScopedStorageKeyFor('property-manager-deleted-ids', tabId),
    JSON.stringify(['deleted-in-old-tab']),
  )
  localStorage.setItem(
    getTabScopedStorageKeyFor('property-manager-cloud-base', tabId),
    JSON.stringify({ userId, exists: true, version }),
  )
}

beforeEach(() => {
  localStorage.clear()
  resetCloudAuthoritative()
  activateAccountSession(null)
  clearCloudBase()
  useStore.setState({
    ...EMPTY_DATA,
    auditLogs: [],
    settings: { showPropertyBills: true },
  } as any)
})

describe('H1 本地缓存归属', () => {
  it('同账号缓存可信；无归属或异账号缓存必须重置', () => {
    expect(getCacheOwnership('user-a', 'user-a')).toBe('trusted')
    expect(getCacheOwnership(null, 'user-a')).toBe('uninitialized')
    expect(getCacheOwnership('user-a', 'user-b')).toBe('foreign')
    expect(shouldResetAccountCache('user-a', 'user-a')).toBe(false)
    expect(shouldResetAccountCache(null, 'user-a')).toBe(true)
    expect(shouldResetAccountCache('user-a', 'user-b')).toBe(true)
  })

  it('同账号保留业务缓存和 dirty，不清空', () => {
    setCachedDataOwner('user-a')
    localStorage.setItem(getLocalDirtyKey(), '2026-01-02T00:00:00.000Z')
    useStore.setState({ properties: [property('p-a')] } as any)

    const result = prepareAccountCacheForUser('user-a')

    expect(result).toEqual({ cacheWasTrusted: true, cleared: false })
    expect(useStore.getState().properties.map(p => p.id)).toEqual(['p-a'])
    expect(localStorage.getItem(getLocalDirtyKey())).toBe('2026-01-02T00:00:00.000Z')
  })

  it('无归属的旧缓存按不可信处理：清业务数据/dirty/审计日志并绑定当前账号', () => {
    localStorage.setItem(getLocalDirtyKey(), '2026-01-02T00:00:00.000Z')
    localStorage.setItem('property-manager-data', JSON.stringify({ state: { properties: [property('legacy-raw')] }, version: 9 }))
    useStore.setState({
      properties: [property('legacy-a')],
      auditLogs: [{ id: 'l1', timestamp: 'x', action: 'create', entity: 'auth', details: 'a@example.com', createdAt: 'x' }],
      settings: { showPropertyBills: false },
    } as any)

    const result = prepareAccountCacheForUser('user-b')

    expect(result).toEqual({ cacheWasTrusted: false, cleared: true })
    expect(useStore.getState().properties).toEqual([])
    expect(useStore.getState().auditLogs).toEqual([])
    expect(useStore.getState().settings).toEqual({ showPropertyBills: true })
    expect(localStorage.getItem(getLocalDirtyKey())).toBeNull()
    expect(getCachedDataOwner()).toBe('user-b')
    expect(getCachedDataOwnerRecord()?.tabId).toBeTruthy()
    const quarantine = JSON.parse(localStorage.getItem(getLegacyCacheQuarantineKey('user-b')) || '{}')
    expect(quarantine.userId).toBe('user-b')
    expect(quarantine.entries?.['property-manager-data']).toContain('legacy-raw')
    expect(quarantine.entries?.[getLocalDirtyKey()]).toBe('2026-01-02T00:00:00.000Z')
  })

  it('A 的缓存切到 B 时清空，B 云端为空也不会自动上传 A 数据', () => {
    setCachedDataOwner('user-a')
    useStore.setState({ properties: [property('a-only')] } as any)

    const result = prepareAccountCacheForUser('user-b')

    expect(result.cleared).toBe(true)
    expect(useStore.getState().properties).toEqual([])
    expect(getCachedDataOwner()).toBe('user-b')
    expect(localStorage.getItem(getLegacyCacheQuarantineKey('user-b'))).toBeNull()
  })

  it('同账号但归属记录来自其它标签页时，本标签页清掉自身内存/dirty/base，且不改写共享 owner', () => {
    localStorage.setItem(ACCOUNT_CACHE_OWNER_KEY, JSON.stringify({ userId: 'user-a', tabId: 'other-tab-id' }))
    localStorage.setItem(getLocalDirtyKey(), '2026-01-02T00:00:00.000Z')
    setCloudBase('user-a', { exists: true, version: 'v1' })
    useStore.setState({ properties: [property('stale-tab-a')] } as any)

    const result = prepareAccountCacheForUser('user-a')

    expect(result).toEqual({ cacheWasTrusted: false, cleared: true })
    expect(useStore.getState().properties).toEqual([])
    // dirty/base 均按 tabId 隔离，清的是本标签页自己的陈旧标记，不会碰到其它标签页。
    expect(localStorage.getItem(getLocalDirtyKey())).toBeNull()
    expect(getCloudBase('user-a')).toBeNull()
    expect(getCachedDataOwnerRecord()?.tabId).toBe('other-tab-id')
    expect(getCachedDataOwnerRecord()?.tabId).not.toBe(getCurrentTabId())
  })

  it('同账号标签页刷新时，即使全局 owner 指向另一标签页，也凭自己的归属记录保留缓存和 dirty', () => {
    const currentTab = getCurrentTabId()
    setCachedDataOwner('user-a', 'other-active-tab')
    setTabCacheOwner('user-a', currentTab)
    localStorage.setItem(getLocalDirtyKey(), '2026-12-19T01:00:00.000Z')
    useStore.setState({ properties: [property('same-tab-unsynced')] } as any)

    const result = prepareAccountCacheForUser('user-a')

    expect(result).toEqual({ cacheWasTrusted: true, cleared: false })
    expect(useStore.getState().properties.map(p => p.id)).toEqual(['same-tab-unsynced'])
    expect(localStorage.getItem(getLocalDirtyKey())).toBe('2026-12-19T01:00:00.000Z')
  })

  it('重启/新标签页后，恢复同账号已关闭标签页遗留的未同步缓存并沿用云端基线', () => {
    const oldTab = 'closed-old-tab'
    seedOldTabDirtyCache(oldTab, 'user-a', 'v1')

    const result = prepareAccountCacheForUser('user-a')

    expect(result).toEqual({ cacheWasTrusted: true, cleared: false })
    expect(useStore.getState().properties.map(p => p.id)).toEqual(['recovered-from-old-tab'])
    expect(localStorage.getItem(getLocalDirtyKey())).toBe('2026-12-19T00:00:00.000Z')
    expect(getLocalDeletionReceipt().has('deleted-in-old-tab')).toBe(true)
    expect(getCloudBase('user-a')).toEqual({ exists: true, version: 'v1' })
    expect(localStorage.getItem(getTabScopedStorageKeyFor('property-manager-dirty-at', oldTab))).toBeNull()
    expect(getCachedDataOwnerRecord()?.tabId).toBe(getCurrentTabId())

    const outcome = applyCloudLoad(beginCloudLoad('user-a'), {
      status: 'found',
      updatedAt: 'v1',
      data: { ...EMPTY_DATA, properties: [property('cloud-v1')] } as any,
    }, 'user-a')
    expect(outcome).toBe('kept-local')
  })

  it('同账号旧标签页仍活跃时不抢它的未同步缓存，新标签页按云端重新加载', () => {
    const activeTab = 'live-other-tab'
    seedOldTabDirtyCache(activeTab, 'user-a')
    localStorage.setItem(
      `${TAB_PRESENCE_PREFIX}${activeTab}`,
      JSON.stringify({ pageId: 'live-page-id', seenAt: Date.now() }),
    )

    const result = prepareAccountCacheForUser('user-a')

    expect(result).toEqual({ cacheWasTrusted: false, cleared: true })
    expect(useStore.getState().properties).toEqual([])
    expect(localStorage.getItem(getLocalDirtyKey())).toBeNull()
    expect(localStorage.getItem(getTabScopedStorageKeyFor('property-manager-dirty-at', activeTab)))
      .toBe('2026-12-19T00:00:00.000Z')
    expect(getCachedDataOwnerRecord()?.tabId).toBe(activeTab)
  })

  it('异账号旧标签页的未同步缓存绝不会被恢复到新账号', () => {
    const oldTab = 'closed-user-a-tab'
    seedOldTabDirtyCache(oldTab, 'user-a')

    const result = prepareAccountCacheForUser('user-b')

    expect(result.cleared).toBe(true)
    expect(useStore.getState().properties).toEqual([])
    expect(getCachedDataOwner()).toBe('user-b')
    expect(localStorage.getItem(getTabScopedStorageKeyFor('property-manager-dirty-at', oldTab)))
      .toBe('2026-12-19T00:00:00.000Z')
  })

  it('补写归属时绝不覆盖其它账号已经建立的归属', () => {
    setCachedDataOwner('user-b')
    ensureCachedDataOwner('user-a')
    expect(getCachedDataOwner()).toBe('user-b')
  })

  it('账号代际在 A→null→A 后继续推进，旧代异步结果一律失效', () => {
    const first = activateAccountSession('user-a')
    expect(isAccountGenerationCurrent('user-a', first)).toBe(true)

    activateAccountSession(null)
    const second = activateAccountSession('user-a')
    expect(second).toBeGreaterThan(first)
    expect(isAccountGenerationCurrent('user-a', first)).toBe(false)
    expect(isAccountGenerationCurrent('user-a', second)).toBe(true)

    activateAccountSession('user-b')
    expect(getActiveAccountUserId()).toBe('user-b')
    expect(getAccountGeneration()).toBeGreaterThan(second)
    expect(isAccountGenerationCurrent('user-a', second)).toBe(false)
  })

  it('旧标签页账号与共享 owner 不一致时，store 写入门禁直接拦截', () => {
    activateAccountSession('user-a')
    setCachedDataOwner('user-b')
    useStore.getState().addProperty({ address: 'SHOULD_NOT_WRITE' })
    expect(useStore.getState().properties).toEqual([])
  })

  it('本标签页缓存归属已被迁移走后，旧页面不能再写入业务数据', () => {
    activateAccountSession('user-a')
    setCachedDataOwner('user-a', 'new-owner-tab')
    clearTabCacheOwner()
    useStore.getState().addProperty({ address: 'SHOULD_NOT_WRITE' })
    expect(useStore.getState().properties).toEqual([])
  })

  it('全局归属已被另一标签页切到新账号时，旧标签页即使还保留自己的 owner 也必须停写', () => {
    activateAccountSession('user-a')
    setTabCacheOwner('user-a', getCurrentTabId())
    localStorage.setItem(
      ACCOUNT_CACHE_OWNER_KEY,
      JSON.stringify({ userId: 'user-b', tabId: 'switched-by-other-tab' }),
    )
    useStore.getState().addProperty({ address: 'SHOULD_NOT_WRITE' })
    expect(useStore.getState().properties).toEqual([])
  })
})

describe('H2 云端加载状态与代际', () => {
  it('登出会作废在途加载，旧结果不能回写', () => {
    const token = beginCloudLoad('user-a')
    resetCloudAuthoritative()
    const outcome = applyCloudLoad(token, {
      status: 'found',
      data: EMPTY_DATA as any,
      updatedAt: '2026-01-01T00:00:00.000Z',
    }, 'user-a')
    expect(outcome).toBe('stale')
  })

  it('加载失败与云端为空是不同结果，不再合并成 none/idle', () => {
    const errorToken = beginCloudLoad('user-a')
    expect(applyCloudLoad(errorToken, { status: 'error', message: '失败' }, 'user-a')).toBe('error')

    const emptyToken = beginCloudLoad('user-a')
    expect(applyCloudLoad(emptyToken, { status: 'empty' }, 'user-a')).toBe('empty')
  })

  it('成功加载云端数据时重新绑定缓存归属', () => {
    setCloudBase('user-a', { exists: true, version: '2026-01-01T00:00:00.000Z' })
    const token = beginCloudLoad('user-a')
    const outcome = applyCloudLoad(token, {
      status: 'found',
      data: { ...EMPTY_DATA, properties: [property('cloud-p')] } as any,
      updatedAt: '2026-01-01T00:00:00.000Z',
    }, 'user-a')
    expect(outcome).toBe('applied')
    expect(getCachedDataOwner()).toBe('user-a')
    expect(useStore.getState().properties.map(p => p.id)).toEqual(['cloud-p'])
    expect(getCloudBase('user-a')).toEqual({ exists: true, version: '2026-01-01T00:00:00.000Z' })
  })
})
