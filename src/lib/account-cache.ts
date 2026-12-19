// 本地业务缓存归属（H1 跨账号串号防护）
// 业务缓存 property-manager-data 是固定 key；若不知道它属于哪个 user_id，
// 切换账号后就不能把旧缓存当作“首次使用数据”上传。

export const ACCOUNT_CACHE_OWNER_KEY = 'property-manager-cache-owner'
export const ACCOUNT_TAB_ID_KEY = 'property-manager-tab-id'
export const TAB_CACHE_OWNER_PREFIX = 'property-manager-tab-owner:'
export const TAB_PRESENCE_PREFIX = 'property-manager-tab-presence:'
export const LEGACY_CACHE_QUARANTINE_PREFIX = 'property-manager-legacy-quarantine:'
export const TAB_PRESENCE_TTL_MS = 2 * 60 * 1000

// 按标签页隔离的状态前缀。跨重启恢复同账号未同步缓存时需要整组复制/清理。
export const TAB_SCOPED_STATE_BASES = [
  'property-manager-data',
  'property-manager-dirty-at',
  'property-manager-deleted-ids',
  'property-manager-unpaid-ids',
  'property-manager-snapshot',
  'property-manager-cloud-base',
] as const

const LEGACY_BACKUP_KEYS = [
  'property-manager-data',
  'property-manager-dirty-at',
  'property-manager-deleted-ids',
  'property-manager-unpaid-ids',
  'property-manager-snapshot',
] as const

const NON_BUSINESS_LOG_KEYS = [
  'property-manager-operation-log-v1',
  'bug_report_queue_v1',
  'bug_action_log_v1',
  'auth_diag_log',
  'sync_log',
  'sync_log_last_ok',
] as const

export type CacheOwnership = 'trusted' | 'uninitialized' | 'foreign' | 'other-tab'

export interface CacheOwnerRecord {
  userId: string
  tabId: string
}

let memoryTabId: string | null = null
let memoryPageId: string | null = null
let lastPresenceTouchAt = 0
let presenceHooksInstalled = false
let presenceTimer: ReturnType<typeof setInterval> | null = null

function createTabId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch { /* fall through */ }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

function getPageId(): string {
  if (memoryPageId) return memoryPageId
  memoryPageId = createTabId()
  return memoryPageId
}

function isNativeSingleWebView(): boolean {
  try {
    const cap = (globalThis as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
    return !!cap && typeof cap.isNativePlatform === 'function' && !!cap.isNativePlatform()
  } catch {
    return false
  }
}

function getNavigationType(): string {
  try {
    if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
      const entries = performance.getEntriesByType('navigation') as Array<{ type?: string }>
      const type = entries?.[0]?.type
      if (typeof type === 'string') return type
    }
  } catch { /* ignore */ }
  return ''
}

function getPresenceKey(tabId: string): string {
  return `${TAB_PRESENCE_PREFIX}${tabId}`
}

function readTabPresence(tabId: string): { pageId: string; seenAt: number } | null {
  try {
    const raw = localStorage.getItem(getPresenceKey(tabId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as { pageId?: unknown; seenAt?: unknown }
    const pageId = typeof parsed?.pageId === 'string' ? parsed.pageId : ''
    const seenAt = Number(parsed?.seenAt)
    if (!pageId || !Number.isFinite(seenAt)) return null
    return { pageId, seenAt }
  } catch {
    return null
  }
}

function writeOwnPresence(tabId: string): void {
  try {
    const now = Date.now()
    localStorage.setItem(getPresenceKey(tabId), JSON.stringify({ pageId: getPageId(), seenAt: now }))
    lastPresenceTouchAt = now
  } catch { /* ignore */ }
}

function touchCurrentTabPresence(force = false): void {
  if (!memoryTabId) return
  const now = Date.now()
  if (!force && now - lastPresenceTouchAt < 30000) return
  writeOwnPresence(memoryTabId)
}

function removeOwnTabPresence(): void {
  if (!memoryTabId) return
  try {
    const current = readTabPresence(memoryTabId)
    if (current?.pageId === getPageId()) localStorage.removeItem(getPresenceKey(memoryTabId))
  } catch { /* ignore */ }
}

function installPresenceHooks(): void {
  if (presenceHooksInstalled) return
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  presenceHooksInstalled = true
  const refresh = () => touchCurrentTabPresence(true)
  try {
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', refresh)
    window.addEventListener('pagehide', removeOwnTabPresence)
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') refresh()
      })
    }
    // 浏览器后台每 30 秒续一次活跃租约；无 document 的测试环境不启动定时器。
    if (typeof document !== 'undefined') {
      presenceTimer = setInterval(() => touchCurrentTabPresence(true), 30000)
      ;(presenceTimer as unknown as { unref?: () => void })?.unref?.()
    }
  } catch { /* ignore */ }
}

