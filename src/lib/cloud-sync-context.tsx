import { createContext, useContext, useState, useRef, useCallback, useEffect, useLayoutEffect, ReactNode } from 'react'
import { useAuth } from './auth-context'
import { useStore } from '../store/useStore'
import { isSupabaseConfigured, saveCloudData, loadCloudData, getSupabase, normalizeCloudData, getLocalDirtyAt, getLocalDirtyRevision, clearLocalDirty, setCloudSummary, setCloudSummaryFromCloud, clearCloudSummary, PushGateBlockedError, CloudVersionConflictError, setCloudVersion, getLocalSnapshotKey } from './supabase'
import type { CloudDataResult, SupabaseData } from './supabase'
import { pushAuthDiag, clearAuthDiag } from './auth-diag'
import { pushSyncLog, setLastSyncOkAt, clearSyncLog } from './sync-log'
import { clearAllLocalReceipts } from './deletion-receipt'
import {
  ACCOUNT_CACHE_OWNER_KEY,
  TAB_SCOPED_STATE_BASES,
  activateAccountSession,
  clearTabCacheOwner,
  clearTabPresence,
  ensureCachedDataOwner,
  getAccountGeneration,
  getActiveAccountUserId,
  getCacheOwnershipForTab,
  getCachedDataOwner,
  getCachedDataOwnerRecord,
  getCurrentTabId,
  getTabCacheOwner,
  getTabScopedStorageKeyFor,
  isAccountGenerationCurrent,
  isCurrentTabCacheTrustedForUser,
  isTabPresenceActive,
  listTabCacheOwners,
  quarantineLegacyCachedData,
  setCachedDataOwner,
  setTabCacheOwner,
} from './account-cache'
import { clearCloudBase, cloudStateMatchesBase, getCloudBase, setCloudBase } from './cloud-base'
import { clearOperations } from './operation-log'
import { clearLastCapturedReport } from './bug-report/collector'
import { clearBugActions } from './bug-report/actions'
import { clearQueuedReports } from './bug-report/queue'

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error'

interface CloudSyncContextValue {
  status: SyncStatus
  lastError: string | null
  /** 推送闸门拦截详情（2026-10-09）：非空时 UI 显示专用红横幅；与网络类同步失败分开 */
  gateBlocked: { reason: string; details: string[] } | null
  clearGateBlocked: () => void
  saveNow: () => Promise<boolean>
  loadNow: () => Promise<boolean>
}

const CloudSyncContext = createContext<CloudSyncContextValue>({
  status: 'idle',
  lastError: null,
  gateBlocked: null,
  clearGateBlocked: () => {},
  saveNow: async () => false,
  loadNow: async () => false,
})

// ─── 模块级回调：store 每次变更自动触发保存 ───
let _saveCallback: (() => void) | null = null
let _loadCallback: (() => void) | null = null
let _preparedAccountUserId: string | null = null
let _tabCacheTrusted = false
let _saveTimer: ReturnType<typeof setTimeout> | null = null
let _loading = false
// 保存进行中被挡住的改动标记：保存完成后重新触发一次，避免丢改动
let _pending = false
// 跳过下一次自动保存（用于主动清空数据等场景，防止把空数据推上云端）
let _skipNextSave = false
// 同步失败自动重试定时器（10 秒后重试，直到成功）
let _retryTimer: ReturnType<typeof setTimeout> | null = null
let _loadRetryTimer: ReturnType<typeof setTimeout> | null = null

// ⏱️ 保险丝（2026-09-05 同步可靠性修复；2026-09-06 并发双写竞态修正）：
// 请求无超时是 9-04 事故根因——请求挂起 → saving.current/_loading 卡死 → 后续保存被静默吞掉。
// 现在网络请求有 20s 超时（supabase.ts createTimeoutFetch），此 watchdog 是兜底：
// 保存/加载整体超过 WATCHDOG_MS（110s）时只向用户上报失败，⚠️ 不复位 saving.current/_loading——
// 复位等于放行第二个并发保存/交错保存，在途慢请求仍会把旧全档快照后落覆盖云端（并发双写竞态）。
// 在途操作靠 20s 超时链必然 settle；期间新改动走 _pending 排队，settle 后自动重排（串行化）。
// 代际令牌（epoch）用于加载侧：新一代 loadNow 开始时，旧代结果整体丢弃，不得覆盖本地/清 dirty。
// 超时阈值取 110s：覆盖 doSave 最坏合法耗时（设备锁 20s + getUser 20s + upsert 20s + verify 20s
// 及各 500ms 间隔 ≈ 82s）。30s 阈值会在「慢但健康」的网络下误报超时（Oracle 复审指出）。
// watchdog 触发只上报状态，不复位任何锁（复位=放行并发，正是要修的病根）。
const WATCHDOG_MS = 110000
let _saveWatchdog: ReturnType<typeof setTimeout> | null = null
let _loadWatchdog: ReturnType<typeof setTimeout> | null = null
let _saveEpoch = 0
let _loadEpoch = 0

function clearSaveWatchdog() {
  if (_saveWatchdog) { clearTimeout(_saveWatchdog); _saveWatchdog = null }
}
function clearQueuedSave() {
  if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null }
}
function clearLoadWatchdog() {
  if (_loadWatchdog) { clearTimeout(_loadWatchdog); _loadWatchdog = null }
}

function clearLoadRetry() {
  if (_loadRetryTimer) {
    clearTimeout(_loadRetryTimer)
    _loadRetryTimer = null
  }
}

function scheduleLoadRetry() {
  if (_loadRetryTimer) return
  pushSyncLog('load_retry_scheduled', '10秒后重试加载云端数据')
  _loadRetryTimer = setTimeout(() => {
    _loadRetryTimer = null
    pushSyncLog('load_retry_fire', '触发云端数据重试加载')
    _loadCallback?.()
  }, 10000)
}

