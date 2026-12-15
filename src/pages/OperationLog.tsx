import { useMemo, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Activity,
  Bug,
  ChevronLeft,
  Database,
  LogIn,
  MousePointerClick,
  Navigation,
  Search,
  Trash2,
} from 'lucide-react'
import { useStore } from '../store/useStore'
import {
  buildOperationFeed,
  clearOperations,
  getOperations,
  pageLabel,
  subscribeOperations,
  type OperationFeedItem,
} from '../lib/operation-log'
import BugReportModal from '../components/BugReportModal'
import ConfirmModal from '../components/ConfirmModal'
import { todayLocal } from '../lib/utils'

type Filter = 'all' | 'click' | 'navigate' | 'data' | 'auth'

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'click', label: '点击' },
  { key: 'navigate', label: '页面' },
  { key: 'data', label: '数据变更' },
  { key: 'auth', label: '登录' },
]

const KIND_STYLE: Record<OperationFeedItem['kind'], { icon: typeof Activity; className: string }> = {
  click: { icon: MousePointerClick, className: 'bg-blue-50 text-blue-600' },
  navigate: { icon: Navigation, className: 'bg-violet-50 text-violet-600' },
  data: { icon: Database, className: 'bg-emerald-50 text-emerald-600' },
  auth: { icon: LogIn, className: 'bg-amber-50 text-amber-600' },
}

function localDateKey(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'unknown'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function dayLabel(key: string): string {
  if (key === 'unknown') return '时间未知'
  const today = todayLocal()
  if (key === today) return '今天'
  const date = new Date(`${key}T00:00:00`)
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  if (!Number.isNaN(date.getTime()) && key === localDateKey(yesterday.toISOString())) return '昨天'
  return key
}

function timeLabel(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '--:--'
  return date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export default function OperationLog() {
  const navigate = useNavigate()
  const auditLogs = useStore((state) => state.auditLogs)
  const operations = useSyncExternalStore(subscribeOperations, getOperations, getOperations)
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [showReport, setShowReport] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)

  const feed = useMemo(() => buildOperationFeed(auditLogs, operations), [auditLogs, operations])

  const counts = useMemo(() => {
    const result: Record<Filter, number> = { all: feed.length, click: 0, navigate: 0, data: 0, auth: 0 }
    for (const item of feed) result[item.kind] += 1
    return result
  }, [feed])

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return feed.filter((item) => {
      if (filter !== 'all' && item.kind !== filter) return false
      if (!keyword) return true
      const haystack = `${item.title} ${item.actionLabel || ''} ${item.details || ''} ${pageLabel(item.page)}`.toLowerCase()
      return haystack.includes(keyword)
    })
  }, [feed, filter, search])

  const groups = useMemo(() => {
    const map = new Map<string, OperationFeedItem[]>()
    for (const item of filtered) {
      const key = localDateKey(item.at)
      const list = map.get(key)
      if (list) list.push(item)
      else map.set(key, [item])
    }
    return [...map.entries()]
  }, [filtered])

  return (
    <div className="min-h-screen bg-gray-50 pb-24" data-op-ignore>
      <div className="bg-white border-b border-gray-100 px-4 pt-6 pb-3">
        <div className="max-w-md mx-auto">
          <div className="flex items-center gap-3 mb-3">
            <button type="button" onClick={() => navigate('/more')} className="p-1 hover:bg-gray-100 rounded-lg">
              <ChevronLeft className="w-6 h-6 text-gray-600" />
            </button>
            <div className="flex-1">
              <h1 className="text-xl font-bold text-gray-900">操作日志</h1>
              <p className="text-xs text-gray-400 mt-0.5">点击、页面切换和数据变更，按时间倒序</p>
            </div>
            <button
              type="button"
              onClick={() => setShowReport(true)}
              className="flex items-center gap-1 text-xs px-3 py-1.5 bg-orange-50 text-orange-700 rounded-lg hover:bg-orange-100"
            >
              <Bug className="w-3.5 h-3.5" />
              反馈问题
            </button>
          </div>

          <div className="relative mb-2">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜操作、页面或金额…"
              className="w-full pl-9 pr-9 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm"
              >
                ✕
              </button>
            )}
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {FILTERS.map((option) => (
              <button
                key={option.key}
                type="button"
                onClick={() => setFilter(option.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  filter === option.key ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {option.label} ({counts[option.key]})
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="px-4 pt-3">
        <div className="max-w-md mx-auto space-y-4">
          {groups.length === 0 ? (
            <div className="bg-white rounded-2xl border border-gray-100 p-8 text-center">
              <Activity className="w-8 h-8 text-gray-300 mx-auto mb-2" />
              <p className="text-sm text-gray-500">暂无匹配记录</p>
              <p className="text-xs text-gray-400 mt-1">去操作几下（改账单、切页面、点按钮）再回来看看</p>
            </div>
          ) : (
            groups.map(([day, items]) => (
              <div key={day}>
                <p className="text-xs font-medium text-gray-400 px-1 mb-1.5">{dayLabel(day)}</p>
                <div className="bg-white rounded-2xl border border-gray-100 divide-y divide-gray-50 overflow-hidden">
                  {items.map((item) => {
                    const style = KIND_STYLE[item.kind]
                    const Icon = style.icon
                    return (
                      <div key={`${item.kind}-${item.id}`} className="flex items-start gap-3 px-3 py-2.5">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${style.className}`}>
                          <Icon className="w-4 h-4" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-gray-400 font-mono">{timeLabel(item.at)}</span>
                            {item.actionLabel && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">{item.actionLabel}</span>
                            )}
                            {item.page && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-600">{pageLabel(item.page)}</span>
                            )}
                          </div>
                          <p className="text-sm text-gray-800 mt-0.5 break-words">{item.title}</p>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))
          )}

          <div className="flex items-center justify-between px-1">
            <p className="text-[11px] text-gray-400 leading-relaxed">
              仅本机保存：点击/页面最近 400 条，数据变更最近 200 条；不会同步到其他设备。
            </p>
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="flex items-center gap-1 text-[11px] text-gray-400 hover:text-red-500 shrink-0 ml-2"
            >
              <Trash2 className="w-3 h-3" />
              清空点击记录
            </button>
          </div>
        </div>
      </div>

      <BugReportModal isOpen={showReport} onClose={() => setShowReport(false)} />
      <ConfirmModal
        isOpen={confirmClear}
        onClose={() => setConfirmClear(false)}
        onConfirm={() => { clearOperations(); setConfirmClear(false) }}
        title="清空点击记录"
        message="只清空本机的点击/页面记录，不影响数据变更日志和任何业务数据。"
        confirmText="清空"
        variant="danger"
      />
    </div>
  )
}
