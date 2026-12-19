import { useState , useEffect, useRef } from 'react'
import { X, DollarSign, Calendar } from 'lucide-react'
import WheelDatePicker from './WheelDatePicker'
import { refundableDepositAmount } from '../utils/deposit'

interface LandlordCheckoutModalProps {
  isOpen: boolean
  onClose: () => void
  landlordName: string
  contractDeposit?: number
  /** 按已付/已退押金账单计算出的实际可退余额 */
  depositBalance: number
  onConfirm: (refunds: { depositRefund: number; penalty: number; checkoutDate: string; rentRefund: number; rentRefundStart: string; rentRefundEnd: string }) => void
}

function todayStr() {
  const d = new Date()
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}

export default function LandlordCheckoutModal({ isOpen, onClose, landlordName, contractDeposit, depositBalance, onConfirm }: LandlordCheckoutModalProps) {
  const refundableDeposit = refundableDepositAmount(depositBalance)
  const [depositRefund, setDepositRefund] = useState(refundableDeposit > 0 ? refundableDeposit.toString() : '0')
  const [penalty, setPenalty] = useState('0')
  const [checkoutDate, setCheckoutDate] = useState(todayStr())
  const [rentRefund, setRentRefund] = useState('0')
  const [rentRefundStart, setRentRefundStart] = useState('')
  const [rentRefundEnd, setRentRefundEnd] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!isOpen) return
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleEsc)
    return () => document.removeEventListener('keydown', handleEsc)
  }, [isOpen, onClose])

  // 打开时重置表单：本组件由 RoomList 常驻渲染（传 isOpen 而非条件挂载），
  // useState 初值只在挂载时算一次（那时 landlordCheckout 还是 null → deposit 为 undefined），
  // 不重置会有两个后果：① 退还押金永远不预填 ② 上一次退租填的金额/日期泄漏到下一次——
  // 用户只点「确认退租并结算」不改字段时，泄漏的违约金/退还租金会真的生成错误账单。
  useEffect(() => {
    if (isOpen) {
      setDepositRefund(refundableDeposit > 0 ? refundableDeposit.toString() : '0')
      setPenalty('0')
      setCheckoutDate(todayStr())
      setRentRefund('0')
      setRentRefundStart('')
      setRentRefundEnd('')
      setError('')
    }
  }, [isOpen, landlordName, refundableDeposit])

  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (errorTimerRef.current) clearTimeout(errorTimerRef.current) }, [])

  function showError(msg: string) {
    setError(msg)
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current)
    errorTimerRef.current = setTimeout(() => setError(''), 5000)
  }

  if (!isOpen) return null
  return (
    <div className="anim-overlay fixed inset-0 bg-black bg-opacity-50 flex items-end justify-center z-[60]" onClick={onClose}>
      <div className="bg-white rounded-t-3xl w-full max-w-md max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="shrink-0 bg-white p-4 border-b border-gray-100">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-gray-900">退租结算 - {landlordName}</h2>
            <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-full">
              <X className="w-5 h-5 text-gray-500" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <p className="text-sm text-gray-500">业主退租，结算押金</p>

          {error && (
            <div className="bg-red-50 text-red-600 px-4 py-3 rounded-xl text-sm">{error}</div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              <Calendar className="w-4 h-4 inline mr-1" />
              退租日期
            </label>
            <WheelDatePicker value={checkoutDate} onChange={v => setCheckoutDate(v)} className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            <p className="text-xs text-gray-400 mt-1">实际退租日期，即账单的应收日/实付日</p>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              <DollarSign className="w-4 h-4 inline mr-1" />
              退还押金
            </label>
            <input type="number" value={depositRefund} onChange={e => setDepositRefund(e.target.value)} min="0" max={refundableDeposit} className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            <p className="text-xs text-gray-400 mt-1">
              实际可退 ¥{refundableDeposit.toFixed(2)}
              {typeof contractDeposit === 'number' && contractDeposit > 0 ? ` · 合同押金 ¥${contractDeposit}` : ''}
            </p>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              <DollarSign className="w-4 h-4 inline mr-1" />
              违约金（可选）
            </label>
            <input type="number" value={penalty} onChange={e => setPenalty(e.target.value)} min="0" className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            <p className="text-xs text-gray-400 mt-1">业主违约扣下的押金，作为收入</p>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              <DollarSign className="w-4 h-4 inline mr-1" />
              退还租金
            </label>
            <input type="number" value={rentRefund} onChange={e => { setRentRefund(e.target.value); if (checkoutDate && parseFloat(e.target.value) > 0) { if (!rentRefundStart) setRentRefundStart(checkoutDate); if (!rentRefundEnd) { const d = new Date(checkoutDate); d.setDate(d.getDate() + 60); setRentRefundEnd(d.toISOString().slice(0,10)) } } }} min="0" className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
          </div>

          {parseFloat(rentRefund) > 0 && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">退款开始日</label>
                <WheelDatePicker value={rentRefundStart} onChange={v => setRentRefundStart(v)} className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">退款结束日</label>
                <WheelDatePicker value={rentRefundEnd} onChange={v => setRentRefundEnd(v)} className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
            </div>
          )}

          <div className="bg-gray-50 rounded-xl p-3 text-sm space-y-1">
            <div className="flex justify-between"><span>押金退还</span><span>¥{parseFloat(depositRefund) || 0}</span></div>
            {parseFloat(rentRefund) > 0 && <div className="flex justify-between"><span>租金退还</span><span>¥{parseFloat(rentRefund) || 0}</span></div>}
            {parseFloat(penalty) > 0 && <div className="flex justify-between text-orange-700"><span>违约金</span><span>¥{parseFloat(penalty)}</span></div>}
            <div className="flex justify-between font-bold border-t pt-1 mt-1">
              <span>合计退还</span>
              <span>¥{((parseFloat(depositRefund) || 0) + (parseFloat(rentRefund) || 0)).toFixed(2)}</span>
            </div>
          </div>

          <div className="flex gap-3">
            <button type="button" onClick={onClose} className="flex-1 py-3 bg-gray-100 text-gray-700 rounded-xl font-medium">取消</button>
            <button type="button" onClick={() => {
              const d = parseFloat(depositRefund)
              const p = parseFloat(penalty)
              const r = parseFloat(rentRefund)
              if (!checkoutDate) {
                showError('请选择退租日期')
                return
              }
              if (!Number.isFinite(d) || !Number.isFinite(p) || !Number.isFinite(r)) {
                showError('请输入有效的数字金额')
                return
              }
              if (d < 0 || p < 0 || r < 0) {
                showError('退款金额不能为负数')
                return
              }
              if (d > refundableDeposit + 0.005) {
                showError('押金退还不能超过实际可退余额 ¥' + refundableDeposit.toFixed(2))
                return
              }
              onConfirm({ depositRefund: d, penalty: p, checkoutDate, rentRefund: r, rentRefundStart, rentRefundEnd })
            }} className="flex-[2] py-3 bg-red-600 text-white rounded-xl font-medium hover:bg-red-700">确认退租并结算</button>
          </div>
        </div>
      </div>
    </div>
  )
}
