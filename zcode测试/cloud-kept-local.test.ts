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

import { applyCloudLoad, beginCloudLoad, prepareAccountCacheForUser, resetCloudAuthoritative } from '../src/lib/cloud-sync-context'
import { clearTabCacheOwner, setCachedDataOwner } from '../src/lib/account-cache'
import { clearCloudBase, getCloudBase, setCloudBase } from '../src/lib/cloud-base'
import { clearLocalDirty, getLocalDirtyAt, getLocalDirtyKey, setLocalDirtyAt } from '../src/lib/supabase'
import { useStore } from '../src/store/useStore'

const V1 = '2026-12-09T05:51:00.000000+00:00'
const V2 = '2026-12-09T05:57:38.000000+00:00'
const PRIOR_DIRTY = '2026-12-08T00:00:00.000Z'

function property(id: string) {
  return { id, address: `地址-${id}`, createdAt: '2026-01-01T00:00:00.000Z' }
}

function cloudFound(version: string, address = '云端数据') {
  return {
    status: 'found' as const,
    updatedAt: version,
    data: {
      properties: [{ ...property('p1'), address }],
      rooms: [], tenants: [], bills: [], landlordContracts: [], profitRecords: [], trash: [],
    } as any,
  }
}

beforeEach(() => {
  localStorage.clear()
  resetCloudAuthoritative()
  clearCloudBase()
  clearLocalDirty()
  useStore.setState({
    properties: [], rooms: [], tenants: [], bills: [], landlordContracts: [],
    profitRecords: [], trash: [], auditLogs: [], settings: { showPropertyBills: true },
  } as any)
  setCachedDataOwner('u1')
  prepareAccountCacheForUser('u1')
})

