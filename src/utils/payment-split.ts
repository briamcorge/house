import { Bill } from '../types'
import { addDays360Str } from './calculator'

const PERIOD_RE = /(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/

export interface PartialPaymentPlanInput {
  bill: Bill
  paidAmount: number
  paidDate: string
  /** 本地今天（YYYY-MM-DD），用于派生剩余账单是 pending 还是 overdue */
  today: string
  payPeriodStart?: string
  payPeriodEnd?: string
  /** 仅房租传入（应收租客 / 应付业主都支持）；其他账单留空，保持原有 dueDate/status 不变 */
  remainingDueDate?: string
}

export interface PartialPaymentPlan {
  remainingAmount: number
  remainingPatch: Partial<Bill>
  paidBill: Omit<Bill, 'id' | 'createdAt'>
  remainingRange?: { start: string; end: string }
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 部分收款/付款的纯计算：原账单保留剩余金额，另外生成一笔已收/已付账单。
 * 不写 paidAmount（拆单口径见 AGENTS.md），不改变已收新账单的 dueDate。
 */
export function planPartialPayment(input: PartialPaymentPlanInput): PartialPaymentPlan {
  const { bill, paidAmount, paidDate, today, payPeriodStart, payPeriodEnd } = input

  if (bill.status === 'paid' || bill.status === 'refunded') {
    throw new Error('已收/已退款账单不能再拆分')
  }
  if (!Number.isFinite(paidAmount) || paidAmount <= 0 || paidAmount >= bill.amount) {
    throw new Error('部分收款金额必须大于 0 且小于账单金额')
  }

  const remainingAmount = roundMoney(bill.amount - paidAmount)
  if (remainingAmount <= 0) {
    throw new Error('剩余金额必须大于 0')
  }

  let remainingRange: { start: string; end: string } | undefined
  if (payPeriodStart && payPeriodEnd) {
    const origEnd = bill.periodEnd || bill.description?.match(PERIOD_RE)?.[2]
    if (origEnd) {
      // 次日必须按 360 日历算：periodEnd 可能是虚拟 2/29、2/30，
      // new Date('2026-02-30') 会被 JS 进位到 3 月 2 日 → 剩余期会跳过 03-01、03-02。
      const start = addDays360Str(payPeriodEnd, 1)
      // 剩余期间反置时（本次收款已覆盖整期）保留原元数据，避免该期房租在利润里凭空消失。
      if (start <= origEnd) {
        remainingRange = { start, end: origEnd }
      }
    }
  }

  const baseDesc = bill.description || ''
  const remainingPatch: Partial<Bill> = {
    amount: remainingAmount,
    paidDate: undefined,
  }

  if (remainingRange) {
    remainingPatch.periodStart = remainingRange.start
    remainingPatch.periodEnd = remainingRange.end
    remainingPatch.description = baseDesc.replace(
      PERIOD_RE,
      `${remainingRange.start} ~ ${remainingRange.end}`,
    )
  }

  const remainingDueDate = input.remainingDueDate?.trim() || undefined
  if (remainingDueDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(remainingDueDate)) {
      throw new Error('剩余应缴日期格式必须是 YYYY-MM-DD')
    }
    remainingPatch.dueDate = remainingDueDate
    remainingPatch.status = bill.status === 'cancelled'
      ? 'cancelled'
      : (remainingDueDate < today ? 'overdue' : 'pending')
  }

  const periodDesc = payPeriodStart && payPeriodEnd
    ? `${payPeriodStart} ~ ${payPeriodEnd}`
    : undefined

  const paidBill: Omit<Bill, 'id' | 'createdAt'> = {
    propertyId: bill.propertyId,
    roomId: bill.roomId,
    tenantId: bill.tenantId,
    amount: paidAmount,
    type: bill.type,
    status: 'paid',
    direction: bill.direction,
    dueDate: bill.dueDate,
    paidDate,
    description: periodDesc ? baseDesc.replace(PERIOD_RE, periodDesc) : baseDesc,
    periodStart: payPeriodStart || bill.periodStart,
    periodEnd: payPeriodEnd || bill.periodEnd,
    landlordContractId: bill.landlordContractId,
  }

  return { remainingAmount, remainingPatch, paidBill, remainingRange }
}

// ============================================================================
// 撤回收款：把拆出去的已收部分并回剩余账单（2026-12-15）
// 用户场景：20700 未付 → 先付 13800 拆成「6900 未付 + 13800 已收」→ 把 13800 改回未付，
// 应恢复成一张 20700 未付，而不是留下 6900 + 13800 两张未付。
// ============================================================================

const UNPAID_STATUS = new Set<Bill['status']>(['pending', 'overdue'])

/** 描述里日期段之前的文字（如「第1期 月租」）。旧数据靠它区分不同期数，避免误合并 */
function periodPrefix(description?: string): string | undefined {
  if (!description) return undefined
  const m = PERIOD_RE.exec(description)
  if (!m || m.index === undefined) return undefined
  const prefix = description.slice(0, m.index).trim()
  return prefix || undefined
}

/** 两张账单是否属于同一收/付款对象（同房间租客，或同房源业主合同） */
function sameBillScope(a: Bill, b: Bill): boolean {
  if (a.direction !== b.direction || a.type !== b.type) return false
  if (a.direction === 'payable') {
    return !!a.propertyId && a.propertyId === b.propertyId &&
      (a.landlordContractId || '') === (b.landlordContractId || '')
  }
  return !!a.roomId && a.roomId === b.roomId &&
    (a.tenantId || '') === (b.tenantId || '')
}

/** 两段期间是否首尾相接（30/360 口径，含虚拟 2/29、2/30 字符日期） */
function isAdjacentPeriod(aStart?: string, aEnd?: string, bStart?: string, bEnd?: string): boolean {
  if (!aStart || !aEnd || !bStart || !bEnd) return false
  return addDays360Str(aEnd, 1) === bStart || addDays360Str(bEnd, 1) === aStart
}

/** 两段期间是否相交（字符串比较即可，30/360 字符日期天然有序） */
function isOverlappingPeriod(aStart?: string, aEnd?: string, bStart?: string, bEnd?: string): boolean {
  if (!aStart || !aEnd || !bStart || !bEnd) return false
  return aStart <= bEnd && bStart <= aEnd
}

/**
 * 合并前检查期间是否说得通：
 * - 任一方没有覆盖期（旧数据/导入账单）：允许合并；
 * - 首尾相接或相交：允许（并集即原来的整段）；
 * - 互不相接且中间还隔着别的已收账单（连续两次部分收款造成）：不合并，
 *   否则并集会把中间那段的金额重复算进利润（proratedRent 按覆盖期分摊）。
 */
function canMergePeriods(a: Bill, b: Bill): boolean {
  if (!a.periodStart || !a.periodEnd || !b.periodStart || !b.periodEnd) return true
  return isAdjacentPeriod(a.periodStart, a.periodEnd, b.periodStart, b.periodEnd) ||
    isOverlappingPeriod(a.periodStart, a.periodEnd, b.periodStart, b.periodEnd)
}

/**
 * 撤回收款时找出这张已收账单应并回去的「剩余账单」。
 * - 新拆单：splitFromBillId 明确指向剩余账单，只要求它仍未收（pending/overdue）；
 *   若剩余账单后来被付清/删除，则不做合并（那笔付款是真实收入，不能跟着退回）。
 * - 旧数据（无 splitFromBillId）：要求同房源/租客、同类型、同期间前缀、期间首尾相接，
 *   且候选唯一才合并，避免把不同期数的独立账单误合并。
 */
export function findSplitRemainder(bills: Bill[], reverted: Bill): Bill | undefined {
  if (reverted.splitFromBillId) {
    const linked = bills.find((b) => b.id === reverted.splitFromBillId)
    if (!linked || linked.id === reverted.id) return undefined
    if (!UNPAID_STATUS.has(linked.status) || !sameBillScope(reverted, linked)) return undefined
    if (!canMergePeriods(reverted, linked)) return undefined
    return linked
  }

  const prefix = periodPrefix(reverted.description)
  if (!prefix || !reverted.periodStart || !reverted.periodEnd) return undefined
  const candidates = bills.filter((b) =>
    b.id !== reverted.id &&
    UNPAID_STATUS.has(b.status) &&
    sameBillScope(reverted, b) &&
    periodPrefix(b.description) === prefix &&
    canMergePeriods(reverted, b)
  )
  return candidates.length === 1 ? candidates[0] : undefined
}

function billPeriod(b: Bill): { start?: string; end?: string } {
  if (b.periodStart && b.periodEnd) return { start: b.periodStart, end: b.periodEnd }
  const m = b.description?.match(PERIOD_RE)
  return { start: m?.[1], end: m?.[2] }
}

/**
 * 恢复账单前判断是否会与在账账单重复计费：同方向/同类型/同对象且覆盖期重叠。
 * 作废与已退还（通常为负数退款冲抵）账单不参与判定，避免误伤合法退款记录。
 */
export function isOverlappingActiveBill(a: Bill, b: Bill): boolean {
  if (a.id === b.id) return false
  if (a.direction !== b.direction || a.type !== b.type) return false
  if (a.status === 'cancelled' || b.status === 'cancelled') return false
  if (a.status === 'refunded' || b.status === 'refunded') return false
  if (a.amount <= 0 || b.amount <= 0) return false
  if (!sameBillScope(a, b)) return false
  const pa = billPeriod(a)
  const pb = billPeriod(b)
  return isOverlappingPeriod(pa.start, pa.end, pb.start, pb.end)
}

export function findOverlappingActiveBill(bills: Bill[], candidate: Bill): Bill | undefined {
  return bills.find((b) => isOverlappingActiveBill(candidate, b))
}

function minDate(a?: string, b?: string): string | undefined {
  if (!a) return b
  if (!b) return a
  return a <= b ? a : b
}

function maxDate(a?: string, b?: string): string | undefined {
  if (!a) return b
  if (!b) return a
  return a >= b ? a : b
}

/**
 * 把撤回收款的已收部分并回剩余账单：金额相加、期间取并集、描述里的日期段改成并集。
 * 合并结果沿用剩余账单的 id/createdAt（恢复成原账单的身份），
 * 已收那一笔由调用方移出 bills 并放入回收站（与 AGENTS.md 描述一致）。
 * dueDate/status 沿用用户在编辑弹窗里填的值（恢复原账单时即原应收日）。
 * 返回的账单不带 splitFromBillId（拆单关系已结束）。
 */
export function mergeSplitBack(reverted: Bill, remainder: Bill): Bill {
  const periodStart = minDate(reverted.periodStart, remainder.periodStart)
  const periodEnd = maxDate(reverted.periodEnd, remainder.periodEnd)
  let description = reverted.description || remainder.description
  if (periodStart && periodEnd && description && PERIOD_RE.test(description)) {
    description = description.replace(PERIOD_RE, `${periodStart} ~ ${periodEnd}`)
  }

  const merged: Bill = {
    ...remainder,
    ...reverted,
    id: remainder.id,
    createdAt: remainder.createdAt || reverted.createdAt,
    amount: roundMoney(reverted.amount + remainder.amount),
    description,
    periodStart,
    periodEnd,
  }
  delete merged.splitFromBillId
  return merged
}
