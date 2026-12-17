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
})

import { planPartialPayment } from '../src/utils/payment-split'
import { useStore } from '../src/store/useStore'
import { checkPushGate, setCloudSummary } from '../src/lib/supabase'
import { clearAllLocalReceipts } from '../src/lib/deletion-receipt'
import { calculatePeriodProfit } from '../src/utils/profit'

const bill = (extra: any = {}) => ({
  id: 'b-1',
  propertyId: 'p-1',
  roomId: 'room-1',
  tenantId: 't-1',
  amount: 1000,
  type: 'rent',
  direction: 'receivable',
  status: 'pending',
  dueDate: '2026-11-01',
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  description: '第1期 月租 2026-11-01 ~ 2026-11-30',
  createdAt: '2026-10-01T00:00:00.000Z',
  ...extra,
})

function seedStore(partial: any) {
  useStore.setState({
    properties: [], rooms: [], tenants: [], bills: [], landlordContracts: [], profitRecords: [], trash: [],
    ...partial,
  } as any)
}

function snap7() {
  const s = useStore.getState()
  return {
    properties: s.properties, rooms: s.rooms, tenants: s.tenants, bills: s.bills,
    landlordContracts: s.landlordContracts, profitRecords: s.profitRecords, trash: s.trash,
  }
}

function baseInput(overrides: any = {}) {
  return {
    bill: bill(),
    paidAmount: 400,
    paidDate: '2026-10-24',
    today: '2026-10-24',
    payPeriodStart: '2026-11-01',
    payPeriodEnd: '2026-11-12',
    remainingDueDate: '2026-12-15',
    ...overrides,
  }
}

beforeEach(() => {
  clearAllLocalReceipts()
  seedStore({})
})

describe('planPartialPayment', () => {
  it('剩余金额留在原账单，已收部分新开一张已付账单，且不写 paidAmount', () => {
    const plan = planPartialPayment(baseInput())

    expect(plan.remainingAmount).toBe(600)
    expect(plan.remainingPatch).toMatchObject({
      amount: 600,
      paidDate: undefined,
      dueDate: '2026-12-15',
      status: 'pending',
      periodStart: '2026-11-13',
      periodEnd: '2026-11-30',
    })
    expect(plan.remainingPatch.description).toBe('第1期 月租 2026-11-13 ~ 2026-11-30')

    expect(plan.paidBill).toMatchObject({
      amount: 400,
      status: 'paid',
      dueDate: '2026-11-01',
      paidDate: '2026-10-24',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-12',
    })
    expect(plan.paidBill.description).toBe('第1期 月租 2026-11-01 ~ 2026-11-12')
    expect((plan.paidBill as any).paidAmount).toBeUndefined()
  })

  it('剩余应缴日早于今天 → overdue；等于今天 → pending', () => {
    expect(planPartialPayment(baseInput({ remainingDueDate: '2026-10-23' })).remainingPatch.status).toBe('overdue')
    expect(planPartialPayment(baseInput({ remainingDueDate: '2026-10-24' })).remainingPatch.status).toBe('pending')
    expect(planPartialPayment(baseInput({ remainingDueDate: '2026-10-25' })).remainingPatch.status).toBe('pending')
  })

  it('未传剩余应缴日时不改 dueDate/status（非房租路径保持原行为）', () => {
    const plan = planPartialPayment(baseInput({ remainingDueDate: undefined }))
    expect(plan.remainingPatch.dueDate).toBeUndefined()
    expect(plan.remainingPatch.status).toBeUndefined()
    expect(plan.remainingPatch.amount).toBe(600)
  })

  it('业主房租（payable）同样支持剩余应付日期，并按日期重算状态', () => {
    const payable = bill({
      direction: 'payable',
      roomId: undefined,
      tenantId: undefined,
      landlordContractId: 'lc-1',
    })

    const future = planPartialPayment(baseInput({
      bill: payable,
      payPeriodStart: undefined,
      payPeriodEnd: undefined,
      remainingDueDate: '2026-12-15',
    }))
    expect(future.remainingPatch).toMatchObject({
      amount: 600,
      dueDate: '2026-12-15',
      status: 'pending',
    })
    expect(future.paidBill).toMatchObject({
      amount: 400,
      status: 'paid',
      direction: 'payable',
      landlordContractId: 'lc-1',
    })

    const past = planPartialPayment(baseInput({
      bill: payable,
      remainingDueDate: '2026-10-01',
    }))
    expect(past.remainingPatch.status).toBe('overdue')
    expect(past.remainingPatch.dueDate).toBe('2026-10-01')
  })

  it('原账单没有期间时不生成剩余期间，但金额和 dueDate 仍生效', () => {
    const noPeriod = bill({
      periodStart: undefined,
      periodEnd: undefined,
      description: '第1期 月租',
    })
    const plan = planPartialPayment(baseInput({ bill: noPeriod }))
    expect(plan.remainingRange).toBeUndefined()
    expect(plan.remainingPatch.periodStart).toBeUndefined()
    expect(plan.remainingPatch.periodEnd).toBeUndefined()
    expect(plan.remainingPatch.description).toBeUndefined()
    expect(plan.remainingPatch.dueDate).toBe('2026-12-15')
  })

  it('剩余期间反置时保留原元数据（本次已覆盖整期）', () => {
    const plan = planPartialPayment(baseInput({
      paidAmount: 995,
      payPeriodEnd: '2026-11-30',
    }))
    expect(plan.remainingAmount).toBe(5)
    expect(plan.remainingRange).toBeUndefined()
    expect(plan.remainingPatch.periodStart).toBeUndefined()
    expect(plan.remainingPatch.periodEnd).toBeUndefined()
  })

  it('多次拆分按分四舍五入，不产生浮点残留', () => {
    const plan = planPartialPayment(baseInput({
      bill: bill({ amount: 100 }),
      paidAmount: 33.33,
    }))
    expect(plan.remainingAmount).toBe(66.67)
  })

  it('全额/非法金额/已收账单/非法日期会被拒绝', () => {
    expect(() => planPartialPayment(baseInput({ paidAmount: 1000 }))).toThrow()
    expect(() => planPartialPayment(baseInput({ paidAmount: 0 }))).toThrow()
    expect(() => planPartialPayment(baseInput({ bill: bill({ status: 'paid' }) }))).toThrow()
    expect(() => planPartialPayment(baseInput({ bill: bill({ status: 'refunded' }) }))).toThrow()
    expect(() => planPartialPayment(baseInput({ remainingDueDate: '2026/12/15' }))).toThrow()
  })

  it('已取消账单保留 cancelled，不被日期改成 pending', () => {
    const plan = planPartialPayment(baseInput({ bill: bill({ status: 'cancelled' }) }))
    expect(plan.remainingPatch.status).toBe('cancelled')
  })
})

