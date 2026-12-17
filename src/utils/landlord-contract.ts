import type { Bill, LandlordContract } from '../types'

export const LANDLORD_PENALTY_DESC = '业主违约金'

type PenaltyBillLike = Pick<Bill, 'description' | 'direction' | 'landlordContractId'>
  & Partial<Pick<Bill, 'propertyId' | 'dueDate' | 'createdAt'>>

type ContractLike = Pick<LandlordContract, 'id' | 'propertyId'>
  & Partial<Pick<LandlordContract, 'contractStart' | 'contractEnd' | 'createdAt' | 'status' | 'endReason'>>

/** 旧数据里退租结算生成的应收「业主违约金」可能没有 landlordContractId */
export function isLegacyLandlordPenaltyBill(bill: PenaltyBillLike): boolean {
  return (
    !bill.landlordContractId &&
    bill.direction === 'receivable' &&
    String(bill.description || '') === LANDLORD_PENALTY_DESC
  )
}

export type TenantContractRangeSnapshot = {
  roomId?: string
  contractStart?: string
  contractEnd?: string
}

export type TenantContractRangeCheckResult =
  | { status: 'ok' }
  | { status: 'blocked'; message: string }
  | { status: 'confirm'; message: string }

/**
 * 编辑同房间且未改合同日期的老数据时不校验业主合同期，避免业主合同续签/历史无合同时误拦改姓名电话。
 * 新建、换房、修改合同起止日期或续约（force）时才需要校验。
 */
export function shouldValidateTenantContractRange(
  editingTenant: TenantContractRangeSnapshot | null | undefined,
  draft: { roomId: string; contractStart: string; contractEnd: string },
  options: { force?: boolean } = {},
): boolean {
  if (options.force) return true
  if (!editingTenant) return true
  return (
    draft.roomId !== editingTenant.roomId ||
    draft.contractStart !== editingTenant.contractStart ||
    draft.contractEnd !== editingTenant.contractEnd
  )
}

export function checkTenantContractRange(
  propertyId: string,
  contractStart: string,
  contractEnd: string,
  contracts: ContractLike[],
): TenantContractRangeCheckResult {
  const propertyContracts = contracts.filter(c => String(c.propertyId) === propertyId)
  const latestFirst = propertyContracts
    .slice()
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
  // 优先当前生效的业主合同；没有生效合同时回退到最新一份（兼容历史数据）
  const active = latestFirst.find(c => c.status === 'active')
  const lc = active || latestFirst[0]
  if (!lc) return { status: 'blocked', message: '请先签订该房源的业主合同' }
  const landlordStart = String(lc.contractStart || '')
  const landlordEnd = String(lc.contractEnd || '')
  const reasons: string[] = []
  if (contractStart < landlordStart) reasons.push(`开始日 ${contractStart} 早于业主合同开始日 ${landlordStart}`)
  if (contractEnd > landlordEnd) reasons.push(`结束日 ${contractEnd} 晚于业主合同结束日 ${landlordEnd}`)
  if (reasons.length > 0) {
    return {
      status: 'confirm',
      message: `租客合同日期超出业主合同期（${landlordStart} ~ ${landlordEnd}）：${reasons.join('；')}。确认后仍可继续。`,
    }
  }
  return { status: 'ok' }
}

function timeOf(value: unknown): number | null {
  if (!value) return null
  const t = Date.parse(String(value))
  return Number.isFinite(t) ? t : null
}

/**
 * 识别旧应收「业主违约金」属于哪份业主合同。
 * 退租日期允许在合同期外（过期后退租 / 提前退租），因此不能只看 dueDate 是否落在合同起止内：
 * 先按同一房源筛选；多份合同时优先已退租(checkout)合同，再按合同期匹配，最后按账单创建时刻归属。
 */
export function resolveLegacyPenaltyContractId(bill: PenaltyBillLike, contracts: ContractLike[]): string | undefined {
  if (!isLegacyLandlordPenaltyBill(bill)) return undefined
  const propertyId = bill.propertyId == null ? '' : String(bill.propertyId)
  if (!propertyId) return undefined
  const billTime = timeOf(bill.createdAt)
  const candidates = contracts.filter(c => {
    if (String(c.propertyId) !== propertyId) return false
    if (billTime == null) return true
    const contractTime = timeOf(c.createdAt)
    return contractTime == null || contractTime <= billTime
  })
  if (candidates.length === 0) return undefined
  if (candidates.length === 1) return candidates[0].id

  const checkoutCandidates = candidates.filter(c => c.endReason === 'checkout')
  const pool = checkoutCandidates.length > 0 ? checkoutCandidates : candidates
  if (pool.length === 1) return pool[0].id

  const due = String(bill.dueDate || '')
  if (due) {
    const inPeriod = pool.filter(c =>
      !!c.contractStart && !!c.contractEnd &&
      due >= String(c.contractStart) && due <= String(c.contractEnd)
    )
    if (inPeriod.length === 1) return inPeriod[0].id
  }
  if (billTime != null) {
    const started = pool
      .map(c => ({ c, t: timeOf(c.createdAt) }))
      .filter((x): x is { c: ContractLike; t: number } => x.t != null && x.t <= billTime)
      .sort((a, b) => b.t - a.t)
    if (started.length > 0 && (started.length === 1 || started[0].t !== started[1].t)) {
      return started[0].c.id
    }
  }
  return undefined
}
