import type { AuditLogEntry } from '../types'
import { redactText } from './bug-report/redact'

/**
 * 操作日志（本机）：记录“点了什么 / 去了哪个页面”，与 store 里的数据变更日志
 * （auditLogs）合并展示。单独存 localStorage，避免每次点击都触发整份业务数据
 * 重新序列化（zustand persist 会写整个 state）。
 */
export type OperationKind = 'click' | 'navigate'

export interface OperationEntry {
  id: string
  at: string
  kind: OperationKind
  /** 原始路由（可能带 id），展示时用 pageLabel() */
  page: string
  label: string
}

const STORAGE_KEY = 'property-manager-operation-log-v1'
const MAX_ENTRIES = 400
const DEDUPE_MS = 800

let cache: OperationEntry[] | null = null
const listeners = new Set<() => void>()

function getStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function createId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    /* fall through */
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function isEntry(value: unknown): value is OperationEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<OperationEntry>
  return typeof entry.id === 'string'
    && typeof entry.at === 'string'
    && (entry.kind === 'click' || entry.kind === 'navigate')
    && typeof entry.page === 'string'
    && typeof entry.label === 'string'
}

function load(): OperationEntry[] {
  if (cache) return cache
  const storage = getStorage()
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed: unknown = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          cache = parsed.filter(isEntry).slice(-MAX_ENTRIES)
          return cache
        }
      }
    } catch {
      /* 本地存储损坏时从空日志开始，不影响业务数据 */
    }
  }
  cache = []
  return cache
}

function persist(entries: OperationEntry[]): void {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    /* 存储满/隐私模式：保留内存日志即可 */
  }
}

function emit(): void {
  listeners.forEach((listener) => {
    try {
      listener()
    } catch {
      /* 单个订阅者异常不影响其他订阅者 */
    }
  })
}

/** 只保留路径，去掉域名/query/hash 尾巴；根路径统一成 '/' */
export function normalizePage(raw: string | null | undefined): string {
  if (!raw) return '/'
  let page = raw.replace(/^#/, '').split('?')[0].split('#')[0].trim()
  if (!page) return '/'
  if (!page.startsWith('/')) {
    try {
      page = new URL(page).pathname
    } catch {
      page = `/${page}`
    }
  }
  if (page.length > 1 && page.endsWith('/')) page = page.slice(0, -1)
  return page || '/'
}

/** 路由 → 用户看得懂的地名（带 id 的路径也能识别） */
export function pageLabel(path: string | null | undefined): string {
  const page = normalizePage(path)
  if (page === '/') return '首页'
  if (/^\/properties\/[^/]+\/rooms\/[^/]+$/.test(page)) return '房间详情'
  if (/^\/properties\/[^/]+$/.test(page)) return '房间列表'
  if (page === '/properties') return '房源'
  if (page === '/bills') return '账单'
  if (page === '/tenants') return '租客'
  if (page === '/contracts') return '合同'
  if (page === '/statistics') return '统计'
  if (page === '/more') return '更多'
  if (page === '/trash') return '回收站'
  if (page === '/logs') return '操作日志'
  if (page === '/admin') return '管理后台'
  return page
}

export function logOperation(kind: OperationKind, page: string, label: string): void {
  const at = new Date()
  const entry: OperationEntry = {
    id: createId(),
    at: at.toISOString(),
    kind,
    page: normalizePage(page),
    label: redactText(label, 60).trim(),
  }
  if (!entry.label) return

  const entries = load()
  const last = entries[entries.length - 1]
  // StrictMode 双挂载 / 同一次点击冒泡到多个监听器时，避免重复记录
  if (last
    && last.kind === entry.kind
    && last.page === entry.page
    && last.label === entry.label
    && at.getTime() - Date.parse(last.at) < DEDUPE_MS) {
    return
  }

  const next = [...entries, entry].slice(-MAX_ENTRIES)
  cache = next
  persist(next)
  emit()
}

export function getOperations(): OperationEntry[] {
  return load()
}

export function subscribeOperations(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function clearOperations(): void {
  cache = []
  persist(cache)
  emit()
}

export const ACTION_LABELS: Record<AuditLogEntry['action'], string> = {
  create: '新增',
  update: '修改',
  delete: '删除',
  payment: '收款',
  import: '导入',
  export: '导出',
  restore: '恢复',
  clear: '清空',
  checkout: '退租',
  renew: '续租',
  terminate: '终止',
}

export const ENTITY_LABELS: Record<string, string> = {
  property: '房源',
  room: '房间',
  tenant: '租客',
  bill: '账单',
  landlord_contract: '业主合同',
  profit_record: '利润提取',
  auth: '账号',
  excel: 'Excel',
  trash: '回收站',
}

export interface OperationFeedItem {
  id: string
  at: string
  kind: 'click' | 'navigate' | 'data' | 'auth'
  /** 原始路由；展示时用 pageLabel() */
  page: string
  title: string
  actionLabel?: string
  entityLabel?: string
  details?: string
}

/**
 * 把两类日志合成一条时间线：点击/页面（本机 operation log） + 数据变更（auditLogs）。
 * 按时间倒序，最近的在最上面。
 */
export function buildOperationFeed(
  auditLogs: AuditLogEntry[],
  operations: OperationEntry[],
): OperationFeedItem[] {
  const items: OperationFeedItem[] = []

  for (const log of auditLogs) {
    const isAuth = log.entity === 'auth'
    const actionLabel = isAuth
      ? (log.details.includes('登录') ? '登录' : log.details.includes('退出') ? '退出' : '账号')
      : (ACTION_LABELS[log.action] || log.action)
    items.push({
      id: log.id,
      at: log.timestamp,
      kind: isAuth ? 'auth' : 'data',
      page: log.page || '',
      title: isAuth
        ? (log.details || '账号事件')
        : `${ENTITY_LABELS[log.entity] || log.entity}${log.details ? ` · ${log.details}` : ''}`,
      actionLabel,
      entityLabel: ENTITY_LABELS[log.entity] || log.entity,
      details: log.details,
    })
  }

  for (const op of operations) {
    items.push({
      id: op.id,
      at: op.at,
      kind: op.kind,
      page: op.page,
      title: op.label,
      actionLabel: op.kind === 'click' ? '点击' : '页面',
    })
  }

  return items.sort((a, b) => {
    const ta = Date.parse(a.at)
    const tb = Date.parse(b.at)
    if (Number.isNaN(ta) || Number.isNaN(tb) || ta === tb) return 0
    return tb - ta
  })
}

/** 一行文本形式，供诊断包使用 */
export function feedItemText(item: OperationFeedItem): string {
  if (item.kind === 'click' || item.kind === 'navigate') return item.title
  return [item.actionLabel, item.title].filter(Boolean).join(' · ')
}