describe('部分收款 + 真实 store + 推送闸门', () => {
  it('两次 action 后：原账单剩 600、新账单已收 400，且闸门不拦', () => {
    seedStore({ bills: [bill()] })

    const before = snap7()
    setCloudSummary(before)

    const plan = planPartialPayment(baseInput())
    const okUpdate = useStore.getState().updateBill('b-1', plan.remainingPatch)
    const okAdd = useStore.getState().addBill(plan.paidBill)

    expect(okUpdate).toBe(true)
    expect(okAdd).toBe(true)

    const bills = useStore.getState().bills
    expect(bills).toHaveLength(2)

    const remaining = bills.find(b => b.id === 'b-1')!
    expect(remaining.amount).toBe(600)
    expect(remaining.paidDate).toBeUndefined()
    expect(remaining.dueDate).toBe('2026-12-15')
    expect(remaining.status).toBe('pending')

    const paid = bills.find(b => b.id !== 'b-1')!
    expect(paid.amount).toBe(400)
    expect(paid.status).toBe('paid')
    expect(paid.paidDate).toBe('2026-10-24')
    expect(paid.dueDate).toBe('2026-11-01')
    expect(paid.paidAmount).toBeUndefined()

    expect(checkPushGate(snap7()).blocked).toBe(false)
  })

  it('原账单已逾期，改成未来应缴日后同步回到 pending', () => {
    seedStore({ bills: [bill({ status: 'overdue' })] })
    const plan = planPartialPayment(baseInput())
    useStore.getState().updateBill('b-1', plan.remainingPatch)
    const remaining = useStore.getState().bills.find(b => b.id === 'b-1')!
    expect(remaining.status).toBe('pending')
  })

  it('改剩余应缴日期/pending-overdue 不影响房租利润计算', () => {
    const tenant = {
      id: 't-1', displayId: 'ZL-0001', name: '张三', roomId: 'room-1',
      contractStart: '2026-01-01', contractEnd: '2026-12-31',
      monthlyRent: 1000, paymentMethod: 'monthly', advanceDays: 0,
      status: 'active', createdAt: '2026-01-01T00:00:00.000Z',
    }
    const room = {
      id: 'room-1', propertyId: 'p-1', label: 'A', roomType: '',
      status: 'occupied', createdAt: '2026-01-01T00:00:00.000Z',
    }
    const paidPart = bill({
      id: 'b-paid', amount: 400, status: 'paid', paidDate: '2026-11-12',
      periodStart: '2026-11-01', periodEnd: '2026-11-12',
      description: '第1期 月租 2026-11-01 ~ 2026-11-12',
    })
    const remaining = bill({
      id: 'b-remaining', amount: 600, status: 'overdue', dueDate: '2025-01-01',
      periodStart: '2026-11-13', periodEnd: '2026-11-30',
      description: '第1期 月租 2026-11-13 ~ 2026-11-30',
    })

    const before = calculatePeriodProfit(
      '2026-11-01', '2026-11-30', 0, [tenant as any], [room as any], [paidPart as any, remaining as any],
    )
    const after = calculatePeriodProfit(
      '2026-11-01', '2026-11-30', 0, [tenant as any], [room as any],
      [paidPart as any, { ...remaining, status: 'pending', dueDate: '2026-12-15' } as any],
    )

    expect(after.profitAmount).toBe(before.profitAmount)
    expect(after.tenantIncome).toBe(before.tenantIncome)
    expect(after.allPaid).toBe(before.allPaid)
  })
})
describe('applyPartialPayment：一次 set 完成两笔写入（2026-11-28 审计修复）', () => {
  it('原账单变剩余额 + 新增已收账单', () => {
    seedStore({ bills: [bill()] })
    const plan = planPartialPayment({
      bill: bill(), paidAmount: 400, paidDate: '2026-11-10', today: '2026-11-10',
    })
    const ok = useStore.getState().applyPartialPayment('b-1', plan.remainingPatch, plan.paidBill)
    expect(ok).toBe(true)
    const bills = useStore.getState().bills
    expect(bills).toHaveLength(2)
    expect(bills.find((b: any) => b.id === 'b-1')!.amount).toBe(600)
    expect(bills.find((b: any) => b.status === 'paid')!.amount).toBe(400)
  })

  it('离线被拦时返回 false，且原账单原封不动（不会只写一半）', () => {
    seedStore({ bills: [bill()] })
    const plan = planPartialPayment({
      bill: bill(), paidAmount: 400, paidDate: '2026-11-10', today: '2026-11-10',
    })
    const realNav = globalThis.navigator
    vi.stubGlobal('navigator', { onLine: false })
    vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} })
    try {
      const ok = useStore.getState().applyPartialPayment('b-1', plan.remainingPatch, plan.paidBill)
      expect(ok).toBe(false)
      const bills = useStore.getState().bills
      expect(bills).toHaveLength(1)
      expect(bills[0].amount).toBe(1000)
    } finally {
      vi.stubGlobal('navigator', realNav)
    }
  })

  it('业主房租部分付款：剩余额按新应付日判断，新增已付账单保持 payable', () => {
    const payable = bill({
      direction: 'payable',
      roomId: undefined,
      tenantId: undefined,
      landlordContractId: 'lc-1',
    })
    seedStore({ bills: [payable] })
    const plan = planPartialPayment({
      bill: payable, paidAmount: 400, paidDate: '2026-11-10', today: '2026-11-10',
      remainingDueDate: '2026-12-15',
    })
    const ok = useStore.getState().applyPartialPayment('b-1', plan.remainingPatch, plan.paidBill)
    expect(ok).toBe(true)
    const bills = useStore.getState().bills
    expect(bills).toHaveLength(2)

    const remaining = bills.find((b: any) => b.id === 'b-1')!
    expect(remaining.amount).toBe(600)
    expect(remaining.status).toBe('pending')
    expect(remaining.dueDate).toBe('2026-12-15')
    expect(remaining.direction).toBe('payable')

    const paid = bills.find((b: any) => b.id !== 'b-1')!
    expect(paid.amount).toBe(400)
    expect(paid.status).toBe('paid')
    expect(paid.direction).toBe('payable')
    expect(paid.landlordContractId).toBe('lc-1')
  })
})
describe('部分收款：期间止于虚拟 2/30 时，剩余期从 3/01 开始', () => {
  it('不会因为 new Date("2026-02-30") 进位而跳过 03-01、03-02', () => {
    const b = bill({
      amount: 4000,
      periodStart: '2026-02-01',
      periodEnd: '2026-03-30',
      description: '第2期 月租 2026-02-01 ~ 2026-03-30',
    })
    const plan = planPartialPayment({
      bill: b,
      paidAmount: 2000,
      paidDate: '2026-02-25',
      today: '2026-02-25',
      payPeriodStart: '2026-02-01',
      payPeriodEnd: '2026-02-30',
    })
    expect(plan.remainingRange).toEqual({ start: '2026-03-01', end: '2026-03-30' })
  })
})

