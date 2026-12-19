import { useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore'
import { RoomLabel, PaymentMethod, LandlordContract } from '../types'
import { formatRoomLabel } from '../lib/utils'
import { DraftBill } from '../utils/calculator'
import { calculateLandlordDepositBalance, refundableDepositAmount } from '../utils/deposit'
import RoomCard from '../components/RoomCard'
import RoomModal from '../components/RoomModal'
import TenantModal from '../components/TenantModal'
import BillSummaryModal from '../components/BillSummaryModal'
import HistoryTenantsModal from '../components/HistoryTenantsModal'
import LandlordContractModal from '../components/LandlordContractModal'
import LandlordCheckoutModal from '../components/LandlordCheckoutModal'
import LandlordContractDetailModal from '../components/LandlordContractDetailModal'
import BillModal from '../components/BillModal'
import ConfirmModal from '../components/ConfirmModal'
import AlertModal from '../components/AlertModal'
import { Plus, ChevronLeft, MoreVertical, UserPlus, Trash2, History } from 'lucide-react'

export default function RoomList() {
  const { propertyId } = useParams<{ propertyId: string }>()
  const navigate = useNavigate()
  const { properties, rooms, tenants, bills, landlordContracts, addRoom, addTenant, addBill, deleteBill, addLandlordContract, updateLandlordContract, deleteLandlordContract, terminateLandlordContract, restoreLandlordContract, editTenantContract, createTenantContract, deleteRoom } = useStore()

  const property = properties.find(p => p.id === propertyId)
  const propertyRooms = rooms.filter(r => r.propertyId === propertyId)
  // 判断业主合同是否为续约旧合同（endReason='renew' 或 被其他合同的 previousTenantId 指向的旧合同已被替代）
  const isRenewedContract = (c: { id: string; endReason?: 'renew' | 'checkout' }) =>
    c.endReason === 'renew' || landlordContracts.some(x => x.previousContractId === c.id)
  const getTenantForRoom = (rid: string) => {
    const roomTenants = tenants.filter(t => t.roomId === rid)
    // 只返回在租的租客，空房间不展示旧租客信息（已退租的可在历史租客中查看）
    return roomTenants.find(t => t.status === 'active')
  }

  const [showModal, setShowModal] = useState(false)
  const [editingRoomId, setEditingRoomId] = useState<string | null>(null)
  const [tenantRoomId, setTenantRoomId] = useState<string | null>(null)
  const [editingTenantId, setEditingTenantId] = useState<string | null>(null)
  const [roomMenu, setRoomMenu] = useState<string | null>(null)
  const [summaryRoomId, setSummaryRoomId] = useState<string | null>(null)
  const [editContractId, setEditContractId] = useState<string | null>(null)
  const [renewContractId, setRenewContractId] = useState<string | null>(null)
  const [historyRoomId, setHistoryRoomId] = useState<string | null>(null)
  const [inlineEdit, setInlineEdit] = useState<{ id: string; field: 'name' | 'phone'; value: string } | null>(null)
  const [editInlineValue, setEditInlineValue] = useState('')
  const [alertState, setAlertState] = useState<{ title: string; message: string } | null>(null)
  const [contractConfirm, setContractConfirm] = useState<{ id: string; action: 'terminate' | 'delete' } | null>(null)
  const [landlordCheckout, setLandlordCheckout] = useState<{ id: string; name: string; deposit: number } | null>(null)
  const [detailContractId, setDetailContractId] = useState<string | null>(null)
  const [addBillContractId, setAddBillContractId] = useState<string | null>(null)
const [roomDeleteConfirm, setRoomDeleteConfirm] = useState<{ roomId: string; label: string } | null>(null)
const [menuOpenContractId, setMenuOpenContractId] = useState<string | null>(null)
const [activeTab, setActiveTab] = useState<'rooms' | 'contracts'>('rooms')
// 编辑合同且存在已付账单时，先弹确认框（已付账单删除后需手动重新认账）
const [editContractPending, setEditContractPending] = useState<{
  cid: string
  draftBills: DraftBill[]
  rent: number
  name: string
  phone: string
  cs: string
  ce: string
  deposit: number
  vacancyAllowance: number | number[]
  paymentMethod: PaymentMethod
  paidCount: number
} | null>(null)

  const landlordCheckoutBalance = landlordCheckout
    ? refundableDepositAmount(calculateLandlordDepositBalance(bills, landlordContracts, landlordCheckout.id))
    : 0

  const openLandlordCheckout = (contract: LandlordContract) => {
    const actualBalance = refundableDepositAmount(
      calculateLandlordDepositBalance(bills, landlordContracts, contract.id),
    )
    setMenuOpenContractId(null)
    if (contract.deposit || actualBalance > 0) {
      setLandlordCheckout({
        id: contract.id,
        name: contract.landlordName || '业主',
        deposit: contract.deposit || 0,
      })
    } else {
      setContractConfirm({ id: contract.id, action: 'terminate' })
    }
  }

  if (!property) {
    return (
      <div className="min-h-screen bg-gray-50 pb-24 flex items-center justify-center">
        <p className="text-gray-500">房源不存在</p>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50 pb-24">
      <div className="bg-white border-b border-gray-100 px-4 pt-4 pb-2">
        <div className="max-w-md mx-auto">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate('/properties')}
              className="p-1 hover:bg-gray-100 rounded-lg shrink-0"
            >
              <ChevronLeft className="w-6 h-6 text-gray-600" />
            </button>
            <div className="flex-1 min-w-0">
              <h1 className="text-lg font-bold text-gray-900 truncate">{property.address}</h1>
              <p className="text-sm text-gray-500">{propertyRooms.length} 间房间</p>
            </div>
            {activeTab === 'rooms' && (
              <button
                type="button"
                onClick={() => {
                  setEditingRoomId(null);
                  setShowModal(true)
                }}
                className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white rounded-xl text-xs font-medium hover:bg-blue-700 transition-colors shrink-0"
              >
                 <Plus className="w-3.5 h-3.5" />
                添加
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="px-4 pt-3">
        <div className="max-w-md mx-auto">
          {/* Tab 切换 */}
          <div className="flex bg-gray-100 rounded-xl p-1 mb-3">
            <button
              type="button"
              onClick={() => setActiveTab('rooms')}
              className={`flex-1 py-2 rounded-lg text-sm font-medium transition-colors ${activeTab === 'rooms' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500'}`}
            >
              房间列表（{propertyRooms.length}）
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('contracts')}
              className={`flex-1 py-2 rounded-lg text-sm font-medium transition-colors ${activeTab === 'contracts' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500'}`}
            >
              业主
            </button>
          </div>

          {/* 业主合同 Tab */}
          {activeTab === 'contracts' && (
          <div className="mb-4">
            {(() => {
              const propContracts = landlordContracts.filter(c => c.propertyId === propertyId)
              if (propContracts.length === 0) {
                return <p className="text-sm text-gray-400">暂无业主合同</p>
              }
              return (
                <div className="space-y-2">
                  {propContracts.map(c => (
                    <div key={c.id} className="bg-white rounded-xl border border-gray-100 p-3 cursor-pointer hover:bg-gray-50 transition-colors" onClick={() => setDetailContractId(c.id)}>
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium">
                          {inlineEdit?.id === c.id && inlineEdit?.field === 'name' ? (
                            <input type="text" value={editInlineValue} onChange={e => setEditInlineValue(e.target.value)}
                              onBlur={() => { if (editInlineValue.trim()) updateLandlordContract(c.id, { landlordName: editInlineValue.trim() }); setInlineEdit(null) }}
                              onKeyDown={e => { if (e.key === 'Enter') { if (editInlineValue.trim()) updateLandlordContract(c.id, { landlordName: editInlineValue.trim() }); setInlineEdit(null) }}}
                              className="w-24 px-1 py-0.5 border border-blue-300 rounded text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" autoFocus />
                          ) : (
                            <span onClick={e => { e.stopPropagation(); setEditInlineValue(c.landlordName || ''); setInlineEdit({ id: c.id, field: 'name', value: c.landlordName || '' }) }} className="cursor-pointer hover:text-blue-600" title="点击修改">{c.landlordName || '业主'}</span>
                          )} · ¥{c.monthlyRent}/月
                        </span>
                        <div className="flex items-center gap-1 relative">
                          <button type="button" onClick={e => { e.stopPropagation(); setMenuOpenContractId(menuOpenContractId === c.id ? null : c.id) }} className="text-xs px-1.5 py-1 rounded-lg text-gray-500 hover:bg-gray-100 whitespace-nowrap">操作 ▾</button>
                          {menuOpenContractId === c.id && (
                            <>
                              <div className="fixed inset-0 z-40" onClick={e => { e.stopPropagation(); setMenuOpenContractId(null); }} />
                              <div className="absolute right-0 top-full mt-1 bg-white border border-gray-100 rounded-xl shadow-xl z-50 py-1 min-w-[88px]" onClick={e => e.stopPropagation()}>
                                <button type="button" onClick={e => { e.stopPropagation(); setMenuOpenContractId(null); setEditContractId(c.id) }} className="block w-full text-left px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-50">编辑</button>
                                {c.status === 'active' && (
                                  <button type="button" onClick={e => { e.stopPropagation(); setMenuOpenContractId(null); setRenewContractId(c.id) }} className="block w-full text-left px-3 py-1.5 text-xs text-blue-600 hover:bg-gray-50">续约</button>
                                )}
                                {c.status === 'active' ? (
                                  <button type="button" onClick={e => { e.stopPropagation(); openLandlordCheckout(c) }} className="block w-full text-left px-3 py-1.5 text-xs text-orange-600 hover:bg-gray-50">退租</button>
                                ) : !isRenewedContract(c) ? (
                                  <button type="button" onClick={e => { e.stopPropagation(); setMenuOpenContractId(null); restoreLandlordContract(c.id) }} className="block w-full text-left px-3 py-1.5 text-xs text-blue-600 hover:bg-gray-50">恢复</button>
                                ) : null}
                                <div className="border-t border-gray-50 my-1" />
                                <button type="button" onClick={e => { e.stopPropagation(); setMenuOpenContractId(null); setContractConfirm({ id: c.id, action: 'delete' }) }} className="block w-full text-left px-3 py-1.5 text-xs text-red-600 hover:bg-gray-50">删除</button>
                              </div>
                            </>
                          )}
                          <span className={`text-xs px-1.5 py-0.5 rounded-full ml-1 ${c.status === 'active' ? 'text-green-700 bg-green-100' : isRenewedContract(c) ? 'text-indigo-600 bg-indigo-100' : 'text-gray-500 bg-gray-100'}`}>{c.status === 'active' ? '执行中' : isRenewedContract(c) ? '已续约' : '已结束'}</span>
                        </div>
                      </div>
                      <p className="text-xs text-gray-500 mt-1">
                        {inlineEdit?.id === c.id && inlineEdit?.field === 'phone' ? (
                          <input type="tel" value={editInlineValue} onChange={e => setEditInlineValue(e.target.value)}
                            onBlur={() => { updateLandlordContract(c.id, { landlordPhone: editInlineValue || undefined }); setInlineEdit(null) }}
                            onKeyDown={e => { if (e.key === 'Enter') { updateLandlordContract(c.id, { landlordPhone: editInlineValue || undefined }); setInlineEdit(null) }}}
                            className="w-28 px-1 py-0.5 border border-blue-300 rounded text-xs mr-2 focus:outline-none focus:ring-2 focus:ring-blue-500" autoFocus />
                        ) : c.landlordPhone ? (
                          <span onClick={e => { e.stopPropagation(); setEditInlineValue(c.landlordPhone || ''); setInlineEdit({ id: c.id, field: 'phone', value: c.landlordPhone || '' }) }} className="cursor-pointer hover:text-blue-600 mr-2" title="点击修改">{c.landlordPhone}</span>
                        ) : null}
                        {c.contractStart} ~ {c.contractEnd}
                      </p>
                    </div>
                  ))}
                </div>
              )
            })()}
          </div>
          )}

          {/* 房间 Tab */}
          {activeTab === 'rooms' && (
          <div className="space-y-2">
            {propertyRooms.map((room) => (
              <div key={room.id} className="relative group">
                <RoomCard
                  room={room}
                  tenant={getTenantForRoom(room.id)}
                  onClick={() => navigate(`/properties/${propertyId}/rooms/${room.id}`)}
                  billSummary={(() => {
                    const activeTenant = getTenantForRoom(room.id)
                    if (!activeTenant) return undefined
                    const roomBills = bills.filter(b => b.roomId === room.id && b.tenantId === activeTenant.id && b.status !== 'cancelled' && b.type !== 'deposit')
                    const total = roomBills.reduce((s, b) => s + b.amount, 0)
                    const paid = roomBills.reduce((s, b) => {
                      const p = (b.paidAmount !== undefined && b.paidAmount > 0) ? b.paidAmount : (b.status === 'paid' ? b.amount : 0)
                      return s + p
                    }, 0)
                    return total > 0 ? { paid, total } : undefined
                  })()}
                  onClickBill={() => setSummaryRoomId(room.id)}
                />
                <div className="absolute top-2 right-2">
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setRoomMenu(roomMenu === room.id ? null : room.id) }}
                    className="p-1.5 hover:bg-white/80 rounded-full opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                  >
                    <MoreVertical className="w-4 h-4 text-gray-400" />
                  </button>
                  {roomMenu === room.id && (
                    <>
                      <div className="fixed inset-0 z-[5]" onClick={e => { e.stopPropagation(); setRoomMenu(null); }} />
                    <div className="absolute right-0 mt-1 bg-white rounded-xl shadow-lg border border-gray-100 py-2 min-w-[150px] z-[60]">
                      {!getTenantForRoom(room.id) && (
                        <button
                          type="button"
                          onClick={() => {
                            setTenantRoomId(room.id)
                            setEditingTenantId(null)
                            setRoomMenu(null)
                          }}
                          className="w-full px-4 py-2 text-left text-sm text-blue-600 hover:bg-blue-50 flex items-center gap-2"
                        >
                          <UserPlus className="w-4 h-4" />
                          新签合同
                        </button>
                      )}
                      {tenants.filter(t => t.roomId === room.id && t.status === 'ended').length > 0 && (
                        <button
                          type="button"
                          onClick={() => { setHistoryRoomId(room.id); setRoomMenu(null) }}
                          className="w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
                        >
                          <History className="w-4 h-4" />
                          历史租客
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setRoomMenu(null)
                          const roomTenants = tenants.filter(t => t.roomId === room.id)
                          if (roomTenants.length > 0) {
                            setAlertState({ title: '提示', message: '该房间存在租客记录，请先删除租客后再删除房间' })
                            return
                          }
                          setRoomDeleteConfirm({ roomId: room.id, label: room.label })
                        }}
                        className="w-full px-4 py-2 text-left text-sm text-red-600 hover:bg-red-50 flex items-center gap-2"
                      >
                        <Trash2 className="w-4 h-4" />
                        删除房间
                      </button>
                    </div>
                    </>
                  )}
                </div>
              </div>
            ))}
            {propertyRooms.length === 0 && (
              <div className="text-center py-12">
                <div className="w-20 h-20 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <Plus className="w-10 h-10 text-gray-400" />
                </div>
                <p className="text-gray-500">暂无房间</p>
                <p className="text-sm text-gray-400 mt-1">点击下方按钮添加房间</p>
              </div>
            )}
          </div>
          )}

        </div>
      </div>

      <RoomModal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        onSave={(data) => {
          addRoom(data)
          setShowModal(false)
        }}
        propertyId={propertyId!}
        editingRoom={editingRoomId ? rooms.find(r => r.id === editingRoomId) : undefined}
        usedLabels={propertyRooms.map(r => r.label) as RoomLabel[]}
      />
      <TenantModal
        isOpen={tenantRoomId !== null}
        onClose={() => { setTenantRoomId(null); setEditingTenantId(null) }}
        onSave={(data) => {
          addTenant(data)
          useStore.getState().updateRoom(tenantRoomId!, { status: 'occupied' })
          setTenantRoomId(null)
        }}
        onContractConfirm={(tenantData, draftBills) => {
          createTenantContract(tenantData, draftBills, tenantRoomId!)
          setTenantRoomId(null)
        }}
        onContractUpdate={(tenantId, data, draftBills) => {
          editTenantContract(tenantId, data, draftBills, tenantRoomId!)
          setTenantRoomId(null)
          setEditingTenantId(null)
        }}
        properties={properties}
        rooms={rooms}
        editingTenant={editingTenantId ? tenants.find(t => t.id === editingTenantId) : undefined}
        selectedRoomId={tenantRoomId || undefined}
      />
      <BillSummaryModal
        isOpen={summaryRoomId !== null}
        onClose={() => setSummaryRoomId(null)}
        roomId={summaryRoomId || undefined}
      />
      <LandlordContractModal
        isOpen={editContractId !== null || renewContractId !== null}
        onClose={() => { setEditContractId(null); setRenewContractId(null) }}
        onConfirm={(draftBills, rent, name, phone, cs, ce, deposit, vacancyAllowance, paymentMethod) => {
          const contractId = addLandlordContract({ propertyId: propertyId!, landlordName: name, landlordPhone: phone, monthlyRent: rent || 0, paymentMethod: paymentMethod || 'quarterly', contractStart: cs || '', contractEnd: ce || '', status: 'active', deposit: deposit, vacancyAllowance })
          // 离线/同步失败被拦截时中止后续 addBill，保持弹窗打开并提示（避免静默丢合同）
          if (!contractId) {
            setAlertState({ title: '提示', message: '网络异常，合同未保存，请稍后重试' })
            return
          }
          draftBills.forEach((bill) => {
            addBill({ propertyId: propertyId!, landlordContractId: contractId, amount: bill.amount, type: bill.type === 'deposit' ? 'deposit' : 'rent', status: 'pending', direction: 'payable', dueDate: bill.dueDate, description: bill.description, periodStart: bill.periodStart, periodEnd: bill.periodEnd })
          })
          setEditContractId(null); setRenewContractId(null)
        }}
        onUpdate={(draftBills, rent, name, phone, cs, ce, deposit, vacancyAllowance, paymentMethod) => {
          const cid = renewContractId
          if (!cid) return
          // 续约：旧合同被替代（不是退租），新建合同并绑定
          const oldContract = landlordContracts.find(c => c.id === cid)
          // 先新建成功再结束旧合同，避免新合同被离线拦截时旧合同已被标记 ended（数据不一致）
          const contractId = addLandlordContract({ propertyId: propertyId!, landlordName: name, landlordPhone: phone, monthlyRent: rent || 0, paymentMethod: paymentMethod || 'quarterly', contractStart: cs || '', contractEnd: ce || '', status: 'active', deposit: deposit, previousContractId: oldContract?.id, vacancyAllowance })
          if (!contractId) {
            setAlertState({ title: '提示', message: '网络异常，合同未保存，请稍后重试' })
            return
          }
          if (oldContract) {
            // ⚠️ 续约只标记旧合同 ended，不删除其未付账单——未付账单依然有效继续支付（2026-09-03 用户确认，勿报 bug）
            updateLandlordContract(oldContract.id, { status: 'ended', endReason: 'renew' })
          }
          draftBills.forEach((bill) => {
            addBill({ propertyId: propertyId!, landlordContractId: contractId, amount: bill.amount, type: bill.type === 'deposit' ? 'deposit' : 'rent', status: 'pending', direction: 'payable', dueDate: bill.dueDate, description: `[续约] ${bill.description}`, periodStart: bill.periodStart, periodEnd: bill.periodEnd })
          })
          setEditContractId(null); setRenewContractId(null)
        }}
        onEditContract={(draftBills, rent, name, phone, cs, ce, deposit, vacancyAllowance, paymentMethod) => {
          const cid = editContractId
          if (!cid) return
          // 已付账单删除后需手动重新认账：存在已付账单时先弹确认框，避免误操作丢付款记录
          const paidCount = bills.filter(b => b.landlordContractId === cid && b.status === 'paid').length
          const doEditContract = () => {
            // 编辑合同：原地更新合同字段（不结束旧合同、不新建合同）
            updateLandlordContract(cid, {
              monthlyRent: rent || 0,
              landlordName: name,
              landlordPhone: phone,
              paymentMethod: paymentMethod || 'quarterly',
              contractStart: cs,
              contractEnd: ce,
              deposit,
              vacancyAllowance,
            })
            // 老账单全部删除（含已收/已付，由用户手动重新认账）
            bills.filter(b => b.landlordContractId === cid).forEach(b => deleteBill(b.id))
            // 生成新账单（含押金全额/调整）
            draftBills.forEach((bill) => {
              addBill({ propertyId: propertyId!, landlordContractId: cid, amount: bill.amount, type: bill.type === 'deposit' ? 'deposit' : 'rent', status: 'pending', direction: 'payable', dueDate: bill.dueDate, description: bill.description, periodStart: bill.periodStart, periodEnd: bill.periodEnd })
            })
            setEditContractId(null); setRenewContractId(null)
          }
          if (paidCount > 0) {
            setEditContractPending({
              cid,
              draftBills,
              rent: rent || 0,
              name: name || '',
              phone: phone || '',
              cs: cs || '',
              ce: ce || '',
              deposit: deposit || 0,
              vacancyAllowance: vacancyAllowance || 0,
              paymentMethod: paymentMethod || 'quarterly',
              paidCount,
            })
          } else {
            doEditContract()
          }
        }}
        isEditMode={editContractId !== null}
        isRenewal={renewContractId !== null}
        propertyAddress={property?.address || ''}
        existingRent={editContractId || renewContractId ? landlordContracts.find(c => c.id === (editContractId || renewContractId))?.monthlyRent : undefined}
        existingPaymentMethod={editContractId || renewContractId ? landlordContracts.find(c => c.id === (editContractId || renewContractId))?.paymentMethod : undefined}
        existingStart={editContractId || renewContractId ? landlordContracts.find(c => c.id === (editContractId || renewContractId))?.contractStart : undefined}
        existingEnd={editContractId || renewContractId ? landlordContracts.find(c => c.id === (editContractId || renewContractId))?.contractEnd : undefined}
        existingDeposit={editContractId || renewContractId ? landlordContracts.find(c => c.id === (editContractId || renewContractId))?.deposit : undefined}
        existingVacancyAllowance={editContractId || renewContractId ? landlordContracts.find(c => c.id === (editContractId || renewContractId))?.vacancyAllowance : undefined}
        existingName={editContractId || renewContractId ? landlordContracts.find(c => c.id === (editContractId || renewContractId))?.landlordName : undefined}
        // 电话必须与上面五个字段同口径（含续约）：续约弹窗里电话框是 disabled 的（设计上只读），
        // 若不预填，保存时 landlordPhone.trim() || undefined 会把原电话抹成 undefined → 每次续约丢一次电话
        existingPhone={editContractId || renewContractId ? landlordContracts.find(c => c.id === (editContractId || renewContractId))?.landlordPhone : undefined}
      />
      <HistoryTenantsModal
        isOpen={historyRoomId !== null}
        onClose={() => setHistoryRoomId(null)}
        tenants={tenants.filter(t => t.roomId === historyRoomId && t.status === 'ended')}
        roomLabel={formatRoomLabel(rooms.find(r => r.id === historyRoomId)?.label)}
      />

      <LandlordCheckoutModal
        isOpen={landlordCheckout !== null}
        onClose={() => setLandlordCheckout(null)}
        landlordName={landlordCheckout?.name || ''}
        contractDeposit={landlordCheckout?.deposit}
        depositBalance={landlordCheckoutBalance}
        onConfirm={(refunds) => {
          if (!landlordCheckout) return
          if (refunds.depositRefund > landlordCheckoutBalance + 0.005) {
            setAlertState({ title: '提示', message: `押金退还不能超过实际可退余额 ¥${landlordCheckoutBalance.toFixed(2)}` })
            return
          }
          const dt = refunds.checkoutDate
          const cid = landlordCheckout.id
          if (refunds.depositRefund > 0) {
            addBill({ propertyId: propertyId!, landlordContractId: cid, amount: -refunds.depositRefund, type: 'deposit', status: 'refunded', direction: 'payable', paidDate: dt, dueDate: dt, description: '退押金' })
          }
          if (refunds.penalty > 0) {
            addBill({ propertyId: propertyId!, landlordContractId: cid, amount: refunds.penalty, type: 'other', status: 'paid', direction: 'receivable', paidDate: dt, dueDate: dt, description: '业主违约金' })
          }
          if (refunds.rentRefund > 0) {
            const desc = refunds.rentRefundStart && refunds.rentRefundEnd
              ? `退租金 ${refunds.rentRefundStart} ~ ${refunds.rentRefundEnd}`
              : '退租金'
            addBill({ propertyId: propertyId!, landlordContractId: cid, amount: -refunds.rentRefund, type: 'rent', status: 'refunded', direction: 'payable', paidDate: dt, dueDate: dt, description: desc, periodStart: refunds.rentRefundStart, periodEnd: refunds.rentRefundEnd })
          }
          terminateLandlordContract(landlordCheckout.id)
          setLandlordCheckout(null)
        }}
      />

      <LandlordContractDetailModal
        isOpen={detailContractId !== null}
        onClose={() => setDetailContractId(null)}
        contract={landlordContracts.find(c => c.id === detailContractId)!}
        bills={bills}
        onEdit={() => { if (detailContractId) setEditContractId(detailContractId) }}
        onCheckout={() => {
          const c = landlordContracts.find(c => c.id === detailContractId)
          if (!c) return
          openLandlordCheckout(c)
        }}
        onDelete={() => { if (detailContractId) setContractConfirm({ id: detailContractId, action: 'delete' }) }}
        onAddBill={() => setAddBillContractId(detailContractId)}
      />

      <BillModal
        isOpen={addBillContractId !== null}
        onClose={() => setAddBillContractId(null)}
        onSave={(data) => { addBill(data); setAddBillContractId(null) }}
        properties={properties}
        rooms={rooms}
        tenants={tenants}
        landlordContracts={landlordContracts}
        defaultDirection="payable"
        defaultPropertyId={landlordContracts.find(c => c.id === addBillContractId)?.propertyId}
        defaultLandlordContractId={addBillContractId || undefined}
      />

      <ConfirmModal
        isOpen={contractConfirm !== null}
        onClose={() => setContractConfirm(null)}
        onConfirm={() => {
          if (contractConfirm?.action === 'terminate') {
            terminateLandlordContract(contractConfirm.id)
          } else if (contractConfirm?.action === 'delete') {
            deleteLandlordContract(contractConfirm.id, propertyId!)
          }
          setContractConfirm(null)
        }}
        title={contractConfirm?.action === 'terminate' ? '退租确认' : '删除确认'}
        message={contractConfirm?.action === 'terminate' ? '确定退租？合同标记为已结束，未付账单将一并删除（恢复合同可找回）。' : '确定删除该合同及所有应付账单？'}
        variant="danger"
      />

      <ConfirmModal
        isOpen={editContractPending !== null}
        onClose={() => setEditContractPending(null)}
        onConfirm={() => {
          if (!editContractPending) return
          // ⚠️ cid 必须从 pending 里取：弹窗外层 onClose 会在确认回调后立即把 editContractId 清空，
          // 若仍从 editContractId 读则恒为 null，导致点「确定」后什么都不执行（静默失效）
          const { cid, draftBills, rent, name, phone, cs, ce, deposit, vacancyAllowance, paymentMethod, paidCount } = editContractPending
          if (!cid) { setEditContractPending(null); return }
          updateLandlordContract(cid, {
            monthlyRent: rent,
            landlordName: name,
            landlordPhone: phone,
            paymentMethod,
            contractStart: cs,
            contractEnd: ce,
            deposit,
            vacancyAllowance,
          })
          // 老账单全部删除（含已收/已付，由用户手动重新认账）
          bills.filter(b => b.landlordContractId === cid).forEach(b => deleteBill(b.id))
          // 生成新账单（含押金全额/调整）
          draftBills.forEach((bill) => {
            addBill({ propertyId: propertyId!, landlordContractId: cid, amount: bill.amount, type: bill.type === 'deposit' ? 'deposit' : 'rent', status: 'pending', direction: 'payable', dueDate: bill.dueDate, description: bill.description, periodStart: bill.periodStart, periodEnd: bill.periodEnd })
          })
          setEditContractId(null); setRenewContractId(null)
          setEditContractPending(null)
        }}
        title="确认修改合同？"
        message={`该合同有 ${editContractPending?.paidCount ?? 0} 张已付账单，修改后将删除全部旧账单并重新生成，已付记录需手动重新认账。确定继续？`}
        variant="danger"
      />

      <ConfirmModal
        isOpen={roomDeleteConfirm !== null}
        onClose={() => setRoomDeleteConfirm(null)}
        onConfirm={() => {
          if (roomDeleteConfirm) deleteRoom(roomDeleteConfirm.roomId)
          setRoomDeleteConfirm(null)
        }}
        title="删除确认"
        message={roomDeleteConfirm ? `确定删除${formatRoomLabel(roomDeleteConfirm.label)}？` : ''}
        variant="danger"
      />

      <AlertModal
        isOpen={alertState !== null}
        onClose={() => setAlertState(null)}
        title={alertState?.title || ''}
        message={alertState?.message || ''}
        variant="error"
      />
    </div>
  )
}
