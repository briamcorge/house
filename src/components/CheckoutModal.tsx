import { useState, useEffect, useRef } from 'react'
import { X, DollarSign, Calendar } from 'lucide-react'
import WheelDatePicker from './WheelDatePicker'
import { refundableDepositAmount } from '../utils/deposit'

interface CheckoutModalProps {
  isOpen: boolean
  onClose: () => void
  tenantName: string
  contractDeposit?: number
  /** 按已收/已退押金账单计算出的实际可退余额 */
  depositBalance: number
  /** 该租客已收房租的覆盖期结束日（房租实际交到日），用于自动填充退租金结束日 */
  rentPaidEnd?: string
  onConfirm: (refunds: { depositRefund: number; rentRefund: number; otherRefund: number; otherName: string; penalty: number; checkoutDate: string; rentRefundStart: string; rentRefundEnd: string }) => void
}

function todayStr() {
  const d = new Date()
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}

export default function CheckoutModal({ isOpen, onClose, tenantName, contractDeposit, depositBalance, rentPaidEnd, onConfirm }: CheckoutModalProps) {
  const refundableDeposit = refundableDepositAmount(depositBalance)
  const [depositRefund, setDepositRefund] = useState(refundableDeposit > 0 ? refundableDeposit.toString() : '0')
  const [rentRefund, setRentRefund] = useState('0')
  const [otherName, setOtherName] = useState('')
  const [otherRefund, setOtherRefund] = useState('0')
  const [penalty, setPenalty] = useState('0')
  const [checkoutDate, setCheckoutDate] = useState(todayStr())
  const [rentRefundStart, setRentRefundStart] = useState('')
  const [rentRefundEnd, setRentRefundEnd] = useState('')
  const [error, setError] = useState('')

  // 打开时重置表单状态：防止上一次退租（其他租客）的金额泄漏到本次
  useEffect(() => {
    if (isOpen) {
      setDepositRefund(refundableDeposit > 0 ? refundableDeposit.toString() : '0')
      setRentRefund('0')
      setOtherName('')
      setOtherRefund('0')
      setPenalty('0')
      setCheckoutDate(todayStr())
      setRentRefundStart('')
      setRentRefundEnd('')
      setError('')
    }
  }, [isOpen, tenantName, refundableDeposit])

  useEffect(() => {
    if (!isOpen) return
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleEsc)
    return () => document.removeEventListener('keydown', handleEsc)
  }, [isOpen, onClose])

  // 错误提示定时清理（组件卸载或重新打开时不再触发 setState）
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
            <h2 className="text-lg font-semibold text-gray-900">退租结算 - {tenantName}</h2>
            <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-full">
              <X className="w-5 h-5 text-gray-500" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <p className="text-sm text-gray-500">填写退还金额，不退还填0</p>

          {error && (
            <div className="bg-red-50 text-red-600 px-4 py-3 rounded-xl text-sm">{error}</div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                <Calendar className="w-4 h-4 inline mr-1" />
                退租日期
              </label>
              <WheelDatePicker value={checkoutDate} onChange={v => setCheckoutDate(v)} className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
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
          </div>
          <p className="text-xs text-gray-400 -mt-2">退租日期为办理退租手续的日期，不影响已收房租（以账单覆盖期为准）</p>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                <DollarSign className="w-4 h-4 inline mr-1" />
                退还租金
              </label>
              <input type="number" value={rentRefund} onChange={e => { setRentRefund(e.target.value); if (checkoutDate && parseFloat(e.target.value) > 0) { if (!rentRefundStart) setRentRefundStart(checkoutDate); if (!rentRefundEnd) { if (rentPaidEnd && rentPaidEnd >= checkoutDate) { setRentRefundEnd(rentPaidEnd) } else { const d = new Date(checkoutDate); d.setDate(d.getDate() + 60); setRentRefundEnd(d.toISOString().slice(0,10)) } } } }} min="0" className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                <DollarSign className="w-4 h-4 inline mr-1" />
                违约金
              </label>
              <input type="number" value={penalty} onChange={e => setPenalty(e.target.value)} min="0" className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
              <p className="text-xs text-gray-400 mt-1">违约不退还的押金、转租费</p>
            </div>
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

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">费用名称</label>
              <input type="text" value={otherName} onChange={e => setOtherName(e.target.value)} placeholder="例如：卫管费" className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">退还金额</label>
              <input type="number" value={otherRefund} onChange={e => setOtherRefund(e.target.value)} min="0" className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
          </div>

          <div className="bg-gray-50 rounded-xl p-3 text-sm space-y-1">
            <div className="flex justify-between"><span>押金退还</span><span>¥{parseFloat(depositRefund) || 0}</span></div>
            <div className="flex justify-between"><span>租金退还</span><span>¥{parseFloat(rentRefund) || 0}</span></div>
            {otherName && <div className="flex justify-between"><span>{otherName}</span><span>¥{parseFloat(otherRefund) || 0}</span></div>}
            {parseFloat(penalty) > 0 && <div className="flex justify-between text-orange-700"><span>违约金</span><span>¥{parseFloat(penalty)}</span></div>}
            <div className="flex justify-between font-bold border-t pt-1 mt-1">
              <span>合计退还</span>
              <span>¥{((parseFloat(depositRefund) || 0) + (parseFloat(rentRefund) || 0) + (parseFloat(otherRefund) || 0)).toFixed(2)}</span>
            </div>
          </div>

          <div className="flex gap-3">
            <button type="button" onClick={onClose} className="flex-1 py-3 bg-gray-100 text-gray-700 rounded-xl font-medium">取消</button>
            <button type="button" onClick={() => {
              const d = parseFloat(depositRefund)
              const r = parseFloat(rentRefund)
              const o = parseFloat(otherRefund)
              const p = parseFloat(penalty)
              if (!checkoutDate) {
                showError('请选择退租日期')
                return
              }
              if (!Number.isFinite(d) || !Number.isFinite(r) || !Number.isFinite(o) || !Number.isFinite(p)) {
                showError('请输入有效的数字金额')
                return
              }
              if (d < 0 || r < 0 || o < 0 || p < 0) {
                showError('退款金额不能为负数')
                return
              }
              if (d > refundableDeposit + 0.005) {
                showError('押金退还不能超过实际可退余额 ¥' + refundableDeposit.toFixed(2))
                return
              }
              if (r > 0 && (!rentRefundStart || !rentRefundEnd)) {
                showError('填写退还租金后，请填写退款开始日和结束日')
                return
              }
              if (r > 0 && rentRefundStart > rentRefundEnd) {
                showError('退款开始日不能晚于结束日')
                return
              }
              onConfirm({ depositRefund: d, rentRefund: r, otherRefund: o, otherName, penalty: p, checkoutDate, rentRefundStart, rentRefundEnd })
            }} className="flex-[2] py-3 bg-red-600 text-white rounded-xl font-medium hover:bg-red-700">确认退租并退款</button>
          </div>
        </div>
      </div>
    </div>
  )
}
