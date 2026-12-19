import { describe, expect, it } from 'vitest'
import type { Bill, LandlordContract, Tenant } from '../src/types'
import {
  calculateLandlordDepositBalance,
  calculateTenantDepositBalance,
  refundableDepositAmount,
  sumSettledDepositBills,
} from '../src/utils/deposit'

function makeBill(input: Partial<Bill> & Pick<Bill, 'id' | 'direction' | 'amount' | 'status'>): Bill {
  return {
    type: 'deposit',
    dueDate: '2026-01-01',
    description: '押金',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...input,
  }
}

function tenant(input: Partial<Tenant> & Pick<Tenant, 'id' | 'roomId'>): Tenant {
  return {
    displayId: input.id,
    name: input.id,
    contractStart: '2026-01-01',
    contractEnd: '2026-12-30',
    monthlyRent: 3000,
    paymentMethod: 'monthly',
    advanceDays: 0,
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...input,
  }
}

function contract(input: Partial<LandlordContract> & Pick<LandlordContract, 'id' | 'propertyId'>): LandlordContract {
  return {
    displayId: input.id,
    monthlyRent: 2000,
    paymentMethod: 'monthly',
    contractStart: '2026-01-01',
    contractEnd: '2026-12-30',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...input,
  }
}

describe('押金余额口径（H3）', () => {
  it('只累计已收/已退押金，排除待收与普通费用', () => {
    const bills = [
      makeBill({ id: 'paid', direction: 'receivable', amount: 5000, status: 'paid' }),
      makeBill({ id: 'pending', direction: 'receivable', amount: 1000, status: 'pending' }),
      makeBill({ id: 'refund', direction: 'receivable', amount: -2000, status: 'refunded' }),
      makeBill({ id: 'other', direction: 'receivable', amount: 9999, status: 'paid', type: 'other', description: '卫管费' }),
    ]
    expect(sumSettledDepositBills(bills)).toBe(3000)
  })

  it('租客续约链累计原押金、补收与退款，且排除无关租客', () => {
    const tenants = [
      tenant({ id: 't-old', roomId: 'r1', status: 'ended', endReason: 'renew' }),
      tenant({ id: 't-new', roomId: 'r1', previousTenantId: 't-old' }),
      tenant({ id: 't-other', roomId: 'r2' }),
    ]
    const bills = [
      makeBill({ id: 'b1', direction: 'receivable', tenantId: 't-old', amount: 5000, status: 'paid' }),
      makeBill({ id: 'b2', direction: 'receivable', tenantId: 't-new', amount: -1000, status: 'refunded', description: '退押金' }),
      makeBill({ id: 'b3', direction: 'receivable', tenantId: 't-new', amount: 500, status: 'paid', description: '押金补收' }),
      makeBill({ id: 'b4', direction: 'receivable', tenantId: 't-other', amount: 9999, status: 'paid' }),
    ]
    expect(calculateTenantDepositBalance(bills, tenants, 't-new')).toBe(4500)
  })

  it('业主续约链累计押金，并支持无合同 ID 的旧押金按房源+期间兜底', () => {
    const contracts = [
      contract({ id: 'c-old', propertyId: 'p1', status: 'ended', endReason: 'renew' }),
      contract({ id: 'c-new', propertyId: 'p1', previousContractId: 'c-old' }),
      contract({ id: 'c-other', propertyId: 'p2' }),
    ]
    const bills = [
      makeBill({ id: 'old', direction: 'payable', propertyId: 'p1', amount: 5000, status: 'paid' }),
      makeBill({ id: 'refund', direction: 'payable', landlordContractId: 'c-new', propertyId: 'p1', amount: -1500, status: 'refunded', description: '退押金' }),
      makeBill({ id: 'other', direction: 'payable', landlordContractId: 'c-other', propertyId: 'p2', amount: 9999, status: 'paid' }),
    ]
    expect(calculateLandlordDepositBalance(bills, contracts, 'c-new')).toBe(3500)
  })

  it('负余额按 0 可退，避免超退后继续退款', () => {
    expect(refundableDepositAmount(-100)).toBe(0)
    expect(refundableDepositAmount(123.456)).toBe(123.46)
  })
})