// 同步失败标记（模块级契约，2026-09-06 安全加固 M6）：
// 保存失败时置位，业务操作守卫据此阻止新增/修改；
// 保存成功（含 10 秒重试最终成功）时清除。
// 由 useStore 导出的模块级函数管理，不暴露在 window（防 XSS 篡改 DoS/绕过守卫）。
import { setCloudSyncBroken, clearCloudSyncBroken } from '../store/useStore'
const markSyncBroken = () => { setCloudSyncBroken(Date.now()) }
const clearSyncBroken = () => { clearCloudSyncBroken() }

/** 主动清空数据前调用：跳过下一次自动保存，防止空数据覆盖云端 */
export function skipNextCloudSave() {
  _skipNextSave = true
}

// 设备锁写入失败标记（B1）：本会话登录时 upsert 到 active_sessions 失败时置位。
// 轮询/保存前验锁发现 token 不匹配时，先抢回锁（自己可能是后登录者），
// 避免被库里遗留下来的旧 token 误判"另一台设备登录"而把自己踢出。
// 正常互踢场景（本机写入成功过）标记为 false → 直接踢出，不会与对方互抢锁。
let _deviceLockWriteFailed = false
export function setDeviceLockWriteFailed(v: boolean) { _deviceLockWriteFailed = v }
export function isDeviceLockWriteFailed() { return _deviceLockWriteFailed }

/** 同步失败后 10 秒自动重试（在线强制：失败必须重试到成功为止） */
function scheduleSaveRetry() {
  if (_retryTimer) return
  pushSyncLog('save_retry_scheduled', '10秒后自动重试')
  _retryTimer = setTimeout(() => {
    _retryTimer = null
    pushSyncLog('save_retry_fire', '触发自动重试')
    triggerCloudSave()
  }, 10000)
}

/** 供 provider 外的写入路径（如登录后首传）失败时挂重试（2026-09-06 二阶段修复） */
export function requestSaveRetry() {
  scheduleSaveRetry()
}

// ─── 云端快照「应用代际」（2026-09-06 并发双写修复·第二阶段，Oracle 审查项 #2）───
// 「拉云端→覆盖本地」统一由 CloudSyncProvider 走 begin/apply 这一对全局函数：
//   发起网络请求前 beginCloudLoad(userId) 领取代际号；返回后 applyCloudLoad(token, result, userId) 应用。
// 有更新的代际已开始 → 本次结果整体作废（不覆盖本地、不清 dirty）。
// 「后代际优先」成立：发起更晚的请求读到的是更晚的云端状态。
let _cloudApplyToken = 0
let _cloudApplyUserId: string | null = null
let _cloudDirtyRevisionAtStart = 0
// 本会话云端是否已建立权威（成功读到云端 / 采用本地并已推云 / 冷启动播种成功）。
// checkOverdue 这类「自动派生写入」必须等它置位后才可执行：加载完成前本地可能只是陈旧缓存，
// 提前改写会打上新的未同步标记，使陈旧本地冒充「比云端新」而整档推云覆盖（本次事故根因）。
let _cloudAuthoritative = false

/** 云端权威是否已建立（供 Home/Bills 的自动逾期标记做前置守卫） */
export function isCloudAuthoritative() { return _cloudAuthoritative }

/** 本地文档已成为云端文档（成功读到云端 / 冷启动播种成功）时调用：建立权威并通知已挂载页面 */
export function markCloudAuthoritative() {
  if (_cloudAuthoritative) return
  _cloudAuthoritative = true
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('cloud-authoritative'))
}

/** 登出/切换用户时复位：新会话需重新等待首次加载建立权威 */
export function resetCloudAuthoritative() {
  _cloudAuthoritative = false
  // 作废所有在途加载：退出后旧请求不得再写回旧账号数据
  _cloudApplyToken += 1
  _cloudApplyUserId = null
  _cloudDirtyRevisionAtStart = 0
  // CAS 版本跟着会话走：换账号后旧版本无意义
  setCloudVersion(null)
  // 防抖队列里的旧账号保存任务不得跨会话继续触发
  clearQueuedSave()
  clearLoadRetry()
}

export function beginCloudLoad(userId: string | null = null): number {
  // 加载进行中 → 尚未建立权威；记录窗口起点供 applyCloudLoad 区分加载窗口内的脏标记
  _cloudDirtyRevisionAtStart = getLocalDirtyRevision()
  _cloudAuthoritative = false
  _cloudApplyUserId = userId
  return ++_cloudApplyToken
}

export type CloudLoadOutcome = 'applied' | 'kept-local' | 'stale' | 'empty' | 'error' | 'conflict'

function emptyCloudData(): SupabaseData {
  return {
    properties: [],
    rooms: [],
    tenants: [],
    bills: [],
    landlordContracts: [],
    profitRecords: [],
    trash: [],
  }
}

function clearInMemoryAccountState(): void {
  useStore.setState({
    properties: [],
    rooms: [],
    tenants: [],
    bills: [],
    landlordContracts: [],
    profitRecords: [],
    trash: [],
    auditLogs: [],
    settings: { showPropertyBills: true },
  })
}

function clearInMemoryBusinessState(): void {
  useStore.setState({
    properties: [],
    rooms: [],
    tenants: [],
    bills: [],
    landlordContracts: [],
    profitRecords: [],
    trash: [],
  })
}

function clearAccountScopedLocalState(): void {
  clearInMemoryAccountState()
  clearTabScopedSyncState()
  clearOperations()
  clearLastCapturedReport()
  clearBugActions()
  clearQueuedReports()
  clearAuthDiag()
  clearSyncLog()
}

function clearTabScopedSyncState(): void {
  clearLocalDirty()
  clearAllLocalReceipts()
  clearCloudSummary()
  clearCloudBase()
  setCloudVersion(null)
  try { localStorage.removeItem(getLocalSnapshotKey()) } catch { /* ignore */ }
}

function parseRecoveredPersistedState(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { state?: unknown } | Record<string, unknown>
    const candidate = parsed && typeof parsed === 'object' && 'state' in parsed
      ? (parsed as { state?: unknown }).state
      : parsed
    if (!candidate || typeof candidate !== 'object') return null
    const state = candidate as Record<string, unknown>
    const arr = (key: string): unknown[] => Array.isArray(state[key]) ? state[key] as unknown[] : []
    const settings = state.settings && typeof state.settings === 'object'
      ? state.settings
      : { showPropertyBills: true }
    return {
      properties: arr('properties'),
      rooms: arr('rooms'),
      tenants: arr('tenants'),
      bills: arr('bills'),
      landlordContracts: arr('landlordContracts'),
      profitRecords: arr('profitRecords'),
      trash: arr('trash'),
      auditLogs: arr('auditLogs'),
      settings,
    }
  } catch {
    return null
  }
}

