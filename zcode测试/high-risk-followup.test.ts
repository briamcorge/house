import { describe, it, expect, beforeEach, vi } from 'vitest'

// ⚠️ 必须在 store / persist / 删除回执模块加载前装好 localStorage 内存桩（同 push-gate-deletions.test.ts）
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
  // zustand persist 默认 storage 取 window.localStorage；没有 window 时会退回不可用分支（拿不到 persist API）
  if (typeof (globalThis as any).window === 'undefined') {
    ;(globalThis as any).window = { localStorage: stub }
  }
})

import { useStore } from '../src/store/useStore'
import { normalizeCloudData } from '../src/lib/supabase'
import { checkTenantContractRange, resolveLegacyPenaltyContractId, shouldValidateTenantContractRange } from '../src/utils/landlord-contract'
import { buildBillBaseData, canOmitRoomAndTenantForPenaltyEdit } from '../src/utils/bill-form'
import { clearAllLocalReceipts, getLocalDeletionReceipt } from '../src/lib/deletion-receipt'

const room = (id: string, status: 'vacant' | 'occupied' = 'vacant', propertyId = 'p1') => ({
  id, propertyId, label: 'A', roomType: '单间', status, createdAt: '2026-01-01T00:00:00.000Z',
})

const tenant = (id: string, roomId: string, status: 'active' | 'ended' = 'active', extra: any = {}) => ({
  id, displayId: `ZL-${id}`, name: `租客${id}`, roomId,
  contractStart: '2026-01-01', contractEnd: '2026-12-31',
  monthlyRent: 1000, paymentMethod: 'monthly', advanceDays: 0, billSplit: 'front',
  status, createdAt: '2026-01-01T00:00:00.000Z', ...extra,
})

const draftBill = (extra: any = {}) => ({
  type: 'rent', amount: 1000, dueDate: '2026-02-01',
  periodStart: '2026-01-01', periodEnd: '2026-01-30', description: '第1期 月租', ...extra,
})

const contract = (id: string, extra: any = {}) => ({
  id, displayId: `DL-${id}`, propertyId: 'p1',
  monthlyRent: 2000, paymentMethod: 'quarterly',
  contractStart: '2026-01-01', contractEnd: '2026-12-31',
  status: 'active', createdAt: '2026-01-01T00:00:00.000Z', ...extra,
})

const penalty = (id: string, extra: any = {}) => ({
  id, propertyId: 'p1', amount: 500, type: 'other', direction: 'receivable', status: 'paid',
  dueDate: '2027-01-15', paidDate: '2027-01-15', description: '业主违约金',
  createdAt: '2027-01-15T08:00:00.000Z', ...extra,
})

const recBill = (id: string, extra: any = {}) => ({
  id, roomId: 'r-old', tenantId: 't1', amount: 1000, type: 'rent', status: 'pending',
  direction: 'receivable', dueDate: '2026-02-01', description: '第1期 月租',
  createdAt: '2026-01-01T00:00:00.000Z', ...extra,
})

function seedStore(partial: any = {}) {
  useStore.setState({
    properties: [], rooms: [], tenants: [], bills: [], landlordContracts: [], profitRecords: [], trash: [],
    ...partial,
  } as any)
}

beforeEach(() => {
  clearAllLocalReceipts()
  seedStore()
})