// ============================================================
// 押金判定统一（2026-11-28 审计第 10 条）：type=other + 描述含「押金」不计入收入
// ============================================================
describe('押金口径统一：描述含押金的 other 账单不算收入', () => {
  it('已收押金（type=other、描述=押金）不计入 tenantIncome，也不进费用明细', () => {
    const tenant = { id: 't1', name: '张三', roomId: 'r1', status: 'active', monthlyRent: 2000, contractStart: '2026-01-01', contractEnd: '2026-12-30' }
    const room = { id: 'r1', propertyId: 'p1', label: 'A', status: 'occupied' }
    const rentBill = {
      id: 'b1', roomId: 'r1', tenantId: 't1', type: 'rent', amount: 2000, status: 'paid',
      direction: 'receivable', dueDate: '2026-01-01', paidDate: '2026-01-01',
      periodStart: '2026-01-01', periodEnd: '2026-01-30', description: '第1期 月租 2026-01-01 ~ 2026-01-30',
    }
    const depositAsOther = {
      id: 'b2', roomId: 'r1', tenantId: 't1', type: 'other', amount: 2000, status: 'paid',
      direction: 'receivable', dueDate: '2026-01-01', paidDate: '2026-01-01', description: '押金',
    }
    const res = calculatePeriodProfit('2026-01-01', '2026-01-30', 0, [tenant as any], [room as any], [rentBill as any, depositAsOther as any])
    expect(res.tenantIncome).toBe(2000)
    const depGroup = res.tenants[0].feeBreakdown.find((f: any) => f.label.includes('押金'))
    expect(depGroup).toBeUndefined()
  })
})

