import type { Bill, BillDirection } from '../types'
import { LANDLORD_PENALTY_DESC } from './landlord-contract'

/** 应付账单的业主合同若已指定，必须确实属于同一房源。 */
export function isLandlordContractForProperty(
  contractId: string | undefined,
  propertyId: string | undefined,
  contracts: Array<{ id: string; propertyId: string }>,
): boolean {
  if (!contractId) return true
  if (!propertyId) return false
  return contracts.some((contract) => contract.id === contractId && contract.propertyId === propertyId)
}

/** 仅当新建或应付账单的方向/房源/合同归属确实发生变化时，才需要重新做归属校验。 */
export function hasPayableAssociationChanged(
  editingBill: Bill | undefined,
  direction: BillDirection,
  propertyId: string | undefined,
  landlordContractId: string | undefined,
): boolean {
  if (!editingBill) return true
  return (
    direction !== editingBill.direction ||
    (propertyId || '') !== (editingBill.propertyId || '') ||
    (landlordContractId || '') !== (editingBill.landlordContractId || '')
  )
}

/** 编辑已有且原本就没有房间/租客的应收「业主违约金」时，允许保持为空（不强迫挂房间/租客） */
export function canOmitRoomAndTenantForPenaltyEdit(
  editingBill: Bill | undefined,
  direction: BillDirection,
  roomId: string,
  tenantId: string,
): boolean {
  return (
    !!editingBill &&
    direction === 'receivable' &&
    editingBill.direction === 'receivable' &&
    String(editingBill.description || '') === LANDLORD_PENALTY_DESC &&
    !editingBill.roomId &&
    !editingBill.tenantId &&
    !roomId &&
    !tenantId
  )
}

interface BillBaseDataInput {
  direction: BillDirection
  editingBill?: Bill
  propertyId: string
  roomId: string
  tenantId: string
  landlordContractId: string
  amount: number
  type: Bill['type']
  status: Bill['status']
  dueDate: string
  paidDate?: string
  description: string
}

export function buildBillBaseData({
  direction,
  editingBill,
  propertyId,
  roomId,
  tenantId,
  landlordContractId,
  amount,
  type,
  status,
  dueDate,
  paidDate,
  description,
}: BillBaseDataInput): Omit<Bill, 'id' | 'createdAt'> {
  // 应收账单的 landlordContractId / propertyId 输入框不展示；编辑已有应收账单（如业主违约金）时保留原值
  const preservedReceivableContractId = editingBill?.direction === 'receivable' ? editingBill.landlordContractId : undefined
  const preservedReceivablePropertyId = editingBill?.direction === 'receivable' ? editingBill.propertyId : undefined
  return {
    propertyId: direction === 'payable' ? propertyId : preservedReceivablePropertyId,
    roomId: direction === 'receivable' ? (roomId || undefined) : undefined,
    tenantId: direction === 'receivable' ? (tenantId || undefined) : undefined,
    amount,
    type,
    status,
    direction,
    dueDate,
    // 编辑已退还账单时界面不显示实际日期输入，保留原 paidDate，避免保存时被清空
    paidDate: status === 'paid'
      ? (paidDate || dueDate)
      : status === 'refunded'
        ? (paidDate || editingBill?.paidDate)
        : undefined,
    // 「实收金额」输入已于 2026-11-29 移除（部分收款统一走收款弹窗拆单）。
    // 这里保留历史值，避免编辑一张导入过的账单时把已有的实收金额抹掉。
    paidAmount: editingBill?.paidAmount,
    landlordContractId: direction === 'payable' ? (landlordContractId || undefined) : preservedReceivableContractId,
    description: description || undefined,
  }
}
