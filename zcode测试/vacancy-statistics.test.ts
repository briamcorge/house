/**
 * 空置统计（calculatePropertyVacancy）测试
 *
 * 口径：与合同/账单一致，按 30/360 日历计天（每月 30 天、每年 360 天）。
 * - 往年：可出租天数 = 1月1日 ~ 12月30日 = 360 天
 * - 当年：截止今天；未来年份不统计
 * - 占用区间闭区间（结束日当天仍占用）；退租按 effectiveEnd，其余按 contractEnd
 * - 虚拟日期 2/29、2/30 按 30/360 处理，31 号按 30 号
 */
import { describe, it, expect } from 'vitest'
import { calculatePropertyVacancy } from '../src/utils/vacancy'
import { daysInclusive360 } from '../src/utils/calculator'
import { todayLocal } from '../src/lib/utils'
import type { Room, Tenant, LandlordContract } from '../src/types'

function makeRoom(over: Partial<Room> = {}): Room {
  return {
    id: 'r1',
    propertyId: 'p1',
    label: 'A',
    roomType: '主卧',
    status: 'occupied',
    createdAt: '2025-01-01',
    ...over,
  }
}

function makeTenant(over: Partial<Tenant> = {}): Tenant {
  return {
    id: 't1',
    displayId: 'ZL-0001',
    name: '测试租客',
    roomId: 'r1',
    contractStart: '2025-01-01',
    contractEnd: '2025-12-30',
    monthlyRent: 3000,
    paymentMethod: 'monthly',
    advanceDays: 0,
    status: 'active',
    createdAt: '2025-01-01',
    ...over,
  }
}

function makeContract(over: Partial<LandlordContract> = {}): LandlordContract {
  return {
    id: 'c1',
    displayId: 'DL-0001',
    propertyId: 'p1',
    monthlyRent: 2000,
    paymentMethod: 'monthly',
    contractStart: '2025-01-01',
    contractEnd: '2025-12-30',
    status: 'active',
    createdAt: '2025-01-01',
    ...over,
  }
}

function calc(rooms: Room[], tenants: Tenant[], contracts: LandlordContract[], year = 2025) {
  return calculatePropertyVacancy('p1', '测试地址', year, rooms, tenants, contracts)
}