/** 每个浏览器标签页一个稳定 ID（sessionStorage 同标签页刷新保留，新标签页全新）。 */
export function getCurrentTabId(): string {
  if (memoryTabId) {
    touchCurrentTabPresence()
    return memoryTabId
  }
  try {
    const existing = sessionStorage.getItem(ACCOUNT_TAB_ID_KEY)?.trim()
    if (existing) {
      const presence = readTabPresence(existing)
      const navigationType = getNavigationType()
      const samePageReload = navigationType === 'reload' || navigationType === 'back_forward'
      const presenceAge = presence ? Date.now() - presence.seenAt : Number.POSITIVE_INFINITY
      const activeInAnotherPage = !isNativeSingleWebView() && !!presence && presence.pageId !== getPageId()
        && presenceAge >= 0 && presenceAge < TAB_PRESENCE_TTL_MS
      if (activeInAnotherPage && !samePageReload) {
        // “复制标签页”会连同 sessionStorage 一起复制；源标签仍活跃时换新 ID，
        // 否则两个页面会共用同一份 tab 缓存/dirty 并互相覆盖。
        const fresh = createTabId()
        sessionStorage.setItem(ACCOUNT_TAB_ID_KEY, fresh)
        memoryTabId = fresh
      } else {
        memoryTabId = existing
      }
      writeOwnPresence(memoryTabId)
      installPresenceHooks()
      return memoryTabId
    }
    const fresh = createTabId()
    sessionStorage.setItem(ACCOUNT_TAB_ID_KEY, fresh)
    memoryTabId = fresh
    writeOwnPresence(fresh)
    installPresenceHooks()
    return fresh
  } catch {
    memoryTabId = createTabId()
    return memoryTabId
  }
}

/** 把会随本地数据变化的状态按标签页隔离，避免同账号多标签页互相覆盖 dirty/回执/持久化缓存。 */
export function getTabScopedStorageKeyFor(baseKey: string, tabId: string): string {
  return `${baseKey}:${tabId}`
}

export function getTabScopedStorageKey(baseKey: string): string {
  touchCurrentTabPresence()
  return getTabScopedStorageKeyFor(baseKey, getCurrentTabId())
}

export function isTabPresenceActive(tabId: string, now = Date.now()): boolean {
  // Android/iOS 只有一个 WebView；进程被杀后旧 presence 可能来不及执行 pagehide，
  // 若仍按活跃处理，重启后会误判“另一个标签页还在”并跳过未同步缓存恢复。
  if (isNativeSingleWebView()) return false
  const presence = readTabPresence(tabId)
  if (!presence) return false
  const age = now - presence.seenAt
  return presence.pageId !== getPageId() && age >= 0 && age < TAB_PRESENCE_TTL_MS
}

export function clearTabPresence(tabId: string): void {
  try { localStorage.removeItem(getPresenceKey(tabId)) } catch { /* ignore */ }
}

export function getCachedDataOwnerRecord(): CacheOwnerRecord | null {
  try {
    const raw = localStorage.getItem(ACCOUNT_CACHE_OWNER_KEY)?.trim()
    if (!raw) return null
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as Partial<CacheOwnerRecord>
      const userId = typeof parsed.userId === 'string' ? parsed.userId.trim() : ''
      const tabId = typeof parsed.tabId === 'string' ? parsed.tabId.trim() : ''
      if (userId) return { userId, tabId }
      return null
    }
    // 兼容上一版纯 userId 格式：userId 可读但 tabId 未知，按其它标签页/不可信处理
    return { userId: raw, tabId: '' }
  } catch {
    return null
  }
}

export function getCachedDataOwner(): string | null {
  return getCachedDataOwnerRecord()?.userId || null
}