// ============================================================================
// H2：换房 / 占用校验（store 层防线）
// ============================================================================
describe('H2 换房与占用防线', () => {
  it('已退租旧租客换到空房：不占用新房间，旧房间无在租租客时置空', () => {
    seedStore({
      rooms: [room('r-old', 'occupied'), room('r-new', 'vacant')],
      tenants: [tenant('t1', 'r-old', 'ended', { endReason: 'checkout' })],
      bills: [recBill('b1')],
    })
    useStore.getState().changeTenantRoom('t1', 'r-new')
    const s = useStore.getState()
    expect(s.tenants.find(t => t.id === 't1')!.roomId).toBe('r-new')
    expect(s.rooms.find(r => r.id === 'r-new')!.status).toBe('vacant')
    expect(s.rooms.find(r => r.id === 'r-old')!.status).toBe('vacant')
    expect(s.bills.find(b => b.id === 'b1')!.roomId).toBe('r-new')
  })

  it('已续约旧租客换房：不占用新房间；旧房间有其他在租租客时保持已租', () => {
    seedStore({
      rooms: [room('r-old', 'occupied'), room('r-new', 'vacant')],
      tenants: [
        tenant('t-old', 'r-old', 'ended', { endReason: 'renew' }),
        tenant('t-active', 'r-old', 'active'),
      ],
    })
    useStore.getState().changeTenantRoom('t-old', 'r-new')
    const s = useStore.getState()
    expect(s.tenants.find(t => t.id === 't-old')!.roomId).toBe('r-new')
    expect(s.rooms.find(r => r.id === 'r-new')!.status).toBe('vacant')
    expect(s.rooms.find(r => r.id === 'r-old')!.status).toBe('occupied')
  })

  it('在租租客换房：占用新房间，旧房间按其他在租租客情况置空', () => {
    seedStore({
      rooms: [room('r-old', 'occupied'), room('r-new', 'vacant')],
      tenants: [tenant('t1', 'r-old', 'active')],
    })
    useStore.getState().changeTenantRoom('t1', 'r-new')
    const s = useStore.getState()
    expect(s.rooms.find(r => r.id === 'r-new')!.status).toBe('occupied')
    expect(s.rooms.find(r => r.id === 'r-old')!.status).toBe('vacant')
  })

  it('目标房间已有在租租客：changeTenantRoom 拒绝且不改任何数据', () => {
    seedStore({
      rooms: [room('r-old', 'occupied'), room('r-new', 'occupied')],
      tenants: [tenant('t1', 'r-old', 'active'), tenant('t2', 'r-new', 'active')],
      bills: [recBill('b1')],
    })
    useStore.getState().changeTenantRoom('t1', 'r-new')
    const s = useStore.getState()
    expect(s.tenants.find(t => t.id === 't1')!.roomId).toBe('r-old')
    expect(s.bills.find(b => b.id === 'b1')!.roomId).toBe('r-old')
  })

  it('createTenantContract 目标房间被在租租客占用时拒绝，不新增租客/账单', () => {
    seedStore({
      rooms: [room('r1', 'occupied')],
      tenants: [tenant('t1', 'r1', 'active')],
    })
    const before = useStore.getState()
    useStore.getState().createTenantContract(
      tenant('new', 'r1', 'active') as any,
      [draftBill()] as any,
      'r1',
    )
    const s = useStore.getState()
    expect(s.tenants.map(t => t.id)).toEqual(['t1'])
    expect(s.bills).toEqual([])
    expect(s.rooms).toEqual(before.rooms)
  })

  it('editTenantContract 换房目标被占用时拒绝：不删旧账单、不登记删除回执', () => {
    seedStore({
      rooms: [room('r1', 'occupied'), room('r2', 'occupied')],
      tenants: [tenant('t1', 'r1', 'active'), tenant('t2', 'r2', 'active')],
      bills: [recBill('old-bill', { roomId: 'r1' })],
    })
    useStore.getState().editTenantContract(
      't1',
      tenant('t1', 'r2', 'active') as any,
      [draftBill()] as any,
      'r2',
    )
    const s = useStore.getState()
    expect(s.tenants.find(t => t.id === 't1')!.roomId).toBe('r1')
    expect(s.bills.map(b => b.id)).toEqual(['old-bill'])
    expect(getLocalDeletionReceipt().has('old-bill')).toBe(false)
  })

  it('editTenantContract 保留原状态（已退租不被复活），且旧租客换房不占用新房间', () => {
    seedStore({
      rooms: [room('r-old', 'occupied'), room('r-new', 'vacant')],
      tenants: [tenant('t1', 'r-old', 'ended', { endReason: 'checkout' })],
      bills: [recBill('old-bill', { roomId: 'r-old' })],
    })
    useStore.getState().editTenantContract(
      't1',
      tenant('t1', 'r-new', 'active') as any,
      [draftBill()] as any,
      'r-new',
    )
    const s = useStore.getState()
    expect(s.tenants.find(t => t.id === 't1')!.status).toBe('ended')
    expect(s.rooms.find(r => r.id === 'r-new')!.status).toBe('vacant')
    expect(s.rooms.find(r => r.id === 'r-old')!.status).toBe('vacant')
  })

  it('renewTenantContract 换到被占用房间拒绝；原地续约允许', () => {
    seedStore({
      rooms: [room('r1', 'occupied'), room('r2', 'occupied')],
      tenants: [tenant('t1', 'r1', 'active'), tenant('t2', 'r2', 'active')],
    })
    useStore.getState().renewTenantContract('t1', tenant('t1-new', 'r2', 'active') as any, [draftBill()] as any, 'r2')
    expect(useStore.getState().tenants.map(t => t.id).sort()).toEqual(['t1', 't2'])
    expect(useStore.getState().bills).toEqual([])

    useStore.getState().renewTenantContract('t1', tenant('t1-new', 'r1', 'active') as any, [draftBill()] as any, 'r1')
    const s = useStore.getState()
    expect(s.tenants.find(t => t.id === 't1')!.status).toBe('ended')
    expect(s.tenants.find(t => t.id === 't1')!.endReason).toBe('renew')
    const renewed = s.tenants.find(t => t.previousTenantId === 't1')
    expect(renewed).toBeTruthy()
    expect(renewed!.status).toBe('active')
    expect(renewed!.roomId).toBe('r1')
    expect(s.rooms.find(r => r.id === 'r1')!.status).toBe('occupied')
  })

  it('updateTenant 直接改房时也拦截被占用的目标房间', () => {
    seedStore({
      rooms: [room('r1', 'occupied'), room('r2', 'occupied')],
      tenants: [tenant('t1', 'r1', 'active'), tenant('t2', 'r2', 'active')],
    })
    useStore.getState().updateTenant('t1', { roomId: 'r2' })
    expect(useStore.getState().tenants.find(t => t.id === 't1')!.roomId).toBe('r1')
  })
})

