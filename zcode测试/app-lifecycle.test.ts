import { describe, it, expect } from 'vitest'
import { isSessionResume, routeToRestore } from '../src/lib/app-lifecycle'

// 2026-12-09：切后台回来回首页的修复。
// 两种原因：auth-js 切前台重发 SIGNED_IN（被当成登录）+ Android 回收进程后 hash 丢失。

describe('isSessionResume：回前台恢复会话不算登录', () => {
  it('冷启动（authReady=false）不算恢复，要跑登录初始化', () => {
    expect(isSessionResume('SIGNED_IN', false, false)).toBe(false)
  })

  it('真正登录（已 ready、之前没有用户）不算恢复', () => {
    expect(isSessionResume('SIGNED_IN', true, false)).toBe(false)
  })

  it('回前台恢复（已 ready、之前有用户）算恢复 → 跳过登录初始化', () => {
    expect(isSessionResume('SIGNED_IN', true, true)).toBe(true)
  })

  it('其它事件一律不算恢复', () => {
    expect(isSessionResume('INITIAL_SESSION', true, true)).toBe(false)
    expect(isSessionResume('TOKEN_REFRESHED', true, true)).toBe(false)
    expect(isSessionResume(null, true, true)).toBe(false)
  })
})

describe('routeToRestore：冷启动恢复上次页面', () => {
  it('有记录且当前没 hash → 恢复', () => {
    expect(routeToRestore('/properties/p1/rooms/r1', '')).toBe('/properties/p1/rooms/r1')
  })

  it('当前已有 hash（网页深链）→ 不覆盖', () => {
    expect(routeToRestore('/bills', '#/more')).toBeNull()
  })

  it('没存过 → 不恢复（首次安装）', () => {
    expect(routeToRestore(null, '')).toBeNull()
  })
})
