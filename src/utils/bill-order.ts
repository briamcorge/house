import type { Bill } from '../types'

/**
 * 近期收支流水：已收/已退账单按「收钱先后」倒序取前 N 条。
 *
 * paidDate 只有日精度，同一天多笔靠 paidAt（收款那一刻）分先后；两者都没有的账单
 * 没有"先后"可言 → 空字符串自然沉底（不再拿 dueDate 顶替，否则未来到期的已付账单会置顶）。
 */
export function recentTransactions(bills: Bill[], limit = 6): Bill[] {
  return bills
    .filter(b => b.status === 'paid' || b.status === 'refunded')
    .sort((a, b) =>
      (b.paidDate || '').localeCompare(a.paidDate || '') ||
      (b.paidAt || '').localeCompare(a.paidAt || '') ||
      (b.dueDate || '').localeCompare(a.dueDate || '')
    )
    .slice(0, limit)
}