// ============================================================================
// H2：业主合同日期校验条件（新建/换房/改合同日期才校验）
// ============================================================================
describe('H2 业主合同日期校验条件', () => {
  it('编辑同房间且合同日期未变时不校验；新建/换房/改日期时校验', () => {
    const editing = tenant('t1', 'r1', 'active')
    expect(shouldValidateTenantContractRange(undefined, {
      roomId: 'r1', contractStart: '2026-01-01', contractEnd: '2026-12-31',
    })).toBe(true)
    expect(shouldValidateTenantContractRange(editing, {
      roomId: 'r1', contractStart: '2026-01-01', contractEnd: '2026-12-31',
    })).toBe(false)
    expect(shouldValidateTenantContractRange(editing, {
      roomId: 'r2', contractStart: '2026-01-01', contractEnd: '2026-12-31',
    })).toBe(true)
    expect(shouldValidateTenantContractRange(editing, {
      roomId: 'r1', contractStart: '2026-01-02', contractEnd: '2026-12-31',
    })).toBe(true)
    expect(shouldValidateTenantContractRange(editing, {
      roomId: 'r1', contractStart: '2026-01-01', contractEnd: '2026-12-30',
    })).toBe(true)
  })

  it('续约强制校验（force）：即使预填日期与传入的 editingTenant 相同也要校验', () => {
    const renewalEditing = tenant('t1', 'r1', 'active', {
      contractStart: '2027-01-01', contractEnd: '2027-12-27',
    })
    const draft = { roomId: 'r1', contractStart: '2027-01-01', contractEnd: '2027-12-27' }
    expect(shouldValidateTenantContractRange(renewalEditing, draft)).toBe(false)
    expect(shouldValidateTenantContractRange(renewalEditing, draft, { force: true })).toBe(true)
  })

  it('校验取生效业主合同：在期内 ok；超出返回可确认 confirm；无合同返回 blocked', () => {
    const endedNewer = contract('old', { status: 'ended', createdAt: '2025-01-01T00:00:00.000Z' })
    const activeOlder = contract('active', {
      status: 'active', contractStart: '2026-01-01', contractEnd: '2026-12-31',
      createdAt: '2024-01-01T00:00:00.000Z',
    })
    expect(checkTenantContractRange('p1', '2026-02-01', '2026-12-31', [endedNewer, activeOlder]))
      .toEqual({ status: 'ok' })

    const startEarly = checkTenantContractRange('p1', '2025-12-31', '2026-12-31', [activeOlder])
    expect(startEarly.status).toBe('confirm')
    if (startEarly.status === 'confirm') {
      expect(startEarly.message).toContain('早于')
      expect(startEarly.message).toContain('2026-01-01')
    }

    const endLate = checkTenantContractRange('p1', '2026-01-01', '2027-01-01', [activeOlder])
    expect(endLate.status).toBe('confirm')
    if (endLate.status === 'confirm') expect(endLate.message).toContain('晚于')

    const both = checkTenantContractRange('p1', '2025-12-31', '2027-01-01', [activeOlder])
    expect(both.status).toBe('confirm')
    if (both.status === 'confirm') {
      expect(both.message).toContain('早于')
      expect(both.message).toContain('晚于')
    }

    expect(checkTenantContractRange('p1', '2026-01-01', '2026-12-31', []))
      .toEqual({ status: 'blocked', message: '请先签订该房源的业主合同' })
  })

  it('续约场景回归：预填新日期超出业主合同期时应进入 confirm 而不是跳过或硬拦', () => {
    const lc = contract('active', {
      status: 'active', contractStart: '2026-01-01', contractEnd: '2026-12-31',
    })
    const renewalEditing = tenant('t1', 'r1', 'active', {
      contractStart: '2027-01-01', contractEnd: '2027-12-27',
    })
    const draft = { roomId: 'r1', contractStart: '2027-01-01', contractEnd: '2027-12-27' }
    expect(shouldValidateTenantContractRange(renewalEditing, draft, { force: true })).toBe(true)
    const check = checkTenantContractRange('p1', draft.contractStart, draft.contractEnd, [lc])
    expect(check.status).toBe('confirm')
    if (check.status === 'confirm') expect(check.message).toContain('晚于')
  })
})

