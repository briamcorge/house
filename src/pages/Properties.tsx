import { useState, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore'
import { Property } from '../types'
import PropertyCard from '../components/PropertyCard'
import PropertyModal from '../components/PropertyModal'
import LandlordContractModal from '../components/LandlordContractModal'
import BillSummaryModal from '../components/BillSummaryModal'
import ConfirmModal from '../components/ConfirmModal'
import AlertModal from '../components/AlertModal'
import { formatDate } from '../utils/calculator'
import { pinyinSortKey, matchText, todayLocal } from '../lib/utils'
import { Edit2, Trash2, MoreVertical, Plus, Search, FileText, User } from 'lucide-react'

export default function Properties() {
  const navigate = useNavigate()
  const { properties, rooms, tenants, bills, landlordContracts, settings, addProperty, updateProperty, deleteProperty, addBill, addLandlordContract, updateLandlordContract } = useStore()
  const [showModal, setShowModal] = useState(false)
  const [editingProperty, setEditingProperty] = useState<Property | undefined>()
  const [propertyMenu, setPropertyMenu] = useState<string | null>(null)
  const [landlordPropertyId, setLandlordPropertyId] = useState<string | null>(null)
  const [summaryPropertyId, setSummaryPropertyId] = useState<string | null>(null)
  const [landlordEdit, setLandlordEdit] = useState<{ pid: string; rent: number; method: import('../types').PaymentMethod; start: string; end: string; name?: string; phone?: string; deposit?: number; vacancyAllowance?: number | number[] } | null>(null)
  const [simpleEdit, setSimpleEdit] = useState<{ pid: string; name?: string; phone?: string } | null>(null)
  const [alertState, setAlertState] = useState<{ title: string; message: string } | null>(null)
  const [deleteStep1, setDeleteStep1] = useState<string | null>(null)
  const [deleteStep2, setDeleteStep2] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [rentMode, setRentMode] = useState<'整租' | '分租'>('整租')

  const getRoomCount = (propertyId: string) =>
    rooms.filter(r => r.propertyId === propertyId).length

  /** 整租 = 只有一个「整租」房间；其余（含多房间、空房源）算分租 */
  const getRentMode = (propertyId: string): '整租' | '分租' => {
    const rs = rooms.filter(r => r.propertyId === propertyId)
    return rs.length === 1 && rs[0].label === '整租' ? '整租' : '分租'
  }

  const handleSaveProperty = (data: Omit<Property, 'id' | 'createdAt'>) => {
    if (editingProperty) {
      updateProperty(editingProperty.id, data)
    } else {
      addProperty(data)
    }
    setEditingProperty(undefined)
    setShowModal(false)
  }

  const sortedProps = useMemo(() =>
    [...properties].sort((a, b) => pinyinSortKey(a.address).localeCompare(pinyinSortKey(b.address))),
    [properties]
  )

  const filteredProps = searchQuery.trim()
    ? sortedProps.filter(p => matchText(p.address, searchQuery.trim().toLowerCase()))
    : sortedProps

  return (
    <div className="min-h-screen bg-gray-50 pb-24">
      <div className="bg-white border-b border-gray-100 px-4 pt-4 pb-2">
        <div className="max-w-md mx-auto">
          <div className="flex items-center justify-between">
            <h1 className="text-xl font-bold text-gray-900">房源管理</h1>
            <button
              type="button"
              onClick={() => {
                setEditingProperty(undefined)
                setShowModal(true)
              }}
              className="flex items-center gap-1.5 px-4 py-2 bg-blue-600 text-white rounded-xl text-sm font-medium hover:bg-blue-700 transition-colors"
            >
              <Plus className="w-4 h-4" />
              添加房源
            </button>
          </div>
        </div>
      </div>

      <div className="px-4 pt-3 pb-0">
        <div className="max-w-md mx-auto">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              placeholder="搜索地址..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-8 py-2.5 bg-white border border-gray-200 rounded-xl text-sm text-gray-700 placeholder-gray-400 focus:outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100"
            />
            {searchQuery && (
              <button type="button" onClick={() => setSearchQuery('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm">✕</button>
            )}
          </div>
        </div>
      </div>

      <div className="px-4 pt-3">
        <div className="max-w-md mx-auto">
          {/* 出租方式切换（与房间列表/业主 同一套 Tab 样式） */}
          <div className="flex bg-gray-100 rounded-xl p-1 mb-3">
            {(['整租', '分租'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setRentMode(mode)}
                className={`flex-1 py-2 rounded-lg text-sm font-medium transition-colors ${
                  rentMode === mode ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500'
                }`}
              >
                {mode}（{properties.filter(p => getRentMode(p.id) === mode).length}）
              </button>
            ))}
          </div>

          <div className="space-y-3">
            {filteredProps.filter((p) => getRentMode(p.id) === rentMode).map((property) => (
              <div key={property.id} className="relative group">
                <PropertyCard
                  property={property}
                  roomCount={getRoomCount(property.id)}
                  rentMode={rentMode}
                  occupiedCount={rooms.filter(r => r.propertyId === property.id && r.status === 'occupied').length}
                  onClick={() => navigate(`/properties/${property.id}`)}
                  landlordName={(() => {
                    const lc = landlordContracts.filter(c => c.propertyId === property.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
                    return lc?.landlordName || undefined
                  })()}
                  landlordMonthlyRent={(() => {
                    const lc = landlordContracts.filter(c => c.propertyId === property.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
                    return lc?.monthlyRent || undefined
                  })()}
                  billReceivable={(() => {
                    const propRoomIds = rooms.filter(r => r.propertyId === property.id).map(r => r.id)
                    const propBills = bills.filter(b => b.roomId && propRoomIds.includes(b.roomId) && b.direction === 'receivable' && b.type !== 'deposit')
                    const total = propBills.reduce((s, b) => s + b.amount, 0)
                    const paid = propBills.filter(b => b.status === 'paid').reduce((s, b) => s + b.amount, 0)
                    return total > 0 ? { paid, total } : undefined
                  })()}
                  billPayable={(() => {
                    const propBills = bills.filter(b => b.propertyId === property.id && b.direction === 'payable' && b.type !== 'deposit')
                    const total = propBills.reduce((s, b) => s + b.amount, 0)
                    const paid = propBills.filter(b => b.status === 'paid').reduce((s, b) => s + b.amount, 0)
                    return total > 0 ? { paid, total } : undefined
                  })()}
                  onClickBill={() => setSummaryPropertyId(property.id)}
                  showBills={settings?.showPropertyBills ?? true}
                />
                <div className="absolute top-3 right-1.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setPropertyMenu(propertyMenu === property.id ? null : property.id)
                    }}
                    className="p-2 hover:bg-white/80 rounded-full opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                  >
                    <MoreVertical className="w-5 h-5 text-gray-500" />
                  </button>
                  {propertyMenu === property.id && (
                    <>
                      <div className="fixed inset-0 z-[5]" onClick={() => setPropertyMenu(null)} />
                    <div className="absolute right-0 mt-2 bg-white rounded-xl shadow-lg border border-gray-100 py-2 min-w-[140px] z-[60]">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingProperty(property)
                          setShowModal(true)
                          setPropertyMenu(null)
                        }}
                        className="w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
                      >
                        <Edit2 className="w-4 h-4" />
                        编辑地址
                      </button>
                      {(() => {
                        const latestLC = landlordContracts.filter(c => c.propertyId === property.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
                        const hasPayable = landlordContracts.some(c => c.propertyId === property.id && c.status === 'active')
                        return hasPayable ? (
                        <>
                          {latestLC?.landlordName && (
                            <div className="px-4 py-1.5 text-xs text-gray-400">
                              业主：{latestLC.landlordName}{latestLC.landlordPhone ? ` · ${latestLC.landlordPhone}` : ''}
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setSimpleEdit({
                                pid: property.id,
                                name: latestLC?.landlordName || undefined,
                                phone: latestLC?.landlordPhone || undefined,
                              })
                              setPropertyMenu(null)
                            }}
                            className="w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
                          >
                            <User className="w-4 h-4" />
                            编辑业主
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => { setLandlordPropertyId(property.id); setLandlordEdit(null); setPropertyMenu(null) }}
                          className="w-full px-4 py-2 text-left text-sm text-orange-600 hover:bg-orange-50 flex items-center gap-2"
                        >
                           <FileText className="w-4 h-4" />
                           签代理合同
                         </button>
                      )
                      })()}
                      <button
                        type="button"
                        onClick={() => {
                          // 前置检查：活跃租客 + 活跃业主合同
                          const propRoomIds = rooms.filter(r => r.propertyId === property.id).map(r => r.id)
                          const activeTenants = tenants.filter(t => propRoomIds.includes(t.roomId) && t.status === 'active').length
                          const activeContracts = landlordContracts.filter(c => c.propertyId === property.id && c.status === 'active').length
                          const warnings: string[] = []
                          if (activeTenants > 0) warnings.push(`${activeTenants} 份活跃租客合同`)
                          if (activeContracts > 0) warnings.push(`${activeContracts} 份活跃业主合同`)
                          if (warnings.length > 0) {
                            setAlertState({ title: '提示', message: `该房源下有 ${warnings.join(' / ')}，请先处理后再删除` })
                            setPropertyMenu(null)
                            return
                          }
                          setDeleteStep1(property.id)
                          setPropertyMenu(null)
                        }}
                        className="w-full px-4 py-2 text-left text-sm text-red-600 hover:bg-red-50 flex items-center gap-2"
                      >
                        <Trash2 className="w-4 h-4" />
                        删除
                      </button>
                    </div>
                    </>
                  )}
                </div>
              </div>
            ))}
            {properties.length === 0 && (
              <div className="text-center py-12">
                <div className="w-20 h-20 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <Search className="w-10 h-10 text-gray-400" />
                </div>
                <p className="text-gray-500">暂无房源</p>
                <p className="text-sm text-gray-400 mt-1">点击右上角添加房源</p>
              </div>
            )}
            {properties.length > 0 && filteredProps.length === 0 && (
              <div className="text-center py-12">
                <p className="text-gray-400">未找到匹配房源</p>
              </div>
            )}
          </div>

        </div>
      </div>

      <PropertyModal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        onSave={handleSaveProperty}
        editingProperty={editingProperty}
      />
      <LandlordContractModal
        isOpen={landlordPropertyId !== null || landlordEdit !== null || simpleEdit !== null}
        onClose={() => { setLandlordPropertyId(null); setLandlordEdit(null); setSimpleEdit(null) }}
        onConfirm={(draftBills, rent, name, phone, cs, ce, deposit, vacancyAllowance, paymentMethod) => {
          const contractId = addLandlordContract({
            propertyId: landlordPropertyId!,
            landlordName: name,
            landlordPhone: phone,
            monthlyRent: rent || 0,
            paymentMethod: paymentMethod || 'quarterly',
            contractStart: cs || draftBills[0]?.dueDate || '',
            contractEnd: ce || draftBills[draftBills.length - 1]?.dueDate || '',
            status: 'active',
            deposit: deposit,
            vacancyAllowance,
          })
          // 离线/同步失败被拦截时中止后续 addBill，保持弹窗打开并提示
          if (!contractId) {
            setAlertState({ title: '提示', message: '网络异常，合同未保存，请稍后重试' })
            return
          }
          draftBills.forEach((bill) => {
            addBill({
              propertyId: landlordPropertyId!,
              landlordContractId: contractId,
              amount: bill.amount,
              type: bill.type === 'deposit' ? 'deposit' : 'rent',
              status: 'pending',
              direction: 'payable',
              dueDate: bill.dueDate,
              description: bill.description,
              periodStart: bill.periodStart,
              periodEnd: bill.periodEnd,
            })
          })
          setLandlordPropertyId(null)
        }}
        onUpdate={(draftBills, rent, name, phone, cs, ce, deposit, vacancyAllowance, paymentMethod) => {
          const pid = landlordEdit?.pid
          if (!pid) return
          const now = todayLocal().slice(0, 7)
          // 续约：先新建成功再结束旧合同，避免新合同被离线拦截时旧合同已被标记 ended（数据不一致）
          const oldContract = landlordContracts.find(c => c.propertyId === pid && c.status === 'active')
          const contractId = addLandlordContract({
            propertyId: pid,
            landlordName: name,
            landlordPhone: phone,
            monthlyRent: rent || 0,
            paymentMethod: paymentMethod || 'quarterly',
            contractStart: cs || draftBills[0]?.dueDate || '',
            contractEnd: ce || draftBills[draftBills.length - 1]?.dueDate || '',
            status: 'active',
            deposit: deposit,
            previousContractId: oldContract?.id,
            vacancyAllowance,
          })
          // 离线/同步失败被拦截时中止后续操作，保持弹窗打开并提示
          if (!contractId) {
            setAlertState({ title: '提示', message: '网络异常，合同未保存，请稍后重试' })
            return
          }
          if (oldContract) {
            // ⚠️ 续约只标记旧合同 ended，不删除其未付账单——未付账单依然有效继续支付（2026-09-03 用户确认，勿报 bug）
            updateLandlordContract(oldContract.id, { status: 'ended', endReason: 'renew' })
          }
          draftBills.forEach((bill) => {
            addBill({
              propertyId: pid,
              landlordContractId: contractId,
              amount: bill.amount,
              type: bill.type === 'deposit' ? 'deposit' : 'rent',
              status: 'pending',
              direction: 'payable',
              dueDate: bill.dueDate,
              description: `[续约${now}] ${bill.description}`,
              periodStart: bill.periodStart,
              periodEnd: bill.periodEnd,
            })
          })
          setLandlordEdit(null)
        }}
        propertyAddress={properties.find(p => p.id === (landlordPropertyId || landlordEdit?.pid || simpleEdit?.pid))?.address || ''}
        existingRent={landlordEdit?.rent}
        existingPaymentMethod={landlordEdit?.method}
        existingStart={landlordEdit?.start}
        existingEnd={landlordEdit?.end}
        existingName={landlordEdit?.name || simpleEdit?.name}
        existingPhone={landlordEdit?.phone || simpleEdit?.phone}
        existingDeposit={landlordEdit?.deposit}
        existingVacancyAllowance={landlordEdit?.vacancyAllowance}
        isSimpleEdit={simpleEdit !== null}
        isRenewal={landlordEdit !== null}
        onSaveEdit={(name, phone) => {
          if (!simpleEdit?.pid) return
          const existing = landlordContracts.filter(c => c.propertyId === simpleEdit.pid).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
          if (existing) {
            updateLandlordContract(existing.id, { landlordName: name, landlordPhone: phone })
          }
          setSimpleEdit(null)
        }}
      />
      <BillSummaryModal
        isOpen={summaryPropertyId !== null}
        onClose={() => setSummaryPropertyId(null)}
        propertyId={summaryPropertyId || undefined}
      />

      <ConfirmModal
        isOpen={deleteStep1 !== null}
        onClose={() => setDeleteStep1(null)}
        onConfirm={() => {
          if (deleteStep1) {
            setDeleteStep2(deleteStep1)
            setDeleteStep1(null)
          }
        }}
        title="删除确认"
        message="确定要删除这个房源吗？"
        variant="danger"
      />

      <ConfirmModal
        isOpen={deleteStep2 !== null}
        onClose={() => setDeleteStep2(null)}
        onCancel={() => {
          if (deleteStep2) deleteProperty(deleteStep2, false)
          setDeleteStep2(null)
        }}
        onConfirm={() => {
          if (deleteStep2) deleteProperty(deleteStep2, true)
          setDeleteStep2(null)
        }}
        title="确认操作"
        message={'是否保留已付及已退还的账单及流水？\n\n选择"确定"= 保留已付及已退还账单\n选择"取消"= 删除所有关联账单'}
        variant="default"
        confirmText="保留已付/已退还"
        cancelText="全部删除"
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