describe('H2 kept-local：用基线版本取代墙钟比较', () => {
  it('基线=V1 且云端仍为 V1、本地 dirty → 只有本地改过，安全 kept-local', () => {
    setCloudBase('u1', { exists: true, version: V1 })
    localStorage.setItem(getLocalDirtyKey(), PRIOR_DIRTY)
    useStore.setState({ properties: [property('local-only')] } as any)
    const token = beginCloudLoad('u1')

    const outcome = applyCloudLoad(token, cloudFound(V1, '云端旧值'), 'u1')

    expect(outcome).toBe('kept-local')
    expect(useStore.getState().properties[0].id).toBe('local-only')
    expect(getLocalDirtyAt()).not.toBeNull()
    expect(getCloudBase('u1')).toEqual({ exists: true, version: V1 })
  })

  it('基线=V1 但云端已变 V2 且本地 dirty → conflict，不自动覆盖云端', () => {
    setCloudBase('u1', { exists: true, version: V1 })
    localStorage.setItem(getLocalDirtyKey(), PRIOR_DIRTY)
    useStore.setState({ properties: [property('local-stale')] } as any)
    const token = beginCloudLoad('u1')

    const outcome = applyCloudLoad(token, cloudFound(V2, '另一设备的新值'), 'u1')

    expect(outcome).toBe('conflict')
    expect(useStore.getState().properties[0].id).toBe('local-stale')
    expect(getLocalDirtyAt()).not.toBeNull()
    expect(getCloudBase('u1')).toEqual({ exists: true, version: V1 })
  })

  it('没有 dirty 时云端 V2 正常覆盖本地，并把基线更新为 V2', () => {
    setCloudBase('u1', { exists: true, version: V1 })
    const token = beginCloudLoad('u1')

    const outcome = applyCloudLoad(token, cloudFound(V2, '云端新值'), 'u1')

    expect(outcome).toBe('applied')
    expect(useStore.getState().properties[0].address).toBe('云端新值')
    expect(getCloudBase('u1')).toEqual({ exists: true, version: V2 })
  })

  it('加载窗口内产生的 dirty 仍按云端优先被忽略', () => {
    setCloudBase('u1', { exists: true, version: V1 })
    const token = beginCloudLoad('u1')
    setLocalDirtyAt()
    useStore.setState({ properties: [property('during-load')] } as any)

    const outcome = applyCloudLoad(token, cloudFound(V1, '云端值'), 'u1')

    expect(outcome).toBe('applied')
    expect(useStore.getState().properties[0].address).toBe('云端值')
    expect(getLocalDirtyAt()).toBeNull()
  })

  it('云端空且基线也空 + 本地 dirty → 允许 kept-local 安全首次插入', () => {
    setCloudBase('u1', { exists: false, version: null })
    localStorage.setItem(getLocalDirtyKey(), PRIOR_DIRTY)
    useStore.setState({ properties: [property('first-local')] } as any)
    const token = beginCloudLoad('u1')

    const outcome = applyCloudLoad(token, { status: 'empty' }, 'u1')

    expect(outcome).toBe('kept-local')
    expect(useStore.getState().properties[0].id).toBe('first-local')
  })

  it('云端曾存在 V1 但后来被删空 + 本地 dirty → conflict，不自动重建', () => {
    setCloudBase('u1', { exists: true, version: V1 })
    localStorage.setItem(getLocalDirtyKey(), PRIOR_DIRTY)
    useStore.setState({ properties: [property('local-dirty')] } as any)
    const token = beginCloudLoad('u1')

    const outcome = applyCloudLoad(token, { status: 'empty' }, 'u1')

    expect(outcome).toBe('conflict')
    expect(getCloudBase('u1')).toEqual({ exists: true, version: V1 })
  })

  it('判断完全不依赖 dirtyAt 与 updatedAt 的墙钟大小（时钟偏差不影响）', () => {
    // 本地时间故意写成很旧，但基线仍是 V1：云端没变，应允许本地推送而不是被 applied
    setCloudBase('u1', { exists: true, version: V1 })
    localStorage.setItem(getLocalDirtyKey(), '2000-01-01T00:00:00.000Z')
    useStore.setState({ properties: [property('clock-slow-local')] } as any)
    expect(applyCloudLoad(beginCloudLoad('u1'), cloudFound(V1), 'u1')).toBe('kept-local')

    // 本地时间故意写成未来，但云端版本已变：必须 conflict，不能按时钟判“本地新”覆盖
    setCloudBase('u1', { exists: true, version: V1 })
    localStorage.setItem(getLocalDirtyKey(), '2099-01-01T00:00:00.000Z')
    expect(applyCloudLoad(beginCloudLoad('u1'), cloudFound(V2), 'u1')).toBe('conflict')
  })

  it('加载返回前共享归属已切到其它账号时，旧结果作废且不得把归属改回去', () => {
    setCloudBase('u1', { exists: true, version: V1 })
    useStore.setState({ properties: [property('local-a')] } as any)
    const token = beginCloudLoad('u1')
    setCachedDataOwner('u2')

    const outcome = applyCloudLoad(token, cloudFound(V2, '云端数据'), 'u1')

    expect(outcome).toBe('stale')
    expect(useStore.getState().properties[0].id).toBe('local-a')
    expect(localStorage.getItem('property-manager-cache-owner')).toContain('u2')
  })

  it('本标签页不具备可信缓存时，采用云端后仍会清除本标签页遗留 dirty', () => {
    clearTabCacheOwner()
    setCachedDataOwner('u1', 'other-tab-id')
    const prepared = prepareAccountCacheForUser('u1')
    expect(prepared.cacheWasTrusted).toBe(false)
    localStorage.setItem(getLocalDirtyKey(), PRIOR_DIRTY)
    const token = beginCloudLoad('u1')

    const outcome = applyCloudLoad(token, cloudFound(V1, '云端值'), 'u1')

    expect(outcome).toBe('applied')
    expect(getLocalDirtyAt()).toBeNull()
    expect(getCloudBase('u1')).toEqual({ exists: true, version: V1 })
  })
})