export function setCachedDataOwner(userId: string, tabId: string = getCurrentTabId()): void {
  try {
    const clean = userId.trim()
    if (clean) {
      localStorage.setItem(ACCOUNT_CACHE_OWNER_KEY, JSON.stringify({ userId: clean, tabId }))
      localStorage.setItem(`${TAB_CACHE_OWNER_PREFIX}${tabId}`, clean)
    }
  } catch {
    // localStorage 不可用时，后续同步会因归属无法确认而拒绝上传，属于安全降级
  }
}

export function clearCachedDataOwner(): void {
  try {
    localStorage.removeItem(ACCOUNT_CACHE_OWNER_KEY)
    localStorage.removeItem(`${TAB_CACHE_OWNER_PREFIX}${getCurrentTabId()}`)
  } catch { /* ignore */ }
}

/**
 * 每个标签页自己的缓存归属（仅本标签页读写）。
 * 全局 owner 只记录最近切换账号的标签页；同账号第二个标签页刷新后靠这里确认
 * 自己那份按标签页隔离的缓存仍属于当前账号，避免误清尚未上传的修改。
 */
export function getTabCacheOwner(tabId: string = getCurrentTabId()): string | null {
  try {
    return localStorage.getItem(`${TAB_CACHE_OWNER_PREFIX}${tabId}`)?.trim() || null
  } catch {
    return null
  }
}

export function setTabCacheOwner(userId: string, tabId: string = getCurrentTabId()): void {
  try {
    const clean = userId.trim()
    if (clean) localStorage.setItem(`${TAB_CACHE_OWNER_PREFIX}${tabId}`, clean)
  } catch { /* 无法记录时，下次进入会按不可信缓存清空，属于安全降级 */ }
}

export function clearTabCacheOwner(tabId: string = getCurrentTabId()): void {
  try { localStorage.removeItem(`${TAB_CACHE_OWNER_PREFIX}${tabId}`) } catch { /* ignore */ }
}

/** 列出所有已绑定到 userId 的标签页缓存记录（用于恢复同账号关闭标签页遗留的未同步缓存）。 */
export function listTabCacheOwners(userId: string): string[] {
  const result: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key || !key.startsWith(TAB_CACHE_OWNER_PREFIX)) continue
      if (localStorage.getItem(key)?.trim() !== userId) continue
      const tabId = key.slice(TAB_CACHE_OWNER_PREFIX.length)
      if (tabId) result.push(tabId)
    }
  } catch { /* ignore */ }
  return result
}

/**
 * 在云加载/保存成功时补齐当前标签页归属。
 * 绝不覆盖其它账号已经建立的归属；同账号其它标签页的全局记录保持最近的活跃值。
 */
export function ensureCachedDataOwner(userId: string): boolean {
  const record = getCachedDataOwnerRecord()
  const clean = userId.trim()
  if (!clean) return false
  const tabId = getCurrentTabId()
  const tabOwner = getTabCacheOwner(tabId)
  if (tabOwner && tabOwner !== clean) return false
  if (!record) {
    setCachedDataOwner(clean, tabId)
    return true
  }
  if (record.userId !== clean) return false
  if (!record.tabId || record.tabId === tabId) {
    setCachedDataOwner(clean, tabId)
    return true
  }
  // 全局归属是同账号另一个标签页：只登记本标签页，保留活跃标签页指针
  try {
    localStorage.setItem(`${TAB_CACHE_OWNER_PREFIX}${tabId}`, clean)
    return true
  } catch {
    return false
  }
}

/** 当前本地业务缓存是否可归到 userId 名下。旧版本没有归属标记时保守视为不可信。 */
export function getCacheOwnership(owner: string | null, userId: string): CacheOwnership {
  if (!owner) return 'uninitialized'
  return owner === userId ? 'trusted' : 'foreign'
}

export function shouldResetAccountCache(owner: string | null, userId: string): boolean {
  return getCacheOwnership(owner, userId) !== 'trusted'
}

/**
 * 带标签页维度的归属校验：
 * - 全局归属是其它账号 → foreign（必须清空）
 * - 本标签页写过同一账号，或本标签页自己的归属也是该账号 → trusted
 * - 同账号但本标签页从未属于该账号（常见于另一标签页刚切换账号）→ other-tab（清空本页缓存后重载）
 */
