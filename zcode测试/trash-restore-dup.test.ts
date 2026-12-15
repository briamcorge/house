import { describe, it, expect, beforeEach, vi } from 'vitest'

// localStorage 桩必须先于 store/删除回执模块加载（与 push-gate-deletions.test.ts 同做法）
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

import { useStore } from '../src/store/useStore'

// 回收站恢复 × 同 id 已存在（2026-12-15）：
// 导入会保留本地回收站；导回一份仍含某条记录的旧备份后，再从回收站恢复同一条
// 会造出两条同 id 记录（统计重复计入、编辑只命中第一条）→ 已存在时禁止恢复。

const room = {
  id: 'room-1', propertyId: 'p-1', label: 'A', roomType: '主卧',
  status: 'occupied', createdAt: '2026-01-01T00:00:00.000Z',
}
const tenant = (id: string) => ({
  id, name: '张三', roomId: 'room-1', status: 'active', monthlyRent: 1000,
  contractStart: '2026-01-01', contractEnd: '2026-12-31', displayId: 'ZL-0001',
  createdAt: '2026-01-01T00:00:00.000Z',
})
const trashTenant = () => ({
  id: 'trash-1', type: 'tenant', originalId: 't-1', data: tenant('t-1'),
  label: '张三', deletedAt: '2026-12-01',
})

beforeEach(() => {
  useStore.setState({
    properties: [], rooms: [], tenants: [], bills: [], landlordContracts: [], profitRecords: [], trash: [],
  } as any)
})

describe('回收站恢复：同 id 已存在时不重复恢复', () => {
  it('导入带回同 id 租客后从回收站恢复：不新增重复记录，回收站条目保留', () => {
    useStore.setState({ rooms: [room], tenants: [tenant('t-1')], trash: [trashTenant()] } as any)

    useStore.getState().restoreFromTrash('trash-1')

    const s = useStore.getState()
    expect(s.tenants).toHaveLength(1)
    expect(s.tenants[0].id).toBe('t-1')
    expect(s.trash.map(t => t.id)).toEqual(['trash-1'])
  })

  it('无同 id 冲突时正常恢复（回归保护）', () => {
    useStore.setState({ rooms: [room], tenants: [], trash: [trashTenant()] } as any)

    useStore.getState().restoreFromTrash('trash-1')

    const s = useStore.getState()
    expect(s.tenants.map(t => t.id)).toEqual(['t-1'])
    expect(s.trash).toEqual([])
  })
})
