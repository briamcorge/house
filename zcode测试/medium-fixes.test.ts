import { describe, it, expect, beforeEach, vi } from 'vitest'

// 与 push-gate-deletions.test.ts 相同：必须先装 localStorage 桩，再加载 store/persist。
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
  if (typeof (globalThis as any).window === 'undefined') {
    ;(globalThis as any).window = { localStorage: stub }
  }
})

import { useStore } from '../src/store/useStore'
import { buildBillBaseData } from '../src/utils/bill-form'
import { parseSheetRows, STRING_FIELDS } from '../src/lib/excel-io'
import { clearAllLocalReceipts } from '../src/lib/deletion-receipt'
import type { Bill } from '../src/types'

const property = (id = 'p-1') => ({
  id, address: '测试房源', createdAt: '2026-01-01T00:00:00.000Z',
})

const room = (id = 'room-1', propertyId = 'p-1') => ({
  id, propertyId, label: 'A' as const, roomType: '主卧', status: 'occupied' as const,
  createdAt: '2026-01-01T00:00:00.000Z',
})

const tenant = (id = 't-1', roomId = 'room-1') => ({
  id, displayId: 'ZL-0001', name: '张三', roomId,
  contractStart: '2026-01-01', contractEnd: '2026-12-31',
  monthlyRent: 1000, paymentMethod: 'monthly' as const, advanceDays: 0,
  status: 'active' as const, createdAt: '2026-01-01T00:00:00.000Z',
})

const bill = (id: string, extra: Partial<Bill> = {}): Bill => ({
  id, propertyId: 'p-1', roomId: 'room-1', tenantId: 't-1',
  amount: 1000, type: 'rent', status: 'pending', direction: 'receivable',
  dueDate: '2026-11-01', description: '第1期 月租 2026-11-01 ~ 2026-11-30',
  periodStart: '2026-11-01', periodEnd: '2026-11-30',
  createdAt: '2026-10-01T00:00:00.000Z', ...extra,
})

function seedStore(partial: any = {}) {
  useStore.setState({
    properties: [], rooms: [], tenants: [], bills: [], landlordContracts: [],
    profitRecords: [], trash: [], auditLogs: [], ...partial,
  } as any)
}

beforeEach(() => {
  clearAllLocalReceipts()
  seedStore()
})

describe('M6 删除房源/房间保留已付及已退还账单，作废账单不保留', () => {
  const mixedBills = () => [
    bill('b-paid', { status: 'paid', paidDate: '2026-11-01' }),
    bill('b-refunded', { status: 'refunded', amount: -1000, paidDate: '2026-11-15' }),
    bill('b-pending', { status: 'pending' }),
    bill('b-cancelled', { status: 'cancelled' }),
  ]

  it('删除房源选择保留账单： paid/refunded 保留，pending/cancelled 进回收站', () => {
    seedStore({ properties: [property()], rooms: [room()], tenants: [tenant()], bills: mixedBills() })
    useStore.getState().deleteProperty('p-1', true)
    const s = useStore.getState()
    expect(s.bills.map(b => b.id).sort()).toEqual(['b-paid', 'b-refunded'])
    expect(s.trash.filter(t => t.type === 'bill').map(t => t.originalId).sort()).toEqual(['b-cancelled', 'b-pending'])
  })

  it('删除房源选择全部删除：所有账单都进回收站', () => {
    seedStore({ properties: [property()], rooms: [room()], tenants: [tenant()], bills: mixedBills() })
    useStore.getState().deleteProperty('p-1', false)
    const s = useStore.getState()
    expect(s.bills).toHaveLength(0)
    expect(s.trash.filter(t => t.type === 'bill').map(t => t.originalId).sort()).toEqual([
      'b-cancelled', 'b-paid', 'b-pending', 'b-refunded',
    ])
  })

  it('删除房间：paid/refunded 保留，pending/cancelled 进回收站', () => {
    seedStore({ rooms: [room()], bills: mixedBills() })
    useStore.getState().deleteRoom('room-1')
    const s = useStore.getState()
    expect(s.bills.map(b => b.id).sort()).toEqual(['b-paid', 'b-refunded'])
    expect(s.trash.filter(t => t.type === 'bill').map(t => t.originalId).sort()).toEqual(['b-cancelled', 'b-pending'])
  })
})

describe('M8 编辑已退还账单保留 paidDate', () => {
  const refundedBill = bill('b-ref', {
    status: 'refunded', paidDate: '2026-10-24',
    description: '退租金', periodStart: undefined, periodEnd: undefined,
  })

  it('buildBillBaseData 对 refunded 保留原 paidDate（即使本次未传 paidDate）', () => {
    const base = buildBillBaseData({
      direction: 'receivable',
      editingBill: refundedBill,
      propertyId: 'p-1',
      roomId: 'room-1',
      tenantId: 't-1',
      landlordContractId: '',
      amount: 1000,
      type: 'rent',
      status: 'refunded',
      dueDate: '2026-11-01',
      paidDate: undefined,
      description: '退租金',
    })
    expect(base.paidDate).toBe('2026-10-24')
  })

  it('store 保存编辑后的 refunded 账单不会清空 paidDate', () => {
    seedStore({ bills: [refundedBill] })
    const base = buildBillBaseData({
      direction: 'receivable',
      editingBill: refundedBill,
      propertyId: 'p-1',
      roomId: 'room-1',
      tenantId: 't-1',
      landlordContractId: '',
      amount: 1000,
      type: 'rent',
      status: 'refunded',
      dueDate: '2026-11-01',
      paidDate: '2026-10-24',
      description: '退租金（改备注）',
    })
    useStore.getState().updateBill('b-ref', base)
    expect(useStore.getState().bills.find(b => b.id === 'b-ref')!.paidDate).toBe('2026-10-24')
  })
})