// ============================================================================
// H4：业主违约金（旧数据兜底 / 删除清理 / 回填 / BillModal 保存数据）
// ============================================================================
describe('H4 业主违约金全路径', () => {
  it('恢复业主合同：旧应收违约金无 cid 且退租日在合同期之后，也能被识别并撤销', () => {
    const c = contract('c1', { status: 'ended', endReason: 'checkout' })
    const p = penalty('p1', { dueDate: '2027-01-15', paidDate: '2027-01-15' })
    seedStore({ landlordContracts: [c], bills: [p] })
    useStore.getState().restoreLandlordContract('c1')
    const s = useStore.getState()
    expect(s.bills.find(b => b.id === 'p1')).toBeUndefined()
    expect(s.landlordContracts.find(x => x.id === 'c1')!.status).toBe('active')
    expect(getLocalDeletionReceipt().has('p1')).toBe(true)
  })

  it('恢复业主合同：旧应收违约金无 cid 且退租日在合同期之前（提前退租），也能被识别并撤销', () => {
    const c = contract('c1', {
      status: 'ended', endReason: 'checkout', createdAt: '2025-01-01T00:00:00.000Z',
    })
    const p = penalty('p1', { dueDate: '2025-12-15', paidDate: '2025-12-15', createdAt: '2025-12-15T08:00:00.000Z' })
    seedStore({ landlordContracts: [c], bills: [p] })
    useStore.getState().restoreLandlordContract('c1')
    expect(useStore.getState().bills.find(b => b.id === 'p1')).toBeUndefined()
  })

  it('恢复业主合同：同房源多份合同只撤销当前合同的旧违约金，不误删另一合同的违约金', () => {
    const c1 = contract('c1', {
      contractStart: '2024-01-01', contractEnd: '2024-12-31',
      status: 'ended', endReason: 'checkout', createdAt: '2023-12-01T00:00:00.000Z',
    })
    const c2 = contract('c2', {
      contractStart: '2025-02-01', contractEnd: '2026-01-31',
      status: 'ended', endReason: 'checkout', createdAt: '2025-01-20T00:00:00.000Z',
    })
    const p1 = penalty('p1', { dueDate: '2025-01-05', paidDate: '2025-01-05', createdAt: '2025-01-05T08:00:00.000Z' })
    const p2 = penalty('p2', { dueDate: '2026-02-05', paidDate: '2026-02-05', createdAt: '2026-02-05T08:00:00.000Z' })
    seedStore({ landlordContracts: [c1, c2], bills: [p1, p2] })
    useStore.getState().restoreLandlordContract('c1')
    let s = useStore.getState()
    expect(s.bills.map(b => b.id)).toEqual(['p2'])
    useStore.getState().restoreLandlordContract('c2')
    s = useStore.getState()
    expect(s.bills.find(b => b.id === 'p2')).toBeUndefined()
  })

  it('恢复业主合同：带其他合同 cid 的违约金不会被误删', () => {
    const c1 = contract('c1', { status: 'ended', endReason: 'checkout' })
    const c2 = contract('c2', { status: 'ended', endReason: 'checkout' })
    const p2 = penalty('p2', { landlordContractId: 'c2', dueDate: '2026-06-01', paidDate: '2026-06-01' })
    seedStore({ landlordContracts: [c1, c2], bills: [p2] })
    useStore.getState().restoreLandlordContract('c1')
    expect(useStore.getState().bills.map(b => b.id)).toEqual(['p2'])
  })

  it('deleteLandlordContract 清理关联的应收业主违约金（含旧数据无 cid），并放入回收站', () => {
    const c = contract('c1', { status: 'ended', endReason: 'checkout' })
    const linked = penalty('p-linked', { landlordContractId: 'c1', dueDate: '2026-06-01', paidDate: '2026-06-01' })
    const legacy = penalty('p-legacy', { dueDate: '2027-02-01', paidDate: '2027-02-01', createdAt: '2027-02-01T08:00:00.000Z' })
    const otherContract = contract('c2', { propertyId: 'p2', status: 'ended', endReason: 'checkout' })
    const otherPenalty = penalty('p-other', { propertyId: 'p2', dueDate: '2027-02-01', paidDate: '2027-02-01' })
    seedStore({ landlordContracts: [c, otherContract], bills: [linked, legacy, otherPenalty] })
    useStore.getState().deleteLandlordContract('c1', 'p1')
    const s = useStore.getState()
    expect(s.bills.map(b => b.id)).toEqual(['p-other'])
    const trashBillIds = s.trash.filter(t => t.type === 'bill').map(t => t.originalId).sort()
    expect(trashBillIds).toEqual(['p-legacy', 'p-linked'])
  })

  it('resolveLegacyPenaltyContractId：单合同可直接归属（退租日在期外）；多合同按创建时刻归属', () => {
    const c1 = contract('c1', { status: 'ended', endReason: 'checkout', createdAt: '2023-12-01T00:00:00.000Z' })
    const multiC1 = contract('mc1', {
      contractStart: '2024-01-01', contractEnd: '2024-12-31',
      status: 'ended', endReason: 'checkout', createdAt: '2023-12-01T00:00:00.000Z',
    })
    const mc2 = contract('mc2', {
      contractStart: '2025-02-01', contractEnd: '2026-01-31',
      status: 'ended', endReason: 'checkout', createdAt: '2025-01-20T00:00:00.000Z',
    })
    expect(resolveLegacyPenaltyContractId(penalty('p1'), [c1])).toBe('c1')
    // 已有 cid 的账单不参与旧数据识别
    expect(resolveLegacyPenaltyContractId(penalty('p1', { landlordContractId: 'other' }), [c1])).toBeUndefined()
    const p1 = penalty('p1', { dueDate: '2025-01-05', paidDate: '2025-01-05', createdAt: '2025-01-05T08:00:00.000Z' })
    const p2 = penalty('p2', { dueDate: '2026-02-05', paidDate: '2026-02-05', createdAt: '2026-02-05T08:00:00.000Z' })
    expect(resolveLegacyPenaltyContractId(p1, [multiC1, mc2])).toBe('mc1')
    expect(resolveLegacyPenaltyContractId(p2, [multiC1, mc2])).toBe('mc2')
  })

  it('normalizeCloudData 给旧应收业主违约金回填 landlordContractId（退租日在合同期外）', () => {
    const c = contract('c1', { status: 'ended', endReason: 'checkout' })
    const p = penalty('p1', { dueDate: '2027-01-15', createdAt: '2027-01-15T08:00:00.000Z' })
    const out = normalizeCloudData({
      properties: [], rooms: [], tenants: [],
      bills: [p],
      landlordContracts: [c],
      profitRecords: [], trash: [],
    } as any)
    expect(out.bills.find((b: any) => b.id === 'p1').landlordContractId).toBe('c1')
  })

  it('normalizeCloudData 不覆盖已有的 landlordContractId', () => {
    const c = contract('c1', { status: 'ended', endReason: 'checkout' })
    const p = penalty('p1', { landlordContractId: 'manual-contract' })
    const out = normalizeCloudData({
      properties: [], rooms: [], tenants: [],
      bills: [p],
      landlordContracts: [c],
      profitRecords: [], trash: [],
    } as any)
    expect(out.bills.find((b: any) => b.id === 'p1').landlordContractId).toBe('manual-contract')
  })

  it('resolveLegacyPenaltyContractId：账单创建早于唯一合同创建时不归属（旧合同已删后新建合同场景）', () => {
    const c = contract('c1', { status: 'ended', endReason: 'checkout', createdAt: '2027-01-20T00:00:00.000Z' })
    const p = penalty('p1', { createdAt: '2027-01-15T08:00:00.000Z' })
    expect(resolveLegacyPenaltyContractId(p, [c])).toBeUndefined()
    expect(resolveLegacyPenaltyContractId(p, [c, contract('p2-contract', { propertyId: 'p2' })])).toBeUndefined()
    // 缺少 createdAt 的旧数据保持兼容
    expect(resolveLegacyPenaltyContractId(penalty('p1'), [{ ...c, createdAt: undefined }])).toBe('c1')
  })

  it('normalizeCloudData 不把旧违约金回填到创建更晚的新合同', () => {
    const c = contract('c1', { status: 'ended', endReason: 'checkout', createdAt: '2027-01-20T00:00:00.000Z' })
    const p = penalty('p1', { createdAt: '2027-01-15T08:00:00.000Z' })
    const out = normalizeCloudData({
      properties: [], rooms: [], tenants: [],
      bills: [p],
      landlordContracts: [c],
      profitRecords: [], trash: [],
    } as any)
    expect(out.bills.find((b: any) => b.id === 'p1').landlordContractId).toBeUndefined()
  })

  it('BillModal 编辑已有且无房间/租客的应收业主违约金时允许保持为空', () => {
    const bill = penalty('p-penalty', {
      landlordContractId: 'c1', roomId: undefined, tenantId: undefined,
    }) as any
    expect(canOmitRoomAndTenantForPenaltyEdit(bill, 'receivable', '', '')).toBe(true)
    expect(canOmitRoomAndTenantForPenaltyEdit(undefined, 'receivable', '', '')).toBe(false)
    expect(canOmitRoomAndTenantForPenaltyEdit({ ...bill, description: '维修费' }, 'receivable', '', '')).toBe(false)
    expect(canOmitRoomAndTenantForPenaltyEdit({ ...bill, roomId: 'r1' }, 'receivable', '', '')).toBe(false)
    expect(canOmitRoomAndTenantForPenaltyEdit({ ...bill, tenantId: 't1' }, 'receivable', '', '')).toBe(false)
    expect(canOmitRoomAndTenantForPenaltyEdit(bill, 'payable', '', '')).toBe(false)
    expect(canOmitRoomAndTenantForPenaltyEdit(bill, 'receivable', 'r1', '')).toBe(false)
    expect(canOmitRoomAndTenantForPenaltyEdit(bill, 'receivable', '', 't1')).toBe(false)
  })

  it('BillModal 应收保存保留原 propertyId 与 landlordContractId；新建应收不写 propertyId', () => {
    const editingPenalty = penalty('p-penalty', {
      landlordContractId: 'c1', roomId: undefined, tenantId: undefined,
    }) as any
    const input: any = {
      direction: 'receivable',
      editingBill: editingPenalty,
      propertyId: 'p1',
      roomId: '',
      tenantId: '',
      landlordContractId: '',
      amount: 500,
      type: 'other',
      status: 'paid',
      dueDate: '2027-01-15',
      paidDate: '2027-01-15',
      description: '业主违约金',
    }
    const edited = buildBillBaseData(input)
    expect(edited.propertyId).toBe('p1')
    expect(edited.landlordContractId).toBe('c1')
    expect(edited.roomId).toBeUndefined()
    expect(edited.tenantId).toBeUndefined()

    const newReceivable = buildBillBaseData({
      ...input, editingBill: undefined, propertyId: '', roomId: 'r1', tenantId: 't1',
    })
    expect(newReceivable.propertyId).toBeUndefined()
    expect(newReceivable.roomId).toBe('r1')
    expect(newReceivable.tenantId).toBe('t1')

    const payable = buildBillBaseData({
      ...input, editingBill: undefined, direction: 'payable', propertyId: 'p2',
      roomId: '', tenantId: '', landlordContractId: 'c2', status: 'pending', paidDate: undefined,
    })
    expect(payable.propertyId).toBe('p2')
    expect(payable.landlordContractId).toBe('c2')
    expect(payable.roomId).toBeUndefined()
  })

  it('本地持久化迁移 v8→v9 给旧应收业主违约金回填 landlordContractId', () => {
    const c = contract('c1', { status: 'ended', endReason: 'checkout' })
    const p = penalty('p1', { dueDate: '2027-01-15' })
    const migrate = (useStore.persist.getOptions() as any).migrate as (s: unknown, v: number) => any
    const migrated = migrate({
      properties: [], rooms: [], tenants: [], bills: [p], landlordContracts: [c],
      profitRecords: [], trash: [], auditLogs: [], settings: { showPropertyBills: true },
    }, 8)
    expect(migrated.bills.find((b: any) => b.id === 'p1').landlordContractId).toBe('c1')
  })
})
