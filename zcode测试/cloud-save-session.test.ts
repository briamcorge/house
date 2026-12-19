import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => {
  const storage = new Map<string, string>()
  const localStorageStub = {
    getItem: (key: string) => (storage.has(key) ? storage.get(key)! : null),
    setItem: (key: string, value: string) => { storage.set(key, String(value)) },
    removeItem: (key: string) => { storage.delete(key) },
    clear: () => storage.clear(),
    key: (index: number) => Array.from(storage.keys())[index] ?? null,
    get length() { return storage.size },
  }
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      value: localStorageStub,
      configurable: true,
      writable: true,
    })
  } catch { /* ignore */ }
  return {
    storage,
    makeClient: (() => ({})) as () => any,
  }
})

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => hoisted.makeClient(),
}))

const V2 = '2026-12-19T12:00:00.000000+00:00'

function data(marker: string) {
  return {
    properties: [{ id: marker, address: marker, createdAt: '2026-01-01T00:00:00.000Z' }],
    rooms: [],
    tenants: [],
    bills: [],
    landlordContracts: [],
    profitRecords: [],
    trash: [],
  }
}

function userDataClient(options: {
  currentUser: () => { id: string }
  onGetUser?: () => Promise<any>
  onInsert?: (payload: any) => Promise<any>
  onVerify?: () => void
}) {
  return {
    auth: {
      getUser: options.onGetUser || (async () => ({ data: { user: options.currentUser() }, error: null })),
    },
    from: () => ({
      insert: (payload: any) => ({
        select: async () => {
          if (options.onInsert) return options.onInsert(payload)
          return { data: [{ updated_at: V2 }], error: null }
        },
      }),
      update: () => ({
        eq() { return this },
        select: async () => ({ data: [{ updated_at: V2 }], error: null }),
      }),
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
          single: async () => {
            options.onVerify?.()
            return { data: { data: data('cloud'), updated_at: V2 }, error: null }
          },
        }),
      }),
    }),
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key')
  hoisted.storage.clear()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('H1 保存队列账号会话', () => {
  it('排队前属于旧账号的保存，轮到执行时即使已登录新账号也必须放弃', async () => {
    let currentUser = { id: 'user-a' }
    let releaseFirst: ((value: any) => void) | null = null
    let getUserCalls = 0
    const inserts: any[] = []

    hoisted.makeClient = () => userDataClient({
      currentUser: () => currentUser,
      onGetUser: () => {
        getUserCalls += 1
        if (getUserCalls === 1) {
          return new Promise((resolve) => { releaseFirst = resolve })
        }
        return Promise.resolve({ data: { user: currentUser }, error: null })
      },
      onInsert: async (payload) => {
        inserts.push(payload)
        return { data: [{ updated_at: V2 }], error: null }
      },
    })

    const account = await import('../src/lib/account-cache')
    const supabase = await import('../src/lib/supabase')
    account.activateAccountSession('user-a')
    account.setCachedDataOwner('user-a')

    const first = supabase.saveCloudData(data('blocking-a'), 1, { skipPushGate: true })
    await Promise.resolve()
    const queuedOldAccount = supabase.saveCloudData(data('stale-a'), 1, { skipPushGate: true })

    account.activateAccountSession(null)
    account.activateAccountSession('user-b')
    account.setCachedDataOwner('user-b')
    currentUser = { id: 'user-b' }
    releaseFirst?.({ data: { user: { id: 'user-a' } }, error: null })

    const results = await Promise.all([first, queuedOldAccount])
    expect(results).toEqual([false, false])
    expect(inserts).toHaveLength(0)
  })

  it('写入等待期间共享归属被另一标签页切走后，旧请求不得再回写 owner/版本/摘要', async () => {
    let resolveInsert: ((value: any) => void) | null = null
    let markInsertStarted: (() => void) | null = null
    const insertStarted = new Promise<void>((resolve) => { markInsertStarted = resolve })
    let verifyCalls = 0

    hoisted.makeClient = () => userDataClient({
      currentUser: () => ({ id: 'user-a' }),
      onInsert: (payload) => {
        void payload
        markInsertStarted?.()
        return new Promise((resolve) => { resolveInsert = resolve })
      },
      onVerify: () => { verifyCalls += 1 },
    })

    const account = await import('../src/lib/account-cache')
    const supabase = await import('../src/lib/supabase')
    const cloudBase = await import('../src/lib/cloud-base')
    account.activateAccountSession('user-a')
    account.setCachedDataOwner('user-a')

    const saving = supabase.saveCloudData(data('a-data'), 1, { skipPushGate: true })
    await insertStarted
    account.setCachedDataOwner('user-b')
    resolveInsert?.({ data: [{ updated_at: V2 }], error: null })

    expect(await saving).toBe(false)
    expect(verifyCalls).toBe(0)
    expect(account.getCachedDataOwner()).toBe('user-b')
    expect(cloudBase.getCloudBase('user-a')).toBeNull()
  })

  it('当前标签页缓存归属已被迁移到新标签页后，旧页面保存直接放弃且不写云端', async () => {
    const inserts: any[] = []
    hoisted.makeClient = () => userDataClient({
      currentUser: () => ({ id: 'user-a' }),
      onInsert: async (payload) => {
        inserts.push(payload)
        return { data: [{ updated_at: V2 }], error: null }
      },
    })

    const account = await import('../src/lib/account-cache')
    const supabase = await import('../src/lib/supabase')
    account.activateAccountSession('user-a')
    // 模拟同账号另一个标签页已经接管了当前账号的全局归属，本标签页自己的 owner 已不存在。
    account.setCachedDataOwner('user-a', 'new-owner-tab')
    account.clearTabCacheOwner()

    const result = await supabase.saveCloudData(data('stale-old-tab'), 1, { skipPushGate: true })

    expect(result).toBe(false)
    expect(inserts).toHaveLength(0)
  })
})
