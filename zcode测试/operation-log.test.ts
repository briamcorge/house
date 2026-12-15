import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildOperationFeed,
  clearOperations,
  feedItemText,
  getOperations,
  logOperation,
  normalizePage,
  pageLabel,
} from '../src/lib/operation-log'
import type { AuditLogEntry } from '../src/types'

describe('operation-log', () => {
  beforeEach(() => {
    clearOperations()
  })

  it('normalizePage 只保留路径', () => {
    expect(normalizePage('#/bills?token=abc')).toBe('/bills')
    expect(normalizePage('/properties/p1/rooms/r1/')).toBe('/properties/p1/rooms/r1')
    expect(normalizePage('')).toBe('/')
  })

  it('pageLabel 把带 id 的路由识别成页面名', () => {
    expect(pageLabel('/')).toBe('首页')
    expect(pageLabel('/properties/p1/rooms/r1')).toBe('房间详情')
    expect(pageLabel('/properties/:id/rooms/:id')).toBe('房间详情')
    expect(pageLabel('/properties/p1')).toBe('房间列表')
    expect(pageLabel('/bills')).toBe('账单')
    expect(pageLabel('/logs')).toBe('操作日志')
  })

  it('记录点击/页面并限制条数，重复的立即操作会去重', () => {
    logOperation('click', '/bills', '点击「确认收款」')
    logOperation('click', '/bills', '点击「确认收款」')
    expect(getOperations()).toHaveLength(1)

    for (let i = 0; i < 405; i += 1) {
      logOperation('click', '/bills', `点击「按钮${i}」`)
    }
    expect(getOperations()).toHaveLength(400)
    expect(getOperations()[399].label).toBe('点击「按钮404」')
  })

  it('合并数据变更与点击/页面，按时间倒序并带页面和动作标签', () => {
    const logs: AuditLogEntry[] = [
      {
        id: 'a',
        timestamp: '2026-01-01T10:00:00.000Z',
        action: 'update',
        entity: 'bill',
        entityId: 'b1',
        details: '¥1000',
        page: '/bills',
        createdAt: '2026-01-01T10:00:00.000Z',
      },
      {
        id: 'b',
        timestamp: '2026-01-01T10:00:30.000Z',
        action: 'create',
        entity: 'auth',
        details: 'me@example.com 登录',
        createdAt: '2026-01-01T10:00:30.000Z',
      },
    ]
    const ops = [
      { id: 'n1', at: '2026-01-01T10:01:00.000Z', kind: 'navigate' as const, page: '/bills', label: '打开「账单」' },
      { id: 'c1', at: '2026-01-01T10:02:00.000Z', kind: 'click' as const, page: '/bills', label: '点击「确认收款」' },
    ]

    const feed = buildOperationFeed(logs, ops)
    expect(feed.map((item) => item.id)).toEqual(['c1', 'n1', 'b', 'a'])

    const click = feed[0]
    expect(click.kind).toBe('click')
    expect(click.actionLabel).toBe('点击')
    expect(click.page).toBe('/bills')
    expect(feedItemText(click)).toBe('点击「确认收款」')

    const auth = feed[2]
    expect(auth.kind).toBe('auth')
    expect(auth.actionLabel).toBe('登录')

    const data = feed[3]
    expect(data.kind).toBe('data')
    expect(data.actionLabel).toBe('修改')
    expect(data.title).toBe('账单 · ¥1000')
    expect(feedItemText(data)).toBe('修改 · 账单 · ¥1000')
  })
})