// ============================================================
// 撤回收款：已收部分并回剩余账单（2026-12-15）
// 用户场景：20700 未付 → 付 13800 拆成「6900 未付 + 13800 已收」→ 撤回 13800，
// 期望恢复成一张 20700 未付，而不是留下 6900 + 13800 两张未付。
// ============================================================
describe('撤回收款：已收部分并回剩余账单', () => {
  const splitPair = () => [
    bill({
      id: 'b-paid', amount: 400, status: 'paid', paidDate: '2026-10-24',
      dueDate: '2026-11-01',
      periodStart: '2026-11-01', periodEnd: '2026-11-12',
      description: '第1期 月租 2026-11-01 ~ 2026-11-12',
      splitFromBillId: 'b-rem',
    } as any),
    bill({
      id: 'b-rem', amount: 600, status: 'pending',
      dueDate: '2026-12-15',
      periodStart: '2026-11-13', periodEnd: '2026-11-30',
      description: '第1期 月租 2026-11-13 ~ 2026-11-30',
    } as any),
  ]

  it('已收改回未收时并回剩余账单：金额、期间、描述恢复为原账单，已收账单进回收站', () => {
    seedStore({ bills: splitPair() })
    const ok = useStore.getState().updateBill('b-paid', { status: 'pending', paidDate: undefined })
    expect(ok).toBe(true)

    const bills = useStore.getState().bills
    expect(bills).toHaveLength(1)
    const merged = bills[0]
    expect(merged.id).toBe('b-rem')
    expect(merged.amount).toBe(1000)
    expect(merged.status).toBe('pending')
    expect(merged.paidDate).toBeUndefined()
    expect(merged.dueDate).toBe('2026-11-01')
    expect(merged.periodStart).toBe('2026-11-01')
    expect(merged.periodEnd).toBe('2026-11-30')
    expect(merged.description).toBe('第1期 月租 2026-11-01 ~ 2026-11-30')
    expect(merged.splitFromBillId).toBeUndefined()

    const trash = useStore.getState().trash
    expect(trash).toHaveLength(1)
    expect(trash[0].originalId).toBe('b-paid')
    expect((trash[0].data as any).amount).toBe(400)
  })

  it('部分收款后立即撤回：1000 → 400/600 → 撤回后恢复 1000 单张', () => {
    seedStore({ bills: [bill()] })
    const plan = planPartialPayment(baseInput())
    useStore.getState().applyPartialPayment('b-1', plan.remainingPatch, plan.paidBill)

    const paid = useStore.getState().bills.find((b: any) => b.status === 'paid')!
    expect(paid.splitFromBillId).toBe('b-1')
    expect(useStore.getState().bills.find((b: any) => b.id === 'b-1')!.splitFromBillId).toBeUndefined()

    useStore.getState().updateBill(paid.id, { status: 'pending', paidDate: undefined })

    const bills = useStore.getState().bills
    expect(bills).toHaveLength(1)
    expect(bills[0].amount).toBe(1000)
    expect(bills[0].status).toBe('pending')
    expect(bills[0].periodStart).toBe('2026-11-01')
    expect(bills[0].periodEnd).toBe('2026-11-30')
    expect(bills[0].description).toBe('第1期 月租 2026-11-01 ~ 2026-11-30')
  })

  it('旧数据没有拆单关联字段时，按同期间前缀 + 期间首尾相接识别并合并', () => {
    const [paid, rem] = splitPair()
    delete (paid as any).splitFromBillId
    seedStore({ bills: [paid, rem] })

    useStore.getState().updateBill('b-paid', { status: 'pending', paidDate: undefined })
    const bills = useStore.getState().bills
    expect(bills).toHaveLength(1)
    expect(bills[0].amount).toBe(1000)
    expect(bills[0].description).toBe('第1期 月租 2026-11-01 ~ 2026-11-30')
  })

  it('剩余账单已被付清时不做合并（真实已收的钱不能跟着退回）', () => {
    const [paid, rem] = splitPair()
    seedStore({ bills: [paid, { ...rem, status: 'paid' }] })

    useStore.getState().updateBill('b-paid', { status: 'pending', paidDate: undefined })
    const bills = useStore.getState().bills
    expect(bills).toHaveLength(2)
    expect(bills.find((b: any) => b.id === 'b-paid')!.amount).toBe(400)
    expect(bills.find((b: any) => b.id === 'b-rem')!.amount).toBe(600)
  })

  it('两次部分收款后撤回第一笔：期间不相接则不合并，避免中间那段重复计入利润', () => {
    seedStore({ bills: [bill()] })
    // 第一次：收 400（11-01~11-12），剩余 600（11-13~11-30）
    const p1 = planPartialPayment(baseInput())
    useStore.getState().applyPartialPayment('b-1', p1.remainingPatch, p1.paidBill)
    const paid1 = useStore.getState().bills.find((b: any) => b.status === 'paid')!

    // 第二次：剩余 600 再收 200（11-13~11-20），剩余 400（11-21~11-30）
    const rem1 = useStore.getState().bills.find((b: any) => b.id === 'b-1')!
    const p2 = planPartialPayment({
      bill: rem1, paidAmount: 200, paidDate: '2026-11-20', today: '2026-11-20',
      payPeriodStart: '2026-11-13', payPeriodEnd: '2026-11-20',
    })
    useStore.getState().applyPartialPayment('b-1', p2.remainingPatch, p2.paidBill)

    // 撤回第一笔 400：与当前剩余（11-21~11-30）中间隔着已收 200，不合并
    useStore.getState().updateBill(paid1.id, { status: 'pending', paidDate: undefined })
    const bills = useStore.getState().bills
    expect(bills).toHaveLength(3)
    expect(bills.filter((b: any) => b.status === 'paid')).toHaveLength(1)
    expect(bills.reduce((s: number, b: any) => s + b.amount, 0)).toBe(1000)
  })

  it('旧数据两笔同为整期描述（收款覆盖整期、剩余账单保留原期间）也能识别并合并', () => {
    const fullDesc = '第1期 月租 2026-11-01 ~ 2026-11-30'
    const paid = bill({
      id: 'b-paid', amount: 13800, status: 'paid', paidDate: '2026-10-24',
      dueDate: '2026-11-01', periodStart: '2026-11-01', periodEnd: '2026-11-30',
      description: fullDesc,
    } as any)
    const rem = bill({
      id: 'b-rem', amount: 6900, status: 'pending',
      dueDate: '2026-11-01', periodStart: '2026-11-01', periodEnd: '2026-11-30',
      description: fullDesc,
    } as any)
    seedStore({ bills: [paid, rem] })

    useStore.getState().updateBill('b-paid', { status: 'pending', paidDate: undefined })
    const bills = useStore.getState().bills
    expect(bills).toHaveLength(1)
    expect(bills[0].amount).toBe(20700)
    expect(bills[0].description).toBe(fullDesc)
  })

  it('孤立账单撤回收款保持原金额，不产生回收站条目', () => {
    seedStore({ bills: [bill({ id: 'b-paid', status: 'paid', paidDate: '2026-10-24' })] })
    useStore.getState().updateBill('b-paid', { status: 'pending', paidDate: undefined })
    const bills = useStore.getState().bills
    expect(bills).toHaveLength(1)
    expect(bills[0].amount).toBe(1000)
    expect(useStore.getState().trash).toHaveLength(0)
  })

  it('合并后的推送不被闸门误拦（撤回回执 + 回收站解释缩水）', () => {
    seedStore({ bills: splitPair() })
    setCloudSummary(snap7())

    useStore.getState().updateBill('b-paid', { status: 'pending', paidDate: undefined })
    expect(checkPushGate(snap7()).blocked).toBe(false)
  })

  it('合并后从回收站恢复已收账单会被期间重叠拦截，不产生重复计费', () => {
    const room = { id: 'room-1', propertyId: 'p-1', label: 'A', roomType: '', status: 'occupied', createdAt: '2026-01-01T00:00:00.000Z' }
    const tenant = {
      id: 't-1', displayId: 'ZL-0001', name: '张三', roomId: 'room-1',
      contractStart: '2026-01-01', contractEnd: '2026-12-31', monthlyRent: 1000,
      paymentMethod: 'monthly', advanceDays: 0, status: 'active', createdAt: '2026-01-01T00:00:00.000Z',
    }
    seedStore({ rooms: [room], tenants: [tenant], bills: splitPair() })

    useStore.getState().updateBill('b-paid', { status: 'pending', paidDate: undefined })
    const trashItem = useStore.getState().trash[0]
    useStore.getState().restoreFromTrash(trashItem.id)

    const s = useStore.getState()
    expect(s.bills).toHaveLength(1)
    expect(s.bills[0].id).toBe('b-rem')
    expect(s.trash).toHaveLength(1)
  })

  it('旧版合并遗留在回收站的剩余账单，恢复时同样因期间重叠被拦', () => {
    const room = { id: 'room-1', propertyId: 'p-1', label: 'A', roomType: '', status: 'occupied', createdAt: '2026-01-01T00:00:00.000Z' }
    const tenant = {
      id: 't-1', displayId: 'ZL-0001', name: '张三', roomId: 'room-1',
      contractStart: '2026-01-01', contractEnd: '2026-12-31', monthlyRent: 1000,
      paymentMethod: 'monthly', advanceDays: 0, status: 'active', createdAt: '2026-01-01T00:00:00.000Z',
    }
    const merged = bill({
      id: 'b-paid', amount: 1000, status: 'pending',
      dueDate: '2026-11-01', periodStart: '2026-11-01', periodEnd: '2026-11-30',
      description: '第1期 月租 2026-11-01 ~ 2026-11-30',
    })
    const oldRemainder = bill({
      id: 'b-rem', amount: 600, status: 'pending',
      dueDate: '2026-12-15', periodStart: '2026-11-13', periodEnd: '2026-11-30',
      description: '第1期 月租 2026-11-13 ~ 2026-11-30',
    })
    seedStore({
      rooms: [room], tenants: [tenant], bills: [merged],
      trash: [{ id: 'trash-rem', type: 'bill', originalId: 'b-rem', data: oldRemainder, label: '¥600 rent', deletedAt: '2026-12-15' }],
    })

    useStore.getState().restoreFromTrash('trash-rem')
    expect(useStore.getState().bills).toHaveLength(1)
    expect(useStore.getState().trash).toHaveLength(1)
  })
})