describe('空置统计（30/360 口径）', () => {
  it('往年全年 = 360 天；全年在租空置为 0', () => {
    const r = calc([makeRoom()], [makeTenant()], [makeContract()])!
    expect(r.totalAvailableDays).toBe(360)
    expect(r.totalVacancyDays).toBe(0)
    expect(r.vacancyRate).toBe(0)
    expect(r.rooms[0].vacancyDays).toBe(0)
    expect(r.rooms[0].availableDays).toBe(360)
    expect(r.startDate).toBe('2025-01-01')
  })

  it('月付续约（01-01~01-30 → 02-01 起）连续占用，不因 1 月 31 日产生空置', () => {
    const r = calc(
      [makeRoom()],
      [
        makeTenant({ id: 't1', contractStart: '2025-01-01', contractEnd: '2025-01-30', status: 'ended', endReason: 'renew' }),
        makeTenant({ id: 't2', contractStart: '2025-02-01', contractEnd: '2025-12-30', status: 'active' }),
      ],
      [makeContract()],
    )!
    expect(r.rooms[0].availableDays).toBe(360)
    expect(r.rooms[0].vacancyDays).toBe(0)
  })

  it('中途退租按 effectiveEnd 截止，次日起空置', () => {
    const r = calc(
      [makeRoom()],
      [makeTenant({ status: 'ended', endReason: 'checkout', effectiveEnd: '2025-01-15' })],
      [makeContract()],
    )!
    // 01-01 ~ 01-15 占用 15 天
    expect(r.rooms[0].vacancyDays).toBe(360 - 15)
    expect(r.rooms[0].availableDays).toBe(360)
    expect(r.rooms[0].vacancyRate).toBeCloseTo(345 / 360, 10)
  })

  it('退租缺少 effectiveEnd 时回退到 contractEnd', () => {
    const r = calc(
      [makeRoom()],
      [makeTenant({ status: 'ended', endReason: 'checkout' })],
      [makeContract()],
    )!
    expect(r.rooms[0].vacancyDays).toBe(0)
  })

  it('31 号按 30 号、2 月虚拟 29/30 日按 30/360 计天', () => {
    const r = calc(
      [makeRoom()],
      [
        // 结束日写 31 号 → 压成 01-30，占用 30 天
        makeTenant({ id: 't1', contractStart: '2025-01-01', contractEnd: '2025-01-31', status: 'ended', endReason: 'renew' }),
        // 2025-02-01 ~ 2025-02-30 虚拟月，占用 30 天
        makeTenant({ id: 't2', contractStart: '2025-02-01', contractEnd: '2025-02-30', status: 'active' }),
      ],
      [makeContract()],
    )!
    expect(r.rooms[0].availableDays).toBe(360)
    expect(r.rooms[0].vacancyDays).toBe(360 - 60)
  })

  it('业主合同中途起租：统计范围从起租日算到年末', () => {
    const r = calc(
      [makeRoom()],
      // 租客从年初就在租（早于业主起租日）
      [makeTenant({ contractStart: '2025-01-01', contractEnd: '2025-12-30' })],
      [makeContract({ contractStart: '2025-04-01' })],
    )!
    expect(r.startDate).toBe('2025-04-01')
    expect(r.rooms[0].availableDays).toBe(270) // 04-01 ~ 12-30
    expect(r.rooms[0].vacancyDays).toBe(0)
  })

  it('同房间重叠的占用区间不重复计天', () => {
    const r = calc(
      [makeRoom()],
      [
        makeTenant({ id: 't1', contractStart: '2025-01-01', contractEnd: '2025-01-30' }),
        makeTenant({ id: 't2', contractStart: '2025-01-16', contractEnd: '2025-02-30' }),
      ],
      [makeContract()],
    )!
    // 并集 01-01 ~ 02-30 = 60 天
    expect(r.rooms[0].vacancyDays).toBe(360 - 60)
  })

  it('多房间分别统计并合计，空置多的排前面', () => {
    const rooms = [
      makeRoom({ id: 'r1', label: 'A' }),
      makeRoom({ id: 'r2', label: 'B', status: 'vacant' }),
    ]
    const tenants = [makeTenant({ id: 't1', roomId: 'r1' })]
    const r = calc(rooms, tenants, [makeContract()])!
    expect(r.rooms.map(x => x.roomId)).toEqual(['r2', 'r1'])
    expect(r.rooms[0].vacancyDays).toBe(360)
    expect(r.rooms[1].vacancyDays).toBe(0)
    expect(r.totalAvailableDays).toBe(720)
    expect(r.totalVacancyDays).toBe(360)
    expect(r.vacancyRate).toBe(0.5)
  })

  it('未来年份不统计：可出租与空置均为 0', () => {
    const future = new Date().getFullYear() + 5
    const r = calc([makeRoom()], [], [makeContract()], future)!
    expect(r.rooms[0].availableDays).toBe(0)
    expect(r.rooms[0].vacancyDays).toBe(0)
    expect(r.rooms[0].vacancyRate).toBe(0)
  })

  it('当年统计截止今天（30/360 天数）', () => {
    const y = new Date().getFullYear()
    const r = calc(
      [makeRoom()],
      [],
      [makeContract({ contractStart: `${y}-01-01`, contractEnd: `${y}-12-30` })],
      y,
    )!
    const expected = daysInclusive360(`${y}-01-01`, todayLocal())
    expect(r.rooms[0].availableDays).toBe(expected)
    expect(r.rooms[0].vacancyDays).toBe(expected)
  })

  it('房源没有业主合同时返回 null', () => {
    expect(calc([makeRoom()], [], [])).toBeNull()
  })
})