function dirtyTimestamp(value: string): number {
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

/**
 * 同一账号关闭/重启浏览器后，sessionStorage 里的 tabId 会变化；上一标签页若还留有
 * 未同步 dirty 缓存，不能直接当垃圾丢掉。只恢复“同账号 + 有 data+dirty + 原标签已不活跃”的缓存，
 * 并且沿用原 cloud-base，让后续 loadNow 走 kept-local 或 conflict，而不是无条件覆盖云端。
 */
function recoverOrphanedUnsyncedCache(userId: string): { sourceTabId: string; dirtyAt: string } | null {
  const currentTabId = getCurrentTabId()
  const globalRecord = getCachedDataOwnerRecord()
  const candidateTabIds = new Set<string>(listTabCacheOwners(userId))
  if (globalRecord?.userId === userId && globalRecord.tabId) candidateTabIds.add(globalRecord.tabId)

  const candidates: Array<{ tabId: string; dirtyAt: string; state: Record<string, unknown> }> = []
  for (const tabId of candidateTabIds) {
    if (!tabId || tabId === currentTabId) continue
    if (isTabPresenceActive(tabId)) continue
    const existingTabOwner = getTabCacheOwner(tabId)
    if (existingTabOwner && existingTabOwner !== userId) continue
    const dataKey = getTabScopedStorageKeyFor('property-manager-data', tabId)
    const dirtyKey = getTabScopedStorageKeyFor('property-manager-dirty-at', tabId)
    let dataRaw: string | null = null
    let dirtyAt: string | null = null
    try {
      dataRaw = localStorage.getItem(dataKey)
      dirtyAt = localStorage.getItem(dirtyKey)
    } catch {
      continue
    }
    if (!dataRaw || !dirtyAt) continue
    const state = parseRecoveredPersistedState(dataRaw)
    if (!state) continue
    candidates.push({ tabId, dirtyAt, state })
  }
  candidates.sort((a, b) => dirtyTimestamp(b.dirtyAt) - dirtyTimestamp(a.dirtyAt))

  for (const candidate of candidates) {
    const sourceEntries: Array<[string, string]> = []
    const targetOriginals = new Map<string, string | null>()
    try {
      for (const baseKey of TAB_SCOPED_STATE_BASES) {
        // 快照只供人工兜底且体积最大，恢复时不复制；配额紧张时删掉它换取恢复空间。
        if (baseKey === 'property-manager-snapshot') continue
        const sourceKey = getTabScopedStorageKeyFor(baseKey, candidate.tabId)
        const targetKey = getTabScopedStorageKeyFor(baseKey, currentTabId)
        const value = localStorage.getItem(sourceKey)
        if (value !== null) sourceEntries.push([baseKey, value])
        targetOriginals.set(targetKey, localStorage.getItem(targetKey))
      }
    } catch {
      continue
    }

    const attemptCopy = (): boolean => {
      try {
        for (const [baseKey, value] of sourceEntries) {
          localStorage.setItem(getTabScopedStorageKeyFor(baseKey, currentTabId), value)
        }
        return true
      } catch {
        // 配额不足等写入失败：回滚本标签页的临时改动，保留源缓存等待下次机会
        for (const [targetKey, previous] of targetOriginals) {
          try {
            if (previous === null) localStorage.removeItem(targetKey)
            else localStorage.setItem(targetKey, previous)
          } catch { /* ignore */ }
        }
        return false
      }
    }

    if (!attemptCopy()) {
      // 快照是可丢弃的兜底副本，删掉它再试一次，优先保住真正的未同步业务数据。
      try {
        localStorage.removeItem(getTabScopedStorageKeyFor('property-manager-snapshot', candidate.tabId))
      } catch { /* ignore */ }
      if (!attemptCopy()) continue
    }

    try {
      for (const baseKey of TAB_SCOPED_STATE_BASES) {
        localStorage.removeItem(getTabScopedStorageKeyFor(baseKey, candidate.tabId))
      }
    } catch { /* 源键清理失败不影响已复制的新缓存 */ }
    clearTabCacheOwner(candidate.tabId)
    clearTabPresence(candidate.tabId)

    useStore.setState(candidate.state as any)
    setCachedDataOwner(userId, currentTabId)
    pushSyncLog(
      'account_cache_recovered',
      `已恢复同账号关闭标签页的未同步缓存（源标签 ${candidate.tabId.slice(0, 8)}）`,
    )
    return { sourceTabId: candidate.tabId, dirtyAt: candidate.dirtyAt }
  }
  return null
}

/** 每个标签页只在进入账号时执行一次归属检查；同标签页后续重试不再重复清内存。 */
function prepareAccountForCurrentTab(userId: string): { cacheWasTrusted: boolean; cleared: boolean } {
  if (_preparedAccountUserId === userId) {
    return { cacheWasTrusted: true, cleared: false }
  }
  const result = prepareAccountCacheForUser(userId)
  _preparedAccountUserId = userId
  return result
}

/**
 * H1：进入某个账号前确认本地业务缓存归属。
 * - 归属相同：保留缓存与 dirty，继续支持同账号未同步数据保护
 * - 同账号已关闭标签页遗留的未同步缓存：确认原页不活跃后迁移回本标签页
 * - 归属不同或旧版本没有归属标记：清空账号相关本地状态，绝不把旧缓存复制进新账号
 */
export function prepareAccountCacheForUser(userId: string): { cacheWasTrusted: boolean; cleared: boolean } {
  const ownership = getCacheOwnershipForTab(
    getCachedDataOwnerRecord(),
    userId,
    getCurrentTabId(),
  )
  if (ownership === 'trusted') {
    _tabCacheTrusted = true
    setTabCacheOwner(userId)
    return { cacheWasTrusted: true, cleared: false }
  }
  // 同账号但属于另一个标签页：绝不能信任本标签页内存里的旧账号/旧页面数据，
  // 只清本标签页作用域内的内存/dirty/回执/base；其它标签页使用各自 key，不受影响。
  if (ownership === 'other-tab') {
    _tabCacheTrusted = false
    clearInMemoryAccountState()
    clearTabScopedSyncState()
    const recovered = recoverOrphanedUnsyncedCache(userId)
    if (recovered) {
      _tabCacheTrusted = true
      setTabCacheOwner(userId)
      _skipNextSave = false
      _pending = false
      clearSaveRetry()
      clearLoadRetry()
      return { cacheWasTrusted: true, cleared: false }
    }
    setTabCacheOwner(userId)
    _skipNextSave = false
    _pending = false
    clearSaveRetry()
    clearLoadRetry()
    return { cacheWasTrusted: false, cleared: true }
  }
  // 旧版本无归属标记时可能是同账号唯一本地副本：先隔离备份，再清活动缓存。
  // 已知属于其它账号（foreign）时不保留副本，避免旧账号隐私数据继续留在本机。
  const legacyBackup = ownership === 'uninitialized'
    ? quarantineLegacyCachedData(userId)
    : null
  clearAccountScopedLocalState()
  const recovered = recoverOrphanedUnsyncedCache(userId)
  _tabCacheTrusted = !!recovered
  _skipNextSave = false
  _pending = false
  clearSaveRetry()
  clearLoadRetry()
  if (!recovered) {
    setCachedDataOwner(userId)
    setTabCacheOwner(userId)
  }
  const backupNote = legacyBackup?.hadData
    ? (legacyBackup.saved ? '，旧版本缓存已隔离备份' : '，旧版本缓存隔离备份失败')
    : ''
  pushSyncLog(
    'account_cache_reset',
    recovered
      ? `本地缓存归属校验失败（${ownership}），但已恢复同账号关闭标签页的未同步缓存`
      : `本地缓存归属校验失败（${ownership}），已清空活动缓存${backupNote}`,
  )
  return { cacheWasTrusted: false, cleared: true }
}

/**
 * 应用一份云端快照（全局唯一入口）。副作用（setState/清 dirty）只允许发生在这里。
 * - stale      = 已有更新代际开始，本次结果作废
 * - error      = 云端加载失败，不动任何数据，由调用方进入阻塞/重试状态
 * - empty      = 已确认云端无记录，不动任何数据
 * - kept-local = 本地 dirty 且云端仍是上次同步基线：只有本地改过，可安全 CAS 推送
 * - conflict   = 本地 dirty 且云端版本也变了：两端都改过，禁止自动整档覆盖
 * - applied    = 已用云端数据覆盖本地并清除 dirty
 */
export function applyCloudLoad(
  token: number,
  result: CloudDataResult,
  userId: string | null = null,
): CloudLoadOutcome {
  if (token !== _cloudApplyToken) return 'stale'
  if (userId && _cloudApplyUserId && userId !== _cloudApplyUserId) return 'stale'
  // 另一标签页已把共享归属切到其它账号：旧账号加载结果不得再回写归属或本地状态。
  if (userId) {
    const cachedOwner = getCachedDataOwner()
    if (cachedOwner && cachedOwner !== userId) return 'stale'
  }
  if (result.status === 'error') return 'error'
  if (userId) {
    if (!ensureCachedDataOwner(userId)) return 'stale'
    _cloudApplyUserId = userId
  }
  const cacheTrustedAtApply = _tabCacheTrusted
  const dirtyAt = getLocalDirtyAt()
  // 加载窗口内打上的 dirty 不代表本地有比云端更新的持久改动 → 忽略它，让云端覆盖（Layer 2）
  // 用本标签页内存修订号判断“加载期间是否刚改过”，不再依赖本机/服务器时钟可比性
  const dirtyStampedDuringLoad = getLocalDirtyRevision() > _cloudDirtyRevisionAtStart
  const hasDirty = cacheTrustedAtApply && !!dirtyAt && !dirtyStampedDuringLoad
  const cloudState = result.status === 'found'
    ? result
    : ({ status: 'empty' } as const)
  const matchesBase = userId ? cloudStateMatchesBase(getCloudBase(userId), cloudState) : false

  if (hasDirty && !matchesBase) {
    // 本地和云端都改过（或没有可用基线）：不能用最新云端版本给旧本地整档“背书”
    return 'conflict'
  }

  if (hasDirty && matchesBase) {
    // 云端仍停在本地修改所基于的版本：只有本地改过，可保留本地并用该基线版本 CAS 推送
    markCloudAuthoritative()
    setCloudVersion(result.status === 'found' ? result.updatedAt : null)
    return 'kept-local'
  }

  if (result.status === 'empty') {
    if (userId) setCloudBase(userId, { exists: false, version: null })
    setCloudVersion(null)
    // dirty/回执按标签页隔离；本标签页已采用云端口径，旧标记必须同步清掉。
    clearLocalDirty()
    clearAllLocalReceipts()
    _tabCacheTrusted = true
    return 'empty'
  }

  const normalized = normalizeCloudData(result.data)
  useStore.setState({
    properties: normalized.properties,
    rooms: normalized.rooms,
    tenants: normalized.tenants,
    bills: normalized.bills,
    landlordContracts: normalized.landlordContracts,
    profitRecords: normalized.profitRecords,
    trash: normalized.trash,
  } as any)
  // dirty/回执按标签页隔离；云端已覆盖本标签页内存，旧标记不能再残留。
  clearLocalDirty()
  clearAllLocalReceipts()
  _tabCacheTrusted = true
  markCloudAuthoritative()
  // 记住这份云端数据的版本：下次保存以它为 CAS 基准
  setCloudVersion(result.updatedAt)
  if (userId) setCloudBase(userId, { exists: true, version: result.updatedAt })
  return 'applied'
}

function clearSaveRetry() {
  if (_retryTimer) {
    clearTimeout(_retryTimer)
    _retryTimer = null
  }
}

/** store 每次变更后调用：立即保存（50ms 仅用于合并同一次操作内的连续写入，
 *  在线强制下不做长防抖——防止用户操作后快速关 App 导致改动永远留在本地） */
export function triggerCloudSave() {
  if (!_saveCallback) {
    pushSyncLog('save_dropped_nocallback', '保存回调未注册（Provider 未就绪），改动已留在本地待后续同步')
    return
  }
  if (_loading) {
    // 加载云端数据期间发生变更 → 标记，加载完成后自动重排一次
    pushSyncLog('save_deferred_loading', '加载中，保存已排队待加载完成后重排')
    _pending = true
    return
  }
  if (_skipNextSave) {
    _skipNextSave = false
    pushSyncLog('save_skipped_skipnext', '跳过本次自动保存（skipNextCloudSave 已设置，常见于登出/被踢/清空数据流程）')
    return
  }
  if (_saveTimer) clearTimeout(_saveTimer)
  _saveTimer = setTimeout(() => {
    _saveTimer = null
    // 防抖窗口内云端加载已开始（触发时 _loading 还是 false，定时器晚于加载置位才触发）→
    // 不得用（可能陈旧的）本地状态推云；排队到加载完成后由 loadNow 的 finally 重排（Layer 3）
    if (_loading) {
      pushSyncLog('save_deferred_loading', '加载中，保存已排队待加载完成后重排')
      _pending = true
      return
    }
    pushSyncLog('save_queued', '保存已排队（50ms防抖）')
    _saveCallback?.()
  }, 50)
}

export function CloudSyncProvider({ children }: { children: ReactNode }) {
  const { user, ready } = useAuth()
  const [status, setStatus] = useState<SyncStatus>('idle')
  const [lastError, setLastError] = useState<string | null>(null)
  const [gateBlocked, setGateBlocked] = useState<{ reason: string; details: string[] } | null>(null)
  const clearGateBlocked = useCallback(() => setGateBlocked(null), [])
  const saving = useRef(false)

  const doSave = useCallback(async (): Promise<boolean> => {
    // 守卫拆分（等价重构，2026-09-05）：原为合并条件，拆分以便同步日志区分跳过原因
    if (saving.current) {
      // 保存进行中被再次触发 → 标记，本次保存完成后自动重排（防止改动被静默丢弃）
      pushSyncLog('save_skipped_busy', '上一次保存尚未结束，本次改动已排队')
      _pending = true
      return false
    }
    if (!isSupabaseConfigured()) {
      pushSyncLog('save_skipped_notconfigured', 'Supabase 未配置')
      return false
    }
    if (!user) {
      pushSyncLog('save_skipped_nouser', '未登录，保存被跳过（改动留在本地）')
      // 「未登录」不是同步失败：清除 broken 标志，避免登录前失败（如首传失败）+登出后
      // 标志滞留，锁死下次登录后的业务编辑（2026-09-06 Oracle 二阶段复审 residual #1）
      clearSyncBroken()
      return false
    }
    const saveAccountUserId = user.id
    const saveGeneration = getAccountGeneration()
    const isSaveCurrent = () =>
      getActiveAccountUserId() === saveAccountUserId &&
      isAccountGenerationCurrent(saveAccountUserId, saveGeneration) &&
      getCachedDataOwner() === saveAccountUserId &&
      isCurrentTabCacheTrustedForUser(saveAccountUserId)
    if (!isSaveCurrent()) {
      pushSyncLog('save_skipped_stale_account', '账号会话已切换，忽略旧账号保存触发')
      return false
    }
    saving.current = true
    pushSyncLog('save_start', '开始保存')
    const releaseStaleSaveLock = () => {
      saving.current = false
      clearSaveWatchdog()
      if (_pending) {
        _pending = false
        if (getActiveAccountUserId()) triggerCloudSave()
      }
    }

    // ⏱️ 保险丝（2026-09-06 并发双写竞态修复）：保存整体超过 110s → 只做用户可见的失败上报
    // （红横幅 + broken 拦截 + 安排重试），⚠️ 不再复位 saving.current。
    // 旧逻辑复位会放行第二个保存并发：在途旧请求并没有死（只是慢），全档 upsert 后落者胜，
    // 慢一步的旧快照能把云端整档回退、覆盖新数据（9-05 事故同型风险）。
    // 现在所有网络请求都有 20s 硬超时（supabase.ts createTimeoutFetch），doSave 必然在
    // ~100s 内自行 settle，不存在永久卡死路径；超时期间新改动 dirty 打标 + _pending 排队，
    // 在途保存 settle 后由 finally 用最新状态重排——保存严格串行（single-flight）。
    const saveEpoch = ++_saveEpoch
    clearSaveWatchdog()
    _saveWatchdog = setTimeout(() => {
      if (saving.current && saveEpoch === _saveEpoch && isSaveCurrent()) {
        markSyncBroken()
        setStatus('error')
        setLastError('保存超时（110秒未完成），正在后台继续同步，期间的改动会自动重排保存')
        pushSyncLog('save_timeout', '保存超过110秒未完成，已上报（在途保存保持占位，完成后自动重排）')
        scheduleSaveRetry()
      }
    }, WATCHDOG_MS)

    // 🔒 设备锁：每次保存前检查 active_sessions，另一台设备登录则踢出
    try {
      const myToken = localStorage.getItem('device_session_token')
      if (myToken) {
        const sb = getSupabase()
        if (sb) {
          const { data, error } = await sb.from('active_sessions')
            .select('session_token')
            .eq('user_id', user.id)
            .maybeSingle()
          if (!isSaveCurrent()) {
            releaseStaleSaveLock()
            return false
          }
          if (!error && data && data.session_token !== myToken) {
            if (isDeviceLockWriteFailed()) {
              // B1: 本会话登录时锁写入失败 → 自己才是后登录者，抢回锁再继续保存
              const { error: upErr } = await sb.from('active_sessions')
                .upsert({ user_id: user.id, session_token: myToken })
              if (upErr) {
                console.warn('设备锁抢回失败（拒绝保存）:', upErr.message)
                pushSyncLog('device_lock_reclaim_fail', `抢回锁失败: ${upErr.message}`)
                saving.current = false
                clearSaveWatchdog()
                if (!isSaveCurrent()) {
                  if (_pending) {
                    _pending = false
                    if (getActiveAccountUserId()) triggerCloudSave()
                  }
                  return false
                }
                setStatus('error')
                setLastError('设备锁校验失败，10 秒后自动重试')
                scheduleSaveRetry()
                return false
              }
              setDeviceLockWriteFailed(false)
            } else {
              console.log('设备锁：检测到另一台设备登录，推送本地改动后退出')
              pushSyncLog('device_lock_mismatch_kick', '保存前验锁发现另一台设备，推送本地后踢出')
              // 诊断日志：保存前验锁发现不匹配，记录双端 token 指纹
              pushAuthDiag({
                reason: '设备锁不匹配（保存前检查）',
                localToken: myToken,
                dbToken: data.session_token,
              })
              // 最佳努力：把本次改动先推上云端（绕过设备锁、单次尝试），再踢出，避免丢操作。
              // A2（2026-09-06）：仅当本地确有「未同步」标记时才推送——无 dirty 说明本地所有改动
              // 均已成功入云（整文档快照），此时再推 = 把（可能已陈旧的）本地整文档盖掉云端新数据
              // （9-05 事故同型：陈旧设备无脑推云）。有 dirty 才推送，杜绝陈旧覆盖。
              if (getLocalDirtyAt()) {
                try {
                  const st = useStore.getState()
                  await saveCloudData({
                    properties: st.properties,
                    rooms: st.rooms,
                    tenants: st.tenants,
                    bills: st.bills,
                    landlordContracts: st.landlordContracts,
                    profitRecords: st.profitRecords,
                    trash: st.trash,
                  }, 1)
                } catch { /* 推送失败不阻断踢出流程 */ }
              } else {
                pushSyncLog('device_lock_kick_no_dirty', '本地无未同步数据，跳过推送直接踢出')
              }
              if (!isSaveCurrent()) {
                releaseStaleSaveLock()
                return false
              }
              window.dispatchEvent(new CustomEvent('device-kicked'))
              saving.current = false
              clearSaveWatchdog()
              return false
            }
          } else if (!error && !data) {
            // B2: 线上本用户行丢失/不存在 → 写回自己的锁（失败不阻断保存）
            const { error: upErr } = await sb.from('active_sessions')
              .upsert({ user_id: user.id, session_token: myToken })
            if (upErr) {
              console.warn('设备锁行恢复失败:', upErr.message)
              pushSyncLog('device_lock_b2_restore_attempt', `锁行恢复失败: ${upErr.message}`)
            } else {
              pushSyncLog('device_lock_b2_restore_attempt', '锁行不存在，已写回')
            }
          }
        }
      }
    } catch (e) {
      // active_sessions 查询失败不影响正常使用，但记录日志（含超时）
      pushSyncLog('device_lock_check_error', `设备锁检查异常: ${(e as Error)?.message || 'unknown'}`)
    }

    if (!isSaveCurrent()) {
      releaseStaleSaveLock()
      return false
    }

    // 走到这里 = 锁校验通过/未触发踢出。区分是否实际做了校验（myToken 缺失时未校验）
    if (localStorage.getItem('device_session_token')) {
      pushSyncLog('device_lock_ok', '锁校验通过')
    } else {
      pushSyncLog('device_lock_skipped_notoken', '无 device_session_token，跳过锁校验')
    }

    setStatus('syncing')
    setLastError(null)
    const t0 = Date.now()
    try {
      const state = useStore.getState()
      const ok = await saveCloudData({
        properties: state.properties,
        rooms: state.rooms,
        tenants: state.tenants,
        bills: state.bills,
        landlordContracts: state.landlordContracts,
        profitRecords: state.profitRecords,
        trash: state.trash,
      })
      const elapsed = Date.now() - t0
      if (!isSaveCurrent()) {
        pushSyncLog('save_stale_discarded', '账号会话已切换，旧账号保存结果不影响当前状态')
        return false
      }
      setStatus(ok ? 'synced' : 'error')
      if (!ok) {
        markSyncBroken()
        setLastError('保存失败，10 秒后自动重试')
        pushSyncLog('save_fail', `保存失败（${elapsed}ms），10秒后自动重试`)
        scheduleSaveRetry()
      } else {
        clearSyncBroken()
        clearSaveRetry()
        setLastSyncOkAt()
        // 保存成功 → 解除闸门横幅（本次数据已被云端接受，冲突已消除）
        setGateBlocked(null)
        // A1（2026-09-06）：保存成功即清除「未同步」标记——整文档快照已入云，
        // 标记语义=「存在未确认同步的本地改动」；继续保留会让陈旧设备冒充"比云端新"
        // （9-05 事故根因：旧语义保存成功也不清，陈旧标记永久有效）。
        // ⚠️ _pending 存在 = 本次快照之后又产生了新改动（busy 排队），本快照不含它，
        // 此时不清除，等 finally 已重排的下一轮保存成功后由该轮清除，避免新改动失去保护。
        if (!_pending) clearLocalDirty()
        // 删除 / 撤回收款回执同节奏清除：本快照的改动已入云，回执使命完成（2026-10-10）
        if (!_pending) clearAllLocalReceipts()
        pushSyncLog('save_ok', `保存成功（${elapsed}ms）`)
      }
      return ok
    } catch (e) {
      if (!isSaveCurrent()) {
        pushSyncLog('save_stale_discarded', '账号会话已切换，忽略旧账号保存异常')
        return false
      }
      const err = e as Error
      const elapsed = Date.now() - t0

      // ── 推送闸门拦截（2026-10-09）────────────────────────────────────────
      // 硬拦：不自动重试（重试只会再撞一次并刷屏），不改 broken 标记，
      // 保留 dirty 标记（本地确实还有未同步改动），只让 UI 显示专用横幅。
      if (e instanceof PushGateBlockedError) {
        setStatus('error')
        setGateBlocked({ reason: (e as PushGateBlockedError).message, details: (e as PushGateBlockedError).details })
        setLastError(null)
        pushSyncLog('save_fail', `推送闸门拦截（${elapsed}ms）：已阻止上传，未重试`)
        return false
      }

      // ── 版本冲突（CAS，2026-12-09）────────────────────────────────────────
      // 云端已被别的设备更新，本次不上传。与闸门同样：不自动重试（版本不会自己变回去），
      // 保留 dirty 和本机改动，只显示红横幅；「以云端为准」= 放弃本机改动重新加载。
      if (e instanceof CloudVersionConflictError) {
        setStatus('error')
        setGateBlocked({
          reason: (e as Error).message,
          details: ['本机改动仍保留在本地；点「以云端为准」会重新加载云端最新数据（放弃本机未上传的改动）。'],
        })
        setLastError(null)
        pushSyncLog('save_fail', `版本冲突（${elapsed}ms）：云端已被其他设备更新，未上传、未重试`)
        return false
      }

      markSyncBroken()
      setStatus('error')
      // AbortError = 20s 请求超时（supabase.ts createTimeoutFetch abort）→ 友好文案
      const isAbort = err?.name === 'AbortError' || /aborted/i.test(err?.message || '')
      setLastError(isAbort ? '请求超时（20秒无响应），正在自动重试' : (err?.message || '同步失败，10 秒后自动重试'))
      pushSyncLog('save_fail', `${isAbort ? '请求超时(20s)' : err?.message || '未知异常'}（${elapsed}ms）`)
      scheduleSaveRetry()
      return false
    } finally {
      // 代际校验（防御性保留）：复位前确认仍是本代保存。
      // 2026-09-06 起 watchdog 不再复位标志、watchdog 也不推进 epoch，正常路径下此校验恒成立；
      // 保留它是为了任何后续改动引入新代际时，旧保存晚到不得复位新一代的 saving.current。
      if (saveEpoch === _saveEpoch) {
        clearSaveWatchdog()
        saving.current = false
        // 保存期间有新改动被挡 → 立即重排一次（重新防抖后保存最新状态）
        if (_pending) {
          _pending = false
          if (getActiveAccountUserId()) triggerCloudSave()
        }
      }
    }
  }, [user])

  const saveNow = useCallback(() => doSave(), [doSave])

  const loadNow = useCallback(async (): Promise<boolean> => {
    if (!isSupabaseConfigured() || !user) return false
    const loadAccountUserId = user.id
    const loadGeneration = getAccountGeneration()
    if (!isAccountGenerationCurrent(loadAccountUserId, loadGeneration)) return false
    clearLoadRetry()
    setStatus('syncing')
    setLastError(null)
    pushSyncLog('load_start', '开始加载云端数据')
    // 提前置位：加载期间用户若编辑，triggerCloudSave 会被挡并标记 _pending，
    // 加载完成后统一重排一次保存（云端优先：以加载到的云端数据为准）
    // ⚠️ 设计意图（2026-09-03 用户确认，勿报 bug）：加载完成时用云端数据覆盖本地，
    // 加载瞬间用户刚做的修改会被冲掉——这是「云端为准」的预期行为，不是数据丢失 bug；
    // 重登/刷新后请以云端状态为准，加载完成（约 1-2 秒）后再操作
    _loading = true
    // ⏱️ 保险丝（同保存侧 2026-09-06 并发双写竞态修复）：加载超过 110s → 只上报，不复位 _loading。
    // 复位会让保存插在在途加载的空中：旧云快照随后落地时 setState 覆盖本地、误清 dirty，
    // 冲掉加载期间的用户改动。loadCloudData 内部请求都有 20s 超时，必然 settle；
    // 期间保存被 _loading 挡成 _pending，加载 settle 后由 finally 统一重排（云端为准 + dirty 保护不变）。
    const loadEpoch = ++_loadEpoch
    // 应用代际：发起请求前领取；登出时 resetCloudAuthoritative 会作废它
    const loadToken = beginCloudLoad(user.id)
    clearLoadWatchdog()
    _loadWatchdog = setTimeout(() => {
      if (_loading && loadEpoch === _loadEpoch) {
        setStatus('error')
        setLastError('加载超时（110秒未完成），正在后台继续加载，期间的改动会自动重排保存')
        pushSyncLog('load_timeout', '加载超过110秒未完成，已上报（在途加载保持占位，settle 后自动重排）')
      }
    }, WATCHDOG_MS)
    let loadOk = false
    try {
      const result = await loadCloudData()
      if (!isAccountGenerationCurrent(loadAccountUserId, loadGeneration)) {
        pushSyncLog('load_stale_discarded', '账号会话已切换，旧账号加载结果已丢弃')
        return false
      }
      // 统一应用入口（含代际丢弃 + dirty 保护 + 覆盖 + 清标记），副作用只发生在 applyCloudLoad 内
      const outcome = applyCloudLoad(loadToken, result, user.id)
      if (outcome === 'stale') {
        pushSyncLog('load_stale_discarded', '已有更新的云端应用代际开始，本次加载结果整体丢弃')
        return false
      }
      if (outcome === 'error') {
        const message = result.status === 'error' ? result.message : '云端数据加载失败，请检查网络后重试'
        markSyncBroken()
        setStatus('error')
        setLastError(message)
        pushSyncLog('load_fail', `加载失败: ${message}（10秒后自动重试）`)
        scheduleLoadRetry()
        return false
      }
      if (outcome === 'conflict') {
        setCloudVersion(null)
        markSyncBroken()
        setStatus('error')
        setGateBlocked({
          reason: '检测到本地和云端都有未合并修改，已阻止自动覆盖',
          details: [
            '本地修改仍保留在本机，可以先导出 Excel 留档。',
            '点「以云端为准」会放弃本机未上传改动并重新加载云端最新数据。',
          ],
        })
        setLastError(null)
        pushSyncLog('load_conflict', '本地 dirty 且云端版本已变化，禁止把旧本地快照当作最新版上传')
        return false
      }
      if (outcome === 'kept-local') {
        // ⚠️ 本地未同步数据保护（2026-09-03 数据丢失事故修复）：
        // dirty 比云端 updated_at 新 → 同步断链期间本地有未同步数据，禁止云端旧数据覆盖本地
        // （8-28 / 9-03 两次事故都是「云端旧数据覆盖本地新数据」导致操作丢失）
        //
        // ⚠️ 闸门基线（2026-10-10 修正）：必须取「云端数据经 normalizeCloudData 后的形态」，
        // 与 applied 分支同一口径（归一化会做合法清理，直接拿云端原文当基线会自我误拦）。
        // 此前这里取的是**本地状态**（= 即将被推送的数据本身）：那等于在该分支把闸门关掉——
        // 「陈旧设备 + dirty 比云端新」会把旧数据整档推上云（2026-10-09 事故同型通道，
        // 2026-10-10 审阅确认）。合法的新数据（云端记录的严格超集）不会被拦：规则①②③均不命中。
        if (result.status === 'found') setCloudSummaryFromCloud(result.data)
        else setCloudSummary(emptyCloudData())
        const dirtyAt = getLocalDirtyAt()
        const cloudUpdatedAt = result.status === 'found' ? result.updatedAt : null
        console.warn('[loadNow] 本地有比云端新的未同步数据，保留本地并自动同步（跳过云端覆盖）:', { dirtyAt, cloudUpdatedAt })
        clearSyncBroken()
        clearLoadRetry()
        setStatus('syncing')
        setLastError('检测到本地有比云端新的未同步数据，已保留本地数据并自动重新同步')
        pushSyncLog('load_dirty_keep', `本地有未同步数据（本地=${dirtyAt} 云端=${cloudUpdatedAt}），保留本地并自动推云`)
        window.dispatchEvent(new CustomEvent('local-newer-than-cloud'))
        // 把本地推上云（_loading=true 期间 triggerCloudSave 会被挡 → 标记 _pending → finally 重排保存）
        triggerCloudSave()
        loadOk = true
        return true
      }
      if (outcome === 'applied') {
        // 本地已被云端替换 → 以「归一化后实际入 store 的数据」作为闸门基线
        // （不能直接用云端原文：归一化可能合法地少几条，会导致随后推送被误拦）
        const st = useStore.getState()
        setCloudSummary(st)
        clearSyncBroken()
        clearLoadRetry()
        setStatus('synced')
        setLastError(null)
        pushSyncLog('load_cloud_overwrite', '云端数据覆盖本地完成')
        loadOk = true
        return true
      }
      // 'empty'：已确认云端没有记录。云端为唯一权威，清掉可能残留的本地业务缓存；
      // 只有“基线也是空 + 本地 dirty”的情况会走上面的 kept-local 安全首次上传。
      setCloudSummary(emptyCloudData())
      clearSyncBroken()
      clearLoadRetry()
      clearInMemoryBusinessState()
      markCloudAuthoritative()
      setStatus('synced')
      setLastError(null)
      pushSyncLog('load_empty', '云端无记录，本地业务缓存已清空')
      loadOk = true
      return true
    } catch (e) {
      if (!isAccountGenerationCurrent(loadAccountUserId, loadGeneration)) {
        pushSyncLog('load_stale_discarded', '账号会话已切换，忽略旧账号加载异常')
        return false
      }
      markSyncBroken()
      setStatus('error')
      setLastError((e as Error).message || '云端数据加载失败，请检查网络后重试')
      pushSyncLog('load_fail', `加载失败: ${(e as Error)?.message || 'unknown'}`)
      scheduleLoadRetry()
      return false
    } finally {
      // 代际校验：仅当没有新一代加载开始时才复位（防旧 load 晚到污染新 load 状态）
      if (loadEpoch === _loadEpoch) {
        clearLoadWatchdog()
        _loading = false
        // 加载期间有被挡的变更 → 重排一次保存
        if (_pending) {
          _pending = false
          if (loadOk && isAccountGenerationCurrent(loadAccountUserId, loadGeneration)) triggerCloudSave()
          else pushSyncLog('load_pending_not_saved', '加载失败，排队中的保存未执行（已保留本地 dirty 标记）')
        }
      }
    }
  }, [user])

  // 注册全局保存回调（store 每次变更都会调用 triggerCloudSave → doSave）
  useEffect(() => {
    _saveCallback = doSave
    _loadCallback = () => { void loadNow() }
    return () => {
      _saveCallback = null
      _loadCallback = null
      clearLoadRetry()
    }
  }, [doSave, loadNow])

  // H1：用户变化时在首帧绘制前推进账号代际、作废旧请求，并完成缓存归属检查。
  useLayoutEffect(() => {
    const nextUserId = user?.id ?? null
    const previousUserId = getActiveAccountUserId()
    const accountChanged = previousUserId !== nextUserId
    if (accountChanged) {
      activateAccountSession(nextUserId)
      resetCloudAuthoritative()
      clearCloudSummary()
      setGateBlocked(null)
      _preparedAccountUserId = null
      _pending = false
      _skipNextSave = false
      clearSaveRetry()
    }
    if (!nextUserId) {
      _tabCacheTrusted = false
      return
    }
    if (accountChanged) prepareAccountForCurrentTab(nextUserId)
  }, [user])

  // 其它标签页切换账号时：本页立刻刷新到新会话，旧账号内存数据不能继续写入共享缓存。
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== ACCOUNT_CACHE_OWNER_KEY) return
      const ownerUserId = getCachedDataOwner()
      const activeUserId = getActiveAccountUserId()
      if (ownerUserId && activeUserId && (
        ownerUserId !== activeUserId ||
        !isCurrentTabCacheTrustedForUser(activeUserId)
      )) {
        window.location.reload()
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  // 启动时无条件拉取云端数据（在线强制：云端为唯一权威，本地只是缓存）
  useEffect(() => {
    if (!user) return
    if (!isSupabaseConfigured() || !ready) return
    void loadNow()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, user])

  return (
    <CloudSyncContext.Provider value={{ status, lastError, gateBlocked, clearGateBlocked, saveNow, loadNow }}>
      {children}
    </CloudSyncContext.Provider>
  )
}

export function useCloudSync() {
  return useContext(CloudSyncContext)
}
