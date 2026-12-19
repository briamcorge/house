import { describe, it, expect, vi } from 'vitest'

// ⚠️ 必须在模块加载前装好 localStorage 桩（同 push-gate-deletions.test.ts）
vi.hoisted(() => {
  const m = new Map<string, string>()
  const stub = {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, String(v)) },
    removeItem: (k: string) => { m.delete(k) },
    clear: () => m.clear(),
    key: (i: number) => Array.from(m.keys())[i] ?? null,
    get length() { return m.size },
  }
  try {
    Object.defineProperty(globalThis, 'localStorage', { value: stub, configurable: true, writable: true })
  } catch {
    try { (globalThis as any).localStorage = stub } catch { /* ignore */ }
  }
})

import { writeUserData } from '../src/lib/supabase'

// ============================================================================
// 云端写入 CAS（2026-12-09）
//
// 背景：写入原本是整档 upsert（后落库者胜），陈旧设备能把新数据覆盖掉（10-09 事故同型）。
// 现在已知云端版本时改走「带 updated_at 条件的 update」：0 行 = 版本已变 = 拒绝覆盖。
// 未知版本只允许 insert 创建缺失行；若行已存在（唯一键冲突）则报冲突，绝不无条件覆盖。
// 机制已在真实后端验证：正确版本 → 1 行；旧版本 → 0 行。
// ============================================================================

const DATA: any = {
  properties: [], rooms: [], tenants: [], bills: [],
  landlordContracts: [], profitRecords: [], trash: [],
}
const V1 = '2026-12-09T05:51:00.204525+00:00'
const V2 = '2026-12-09T05:57:38.802007+00:00'

/** 极简 supabase client 桩：记录调用顺序，按需返回结果 */
function stubSb(behave: { rows?: any[]; updateError?: any; insertRows?: any[]; insertError?: any }) {
  const calls: any[] = []
  const chain: any = {
    eq(col: string, val: any) { calls.push(['eq', col, val]); return chain },
    select(col: string) {
      calls.push(['select', col])
      return Promise.resolve({ data: behave.rows ?? [], error: behave.updateError ?? null })
    },
  }
  return {
    calls,
    from(table: string) {
      calls.push(['from', table])
      return {
        update(payload: any) { calls.push(['update', payload]); return chain },
        upsert(payload: any, opts: any) {
          calls.push(['upsert', payload, opts])
          return Promise.resolve({ data: null, error: behave.insertError ?? null })
        },
        insert(payload: any) {
          calls.push(['insert', payload])
          return {
            select(col: string) {
              calls.push(['select', col])
              return Promise.resolve({
                data: behave.insertError ? null : (behave.insertRows ?? []),
                error: behave.insertError ?? null,
              })
            },
          }
        },
      }
    },
  }
}

describe('CAS：已知版本 → 带版本条件更新', () => {
  it('版本未变（返回 1 行）→ 写入成功，并带回新版本', async () => {
    const sb = stubSb({ rows: [{ updated_at: V2 }] })
    const r = await writeUserData(sb, 'u-1', DATA, 'device-1', V1)
    expect(r).toEqual({ status: 'ok', updatedAt: V2 })
    // 条件必须真的用上（user_id + updated_at 两个过滤）
    expect(sb.calls).toContainEqual(['eq', 'user_id', 'u-1'])
    expect(sb.calls).toContainEqual(['eq', 'updated_at', V1])
    expect(sb.calls.some(c => c[0] === 'upsert')).toBe(false)
  })

  it('版本已变（返回 0 行）→ 冲突，不写、不抛（由调用方抛 CloudVersionConflictError）', async () => {
    const sb = stubSb({ rows: [] })
    const r = await writeUserData(sb, 'u-1', DATA, null, V1)
    expect(r).toEqual({ status: 'conflict' })
  })

  it('请求报错 → error（保持原来的「失败可重试」语义）', async () => {
    const sb = stubSb({ updateError: { message: 'network' } })
    const r = await writeUserData(sb, 'u-1', DATA, null, V1)
    expect(r.status).toBe('error')
  })
})

describe('CAS：未知版本 → 仅 insert（H2 禁止无条件整档覆盖）', () => {
  it('无版本时走 insert，不调用 upsert/update，并带回服务端版本', async () => {
    const sb = stubSb({ insertRows: [{ updated_at: V2 }] })
    const r = await writeUserData(sb, 'u-1', DATA, 'device-1', null)
    expect(r).toEqual({ status: 'ok', updatedAt: V2 })
    expect(sb.calls).toContainEqual(['from', 'user_data'])
    expect(sb.calls.some(c => c[0] === 'insert')).toBe(true)
    expect(sb.calls.some(c => c[0] === 'upsert')).toBe(false)
    expect(sb.calls.some(c => c[0] === 'update')).toBe(false)
  })

  it('行已存在（23505）→ conflict，不能覆盖云端', async () => {
    const sb = stubSb({ insertError: { code: '23505', message: 'duplicate key' } })
    const r = await writeUserData(sb, 'u-1', DATA, null, null)
    expect(r).toEqual({ status: 'conflict' })
  })

  it('insert 其它失败 → error', async () => {
    const sb = stubSb({ insertError: { code: '42501', message: 'rls' } })
    const r = await writeUserData(sb, 'u-1', DATA, null, null)
    expect(r.status).toBe('error')
  })
})