describe('M9 应付账单不归属租客：保存时清除 tenantId，删除租客时不误删', () => {
  it('buildBillBaseData 在 payable 方向清空 tenantId/roomId', () => {
    const base = buildBillBaseData({
      direction: 'payable',
      editingBill: bill('b-1'),
      propertyId: 'p-1',
      roomId: 'room-1',
      tenantId: 't-1',
      landlordContractId: 'lc-1',
      amount: 1000,
      type: 'rent',
      status: 'pending',
      dueDate: '2026-11-01',
      description: '房租',
    })
    expect(base.tenantId).toBeUndefined()
    expect(base.roomId).toBeUndefined()
    expect(base.propertyId).toBe('p-1')
    expect(base.landlordContractId).toBe('lc-1')
  })

  it('应收账单改成应付后保存，删除租客不会误删该应付账单', () => {
    seedStore({ rooms: [room()], tenants: [tenant()], bills: [bill('b-1')] })
    const base = buildBillBaseData({
      direction: 'payable',
      editingBill: bill('b-1'),
      propertyId: 'p-1',
      roomId: 'room-1',
      tenantId: 't-1',
      landlordContractId: '',
      amount: 1000,
      type: 'rent',
      status: 'pending',
      dueDate: '2026-11-01',
      description: '房租',
    })
    useStore.getState().updateBill('b-1', base)
    const saved = useStore.getState().bills.find(b => b.id === 'b-1')!
    expect(saved.direction).toBe('payable')
    expect(saved.tenantId).toBeUndefined()

    useStore.getState().deleteTenant('t-1')
    expect(useStore.getState().bills.some(b => b.id === 'b-1')).toBe(true)
  })

  it('历史脏数据：带 tenantId 的应付账单在删除租客时保留，仅应收账单进回收站', () => {
    const dirtyPayable = bill('b-dirty-payable', {
      direction: 'payable', tenantId: 't-1', roomId: 'room-1', landlordContractId: 'lc-1',
    })
    const receivable = bill('b-receivable', { direction: 'receivable', tenantId: 't-1' })
    seedStore({ rooms: [room()], tenants: [tenant()], bills: [dirtyPayable, receivable] })

    useStore.getState().deleteTenant('t-1')
    const s = useStore.getState()
    expect(s.bills.map(b => b.id)).toEqual(['b-dirty-payable'])
    expect(s.trash.filter(t => t.type === 'bill').map(t => t.originalId)).toEqual(['b-receivable'])
    expect(s.trash.some(t => t.type === 'bill' && t.originalId === 'b-dirty-payable')).toBe(false)
  })
})

describe('M12 合同编号 displayId 类型容错', () => {
  it('Excel 导入时数字型合同编号会转成字符串', () => {
    expect(STRING_FIELDS.has('displayId')).toBe(true)
    const tenantRows = parseSheetRows([{ '合同编号': 12345 }], '租客')
    expect(tenantRows[0].displayId).toBe('12345')
    expect(typeof tenantRows[0].displayId).toBe('string')
    const contractRows = parseSheetRows([{ '合同编号': 678 }], '代理合同')
    expect(contractRows[0].displayId).toBe('678')
  })

  it('nextDisplayId 遇到非字符串租客编号不抛 TypeError，仍能生成新编号', () => {
    seedStore({ tenants: [{ ...tenant('t-1', 'room-1'), displayId: 123 as any }] })
    expect(() => useStore.getState().addTenant({
      name: '李四', roomId: 'room-1', contractStart: '2026-01-01', contractEnd: '2026-12-31',
      monthlyRent: 1000, paymentMethod: 'monthly', advanceDays: 0, status: 'active',
    })).not.toThrow()
    const added = useStore.getState().tenants.find(t => t.name === '李四')!
    expect(added.displayId).toBe('ZL-0001')
  })

  it('nextDisplayId 遇到非字符串业主合同编号不抛 TypeError，仍能生成新编号', () => {
    seedStore({
      landlordContracts: [{
        id: 'lc-1', displayId: 999 as any, propertyId: 'p-1', monthlyRent: 2000,
        paymentMethod: 'monthly', contractStart: '2026-01-01', contractEnd: '2026-12-31',
        status: 'active', createdAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    expect(() => useStore.getState().addLandlordContract({
      propertyId: 'p-1', monthlyRent: 2000, paymentMethod: 'monthly',
      contractStart: '2026-01-01', contractEnd: '2026-12-31', status: 'active',
    })).not.toThrow()
    const added = useStore.getState().landlordContracts.find(c => c.id !== 'lc-1')!
    expect(added.displayId).toBe('DL-0001')
  })
})
