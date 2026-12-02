import { describe, it, expect, beforeEach, vi } from 'vitest'

// ⚠️ 必须在 zustand persist 加载前装好 localStorage 桩（同 push-gate-deletions.test.ts）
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

import { recentTransactions } from '../src/utils/bill-order'
import { useStore } from '../src/store/useStore'

// ============================================================================
// 首页「近期收支流水」（2026-12-02 用户要求：严格按收钱先后排列，第一行=最近刚收的一笔）
//
// 背景：paidDate 只有日精度，同一天多笔原本按数组下标（= 账单创建顺序）倒序，与收款先后
// 无关 → 用户看到"同一天的费用顺序乱跳"。修复：新增 paidAt（收款那一刻，ISO），
// 排序 paidDate → paidAt → dueDate；无实收日的账单沉底（不再用 dueDate 顶替）。
// ============================================================================

const bill = (id: string, extra: any = {}) => ({
  id,
  amount: 1000,
  type: 'rent',
  direction: 'receivable',
  status: 'paid',
  dueDate: '2026-12-01',
  paidDate: '2026-12-01',
  createdAt: '2026-10-01T00:00:00.000Z',
  ...extra,
})

describe('近期收支流水：按收钱先后倒序', () => {
  it('同一天多笔按 paidAt 倒序 —— 最近收的排第一（本次 bug 的回归点）', () => {
    const bills = [
      bill('rent', { paidAt: '2026-12-02T01:00:00.000Z' }),
      bill('hygiene', { paidAt: '2026-12-02T03:30:00.000Z' }),
      bill('deposit', { paidAt: '2026-12-02T02:00:00.000Z' }),
    ]
    expect(recentTransactions(bills).map(b => b.id)).toEqual(['hygiene', 'deposit', 'rent'])
  })

  it('跨天按 paidDate 倒序，与 paidAt 的时分无关', () => {
    const bills = [
      bill('a', { paidDate: '2026-11-20', paidAt: '2026-11-20T09:00:00.000Z' }),
      bill('b', { paidDate: '2026-12-01', paidAt: '2026-12-01T00:10:00.000Z' }),
    ]
    expect(recentTransactions(bills).map(b => b.id)).toEqual(['b', 'a'])
  })

  it('没有 paidDate 的已付账单沉底，不会被未来 dueDate 顶到第一行', () => {
    const bills = [
      bill('imported', { paidDate: undefined, dueDate: '2026-12-31' }),
      bill('today', { paidDate: '2026-12-02', paidAt: '2026-12-02T02:00:00.000Z' }),
    ]
    expect(recentTransactions(bills).map(b => b.id)).toEqual(['today', 'imported'])
  })

  it('旧数据无 paidAt：同一天保持数组原序（稳定，不再反向）', () => {
    const bills = [bill('rent'), bill('hygiene'), bill('deposit')]
    expect(recentTransactions(bills).map(b => b.id)).toEqual(['rent', 'hygiene', 'deposit'])
  })

  it('未收/取消/逾期不进流水；只取前 N 条', () => {
    const bills = [
      bill('p'), bill('x', { status: 'pending', paidDate: undefined, paidAt: undefined }),
      bill('c', { status: 'cancelled' }), bill('o', { status: 'overdue' }),
      bill('r', { status: 'refunded', amount: -100 }),
      ...Array.from({ length: 8 }, (_, i) => bill(`n${i}`, { paidDate: `2026-11-0${i + 1}` })),
    ]
    const out = recentTransactions(bills)
    expect(out.map(b => b.id)).not.toContain('x')
    expect(out.map(b => b.id)).not.toContain('c')
    expect(out.map(b => b.id)).not.toContain('o')
    expect(out).toHaveLength(6)
    expect(out[0].id).toBe('p') // 12-01 最新
  })
})

describe('收款时刻 paidAt：写入时机（store）', () => {
  beforeEach(() => {
    useStore.setState({ bills: [] } as any)
  })

  it('pending → paid：记下此刻', () => {
    useStore.setState({ bills: [bill('b1', { status: 'pending', paidDate: undefined })] } as any)
    useStore.getState().updateBill('b1', { status: 'paid', paidDate: '2026-12-02' } as any)
    expect(useStore.getState().bills[0].paidAt).toBeTruthy()
  })

  it('普通编辑（改备注/改日期）不刷新 paidAt，保住真实先后', () => {
    const at = '2026-12-01T05:00:00.000Z'
    useStore.setState({ bills: [bill('b1', { paidAt: at })] } as any)
    useStore.getState().updateBill('b1', { description: '改个备注' } as any)
    expect(useStore.getState().bills[0].paidAt).toBe(at)
  })

  it('撤回收款（paid → pending）清空 paidAt', () => {
    useStore.setState({ bills: [bill('b1', { paidAt: '2026-12-01T05:00:00.000Z' })] } as any)
    useStore.getState().updateBill('b1', { status: 'pending', paidDate: undefined } as any)
    expect(useStore.getState().bills[0].paidAt).toBeUndefined()
  })

  it('addBill 建单即已收/已退 → 有 paidAt；建单为未收 → 无 paidAt', () => {
    const s = useStore.getState()
    s.addBill(bill('ignored-id') as any)
    s.addBill(bill('ignored-id', { status: 'pending', paidDate: undefined }) as any)
    const [paid, pending] = useStore.getState().bills
    expect(paid.paidAt).toBeTruthy()
    expect(pending.paidAt).toBeUndefined()
  })
})