export function getCacheOwnershipForTab(
  record: CacheOwnerRecord | null,
  userId: string,
  tabId: string,
  tabOwner: string | null = getTabCacheOwner(tabId),
): CacheOwnership {
  if (record && record.userId !== userId) return 'foreign'
  if (tabOwner) return tabOwner === userId ? 'trusted' : 'foreign'
  if (!record) return 'uninitialized'
  if (!record.tabId) return 'uninitialized'
  if (record.tabId === tabId) return 'trusted'
  return 'other-tab'
}

/** 当前标签页是否已被明确绑定到 userId（用于保存/写入前拦截归属已被迁移走的旧标签页）。 */
export function isCurrentTabCacheTrustedForUser(userId: string): boolean {
  const tabId = getCurrentTabId()
  const record = getCachedDataOwnerRecord()
  // 另一标签页已把共享归属切到其它账号时，本页即使还留着自己的旧记录也必须立即停写。
  if (record && record.userId !== userId) return false
  const tabOwner = getTabCacheOwner(tabId)
  if (tabOwner) return tabOwner === userId
  return !!record && record.userId === userId && record.tabId === tabId
}

// ── 当前标签页账号代际（H1 异步保存隔离）──
let activeAccountUserId: string | null = null
let accountGeneration = 0

/** 账号变化（含 A→null→A）都会推进代际，旧账号的在途异步结果随之失效。 */
export function activateAccountSession(userId: string | null): number {
  if (activeAccountUserId !== userId) {
    activeAccountUserId = userId
    accountGeneration += 1
  }
  return accountGeneration
}

export function getActiveAccountUserId(): string | null { return activeAccountUserId }
export function getAccountGeneration(): number { return accountGeneration }

export function isAccountGenerationCurrent(userId: string, generation: number): boolean {
  return activeAccountUserId === userId && accountGeneration === generation
}

export function getLegacyCacheQuarantineKey(userId: string): string {
  return `${LEGACY_CACHE_QUARANTINE_PREFIX}${userId}`
}

/**
 * 旧版本没有缓存归属标记。升级时先把旧业务缓存/dirty/回执/快照隔离备份，
 * 再清空当前业务缓存，防止误把其它账号数据上传，也避免唯一本地副本无备份丢失。
 * 隔离备份不会自动加载、不会上传云端。
 */
export function quarantineLegacyCachedData(userId: string): { saved: boolean; key: string; hadData: boolean } {
  const key = getLegacyCacheQuarantineKey(userId)
  try {
    const entries: Record<string, string> = {}
    const backupKeys = new Set<string>([
      ...LEGACY_BACKUP_KEYS,
      ...LEGACY_BACKUP_KEYS.map((itemKey) => getTabScopedStorageKey(itemKey)),
    ])
    for (const itemKey of backupKeys) {
      const value = localStorage.getItem(itemKey)
      if (value !== null) entries[itemKey] = value
    }
    if (Object.keys(entries).length === 0) return { saved: false, key, hadData: false }

    const write = (payloadEntries: Record<string, string>) => {
      localStorage.setItem(key, JSON.stringify({
        savedAt: new Date().toISOString(),
        userId,
        entries: payloadEntries,
      }))
    }

    // 配额紧张时先去掉重复的本地快照，再清理可丢弃的本机诊断日志后重试；
    // 业务缓存/dirty/回执始终保留在隔离备份里。
    const snapshotKey = Object.keys(entries).find((itemKey) => itemKey.startsWith('property-manager-snapshot'))
    const withoutSnapshot = { ...entries }
    if (snapshotKey) delete withoutSnapshot[snapshotKey]
    const attempts: Record<string, string>[] = [entries]
    if (snapshotKey && entries[snapshotKey]) attempts.push(withoutSnapshot)
    for (const attempt of attempts) {
      try {
        write(attempt)
        return { saved: true, key, hadData: true }
      } catch { /* try next, smaller payload */ }
    }
    for (const logKey of NON_BUSINESS_LOG_KEYS) {
      try { localStorage.removeItem(logKey) } catch { /* ignore */ }
    }
    try {
      write(withoutSnapshot)
      return { saved: true, key, hadData: true }
    } catch {
      return { saved: false, key, hadData: true }
    }
  } catch {
    return { saved: false, key, hadData: false }
  }
}
