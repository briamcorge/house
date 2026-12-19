import type { Bill, LandlordContract, Tenant } from '../types'

const SETTLED_DEPOSIT_STATUSES = new Set<Bill['status']>(['paid', 'refunded'])

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100
}

/** 押金类账单：优先 type=deposit，兼容旧数据/导入的 description 含“押金”。 */
export function isDepositLikeBill(bill: Bill): boolean {
  return bill.type === 'deposit' || String(bill.description || '').includes('押金')
}

/** 已收/已退押金净余额（正数=当前持有，负数=已超退）。 */
export function sumSettledDepositBills(bills: Bill[]): number {
  let total = 0
  for (const bill of bills) {
    if (!isDepositLikeBill(bill) || !SETTLED_DEPOSIT_STATUSES.has(bill.status)) continue
    const amount = Number(bill.amount)
    if (Number.isFinite(amount)) total += amount
  }
  return roundMoney(total)
}

/** 实际最多可退金额：负数余额按 0 处理。 */
export function refundableDepositAmount(balance: number): number {
  return Number.isFinite(balance) && balance > 0 ? roundMoney(balance) : 0
}

function collectTenantChain(tenants: Tenant[], tenantId: string): Set<string> {
  const byId = new Map(tenants.map((tenant) => [tenant.id, tenant]))
  const ids = new Set<string>()
  let current = byId.get(tenantId)
  while (current && !ids.has(current.id)) {
    ids.add(current.id)
    current = current.previousTenantId ? byId.get(current.previousTenantId) : undefined
  }
  return ids
}

/**
 * 租客实际押金余额：沿 previousTenantId 续约链，累计所有已收押金与已退押金。
 * 续约只生成押金差额账单，因此不能只看当前这一份租客合同。
 */
export function calculateTenantDepositBalance(
  bills: Bill[],
  tenants: Tenant[],
  tenantId: string,
): number {
  const chain = collectTenantChain(tenants, tenantId)
  if (chain.size === 0) return 0
  return sumSettledDepositBills(bills.filter((bill) =>
    bill.direction === 'receivable' &&
    !!bill.tenantId &&
    chain.has(bill.tenantId),
  ))
}

function collectLandlordContractChain(
  contracts: LandlordContract[],
  contractId: string,
): Set<string> {
  const byId = new Map(contracts.map((contract) => [contract.id, contract]))
  const ids = new Set<string>()
  let current = byId.get(contractId)
  while (current && !ids.has(current.id)) {
    ids.add(current.id)
    current = current.previousContractId ? byId.get(current.previousContractId) : undefined
  }
  return ids
}

/**
 * 业主实际押金余额：沿 previousContractId 续约链累计；
 * 无 landlordContractId 的历史应付押金按房源+合同期间兜底归属。
 */
export function calculateLandlordDepositBalance(
  bills: Bill[],
  contracts: LandlordContract[],
  contractId: string,
): number {
  const rootContract = contracts.find((contract) => contract.id === contractId)
  if (!rootContract) return 0
  const chain = collectLandlordContractChain(contracts, contractId)
  const chainContracts = contracts.filter((contract) => chain.has(contract.id))
  const relevant = bills.filter((bill) => {
    if (bill.direction !== 'payable') return false
    if (bill.landlordContractId) return chain.has(bill.landlordContractId)
    if (bill.propertyId !== rootContract.propertyId) return false
    return chainContracts.some((contract) =>
      !!bill.dueDate &&
      bill.dueDate >= contract.contractStart &&
      bill.dueDate <= contract.contractEnd,
    )
  })
  return sumSettledDepositBills(relevant)
}
