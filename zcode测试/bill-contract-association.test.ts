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

import { hasPayableAssociationChanged, isLandlordContractForProperty } from '../src/utils/bill-form'
import { useStore } from '../src/store/useStore'

const CONTRACTS = [
  { id: 'contract-a', propertyId: 'property-a' },
  { id: 'contract-b', propertyId: 'property-b' },
]

function basePayable(propertyId: string, landlordContractId?: string) {
  return {
    propertyId,
    landlordContractId,
    amount: 1000,
    type: 'rent' as const,
    status: 'pending' as const,
    direction: 'payable' as const,
    dueDate: '2026-01-01',
    description: '测试账单',
  }
}

beforeEach(() => {
  localStorage.clear()
  useStore.setState({
    properties: [],
    rooms: [],
    tenants: [],
    bills: [],
    landlordContracts: [
      { id: 'contract-a', displayId: 'DL-0001', propertyId: 'property-a', monthlyRent: 1000, paymentMethod: 'monthly', contractStart: '2026-01-01', contractEnd: '2026-12-30', status: 'active', createdAt: 'x' },
      { id: 'contract-b', displayId: 'DL-0002', propertyId: 'property-b', monthlyRent: 1000, paymentMethod: 'monthly', contractStart: '2026-01-01', contractEnd: '2026-12-30', status: 'active', createdAt: 'x' },
    ],
    profitRecords: [],
    trash: [],
    auditLogs: [],
    settings: { showPropertyBills: true },
  } as any)
})

describe('H4 应付账单与业主合同归属', () => {
  it('合同必须属于所选房源；空合同允许作为临时账单', () => {
    expect(isLandlordContractForProperty('contract-a', 'property-a', CONTRACTS)).toBe(true)
    expect(isLandlordContractForProperty('contract-a', 'property-b', CONTRACTS)).toBe(false)
    expect(isLandlordContractForProperty('', 'property-b', CONTRACTS)).toBe(true)
    expect(isLandlordContractForProperty('contract-a', '', CONTRACTS)).toBe(false)
  })

  it('store.addBill 拒绝“房源 B + 合同 A”', () => {
    const ok = useStore.getState().addBill(basePayable('property-b', 'contract-a'))
    expect(ok).toBe(false)
    expect(useStore.getState().bills).toHaveLength(0)
  })

  it('store.addBill 接受匹配的房源与合同', () => {
    const ok = useStore.getState().addBill(basePayable('property-a', 'contract-a'))
    expect(ok).toBe(true)
    expect(useStore.getState().bills).toHaveLength(1)
  })

  it('store.updateBill 改房源但未清旧合同时拒绝保存', () => {
    const okAdd = useStore.getState().addBill(basePayable('property-a', 'contract-a'))
    expect(okAdd).toBe(true)
    const id = useStore.getState().bills[0].id

    const okUpdate = useStore.getState().updateBill(id, { propertyId: 'property-b' })
    expect(okUpdate).toBe(false)
    expect(useStore.getState().bills[0].propertyId).toBe('property-a')
    expect(useStore.getState().bills[0].landlordContractId).toBe('contract-a')
  })

  it('store.updateBill 同时清空旧合同时可改到新房源', () => {
    useStore.getState().addBill(basePayable('property-a', 'contract-a'))
    const id = useStore.getState().bills[0].id

    const okUpdate = useStore.getState().updateBill(id, { propertyId: 'property-b', landlordContractId: undefined })
    expect(okUpdate).toBe(true)
    expect(useStore.getState().bills[0].propertyId).toBe('property-b')
    expect(useStore.getState().bills[0].landlordContractId).toBeUndefined()
  })

  it('旧版本已错挂的应付账单，状态/付款/备注更新仍可正常保存', () => {
    useStore.setState({
      bills: [{
        id: 'legacy-wrong-link',
        ...basePayable('property-b', 'contract-a'),
        status: 'pending',
        createdAt: 'x',
      }],
    } as any)
    expect(hasPayableAssociationChanged(useStore.getState().bills[0], 'payable', 'property-b', 'contract-a')).toBe(false)

    const paid = useStore.getState().updateBill('legacy-wrong-link', { status: 'paid', paidDate: '2026-01-02' })
    expect(paid).toBe(true)
    expect(useStore.getState().bills[0].status).toBe('paid')

    const noted = useStore.getState().updateBill('legacy-wrong-link', { description: '仅改备注' })
    expect(noted).toBe(true)
    expect(useStore.getState().bills[0].description).toBe('仅改备注')
  })

  it('删除房源/合同后保留的历史应付账单仍可编辑备注', () => {
    useStore.setState({
      bills: [{
        id: 'retained-paid',
        propertyId: 'deleted-property',
        landlordContractId: 'deleted-contract',
        amount: 1000,
        type: 'rent',
        status: 'paid',
        direction: 'payable',
        dueDate: '2026-01-01',
        paidDate: '2026-01-01',
        description: '旧备注',
        createdAt: 'x',
      }],
    } as any)
    const ok = useStore.getState().updateBill('retained-paid', { description: '保留账单改备注' })
    expect(ok).toBe(true)
    expect(useStore.getState().bills[0].description).toBe('保留账单改备注')
  })
})
