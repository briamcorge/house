import { Tenant, Room, LandlordContract } from '../types'
import { todayLocal } from '../lib/utils'
import { parseDate360 } from './calculator'

/**
 * 空置天数统计工具
 *
 * 设计约定（2026-08-01 用户确认；2026-12-17 口径统一为 30/360）：
 * - 日历：与合同/账单一致，每月 30 天、每年 360 天。31 号按 30 号；2 月可有虚拟 29/30 日
 *   （不能用真实 Date 算天数，否则 2/29、2/30 会被进位到 3 月，且每个 31 号都会多出空置）
 * - 统计起点：该房源最早的业主合同 contractStart（业主起租时间）
 * - 占用区间为闭区间 [contractStart, 结束日]：结束日当天仍算占用
 * - 续约合同（endReason='renew'）占用到 contractEnd，与续约合同 contractStart 连续 → 不产生空置
 * - 退租租客（endReason='checkout'）占用到 effectiveEnd（退租日当天仍占用），次日开始空置
 * - 统计范围按年份：该年 1月1日 ~ 该年12月30日（30/360 下一年 360 天；当年截止今天）
 */

/** 30/360 日序号（天粒度，用于比较与天数计算） */
function ordinal360(s: string): number {
  const d = parseDate360(s)
  return d.y * 360 + d.m * 30 + (d.d - 1)
}

export interface RoomVacancy {
  roomId: string
  roomLabel: string
  roomType: string
  /** 所选年份内空置天数（30/360 天数） */
  vacancyDays: number
  /** 所选年份内可出租天数（统计起点/年首 ~ 年末/今天，30/360 天数） */
  availableDays: number
  /** 空置率 0~1 */
  vacancyRate: number
}

export interface PropertyVacancy {
  propertyId: string
  propertyAddress: string
  /** 统计起点（最早业主合同起租日） */
  startDate: string
  /** 该房源所选年份内累计空置天数 */
  totalVacancyDays: number
  /** 该房源所选年份内累计可出租天数（所有房间之和） */
  totalAvailableDays: number
  /** 空置率 0~1 */
  vacancyRate: number
  rooms: RoomVacancy[]
}

/**
 * 计算某个房源在指定年份内的空置统计。
 * 房源无业主合同时返回 null。
 */
export function calculatePropertyVacancy(
  propertyId: string,
  address: string,
  year: number,
  propertyRooms: Room[],
  propertyTenants: Tenant[],
  landlordContracts: LandlordContract[],
): PropertyVacancy | null {
  // 1. 统计起点 = 最早业主合同起租日
  const contracts = landlordContracts
    .filter(c => c.propertyId === propertyId)
    .sort((a, b) => ordinal360(a.contractStart) - ordinal360(b.contractStart))
  if (contracts.length === 0) return null
  const startDate = contracts[0].contractStart

  const currentYear = new Date().getFullYear()
  const yearStart = `${year}-01-01`
  // 30/360 下一年 = 1月1日 ~ 12月30日（共 360 天）；当年截止今天，未来年份不统计
  const yearEndRaw = `${year}-12-30`
  const yearEnd = year === currentYear ? todayLocal() : yearEndRaw

  // 2. 统计范围 [rangeStart, rangeEnd]，与年首/年末裁剪
  const rangeStart = Math.max(ordinal360(startDate), ordinal360(yearStart))
  const rangeEnd = ordinal360(yearEnd)
  const rangeValid = year <= currentYear && rangeStart <= rangeEnd

  const roomResults: RoomVacancy[] = []

  for (const room of propertyRooms) {
    const roomTenants = propertyTenants.filter(t => t.roomId === room.id)

    // 3. 收集占用区间（闭区间，30/360 日序号），合并重叠/连续区间
    const intervals: [number, number][] = roomTenants
      .map(t => {
        // 结束日：在租→合同结束日；已退租→退租日（退租日当天仍占用）；续约被替代→合同结束日
        let end = t.contractEnd
        if (t.status === 'ended' && t.endReason === 'checkout') {
          end = t.effectiveEnd || t.contractEnd
        }
        return [ordinal360(t.contractStart), ordinal360(end)] as [number, number]
      })
      .filter(([s, e]) => e >= s)
      .sort((a, b) => a[0] - b[0])

    const merged: [number, number][] = []
    for (const iv of intervals) {
      const last = merged[merged.length - 1]
      if (!last || iv[0] > last[1] + 1) {
        merged.push([...iv])
      } else if (iv[1] > last[1]) {
        last[1] = iv[1]
      }
    }

    // 4. 统计范围内占用天数
    let occupiedDays = 0
    if (rangeValid) {
      for (const [s, e] of merged) {
        const cs = Math.max(s, rangeStart)
        const ce = Math.min(e, rangeEnd)
        if (cs <= ce) occupiedDays += ce - cs + 1
      }
    }

    // 5. 空置天数 = 可出租天数 - 占用天数
    const availableDays = rangeValid ? rangeEnd - rangeStart + 1 : 0
    const vacancyDays = Math.max(0, availableDays - occupiedDays)

    roomResults.push({
      roomId: room.id,
      roomLabel: room.label,
      roomType: room.roomType,
      vacancyDays,
      availableDays,
      vacancyRate: availableDays > 0 ? vacancyDays / availableDays : 0,
    })
  }

  // 按空置天数降序（空置最多的排前面）
  roomResults.sort((a, b) => b.vacancyDays - a.vacancyDays)

  const totalVacancyDays = roomResults.reduce((s, r) => s + r.vacancyDays, 0)
  const totalAvailableDays = roomResults.reduce((s, r) => s + r.availableDays, 0)

  return {
    propertyId,
    propertyAddress: address,
    startDate,
    totalVacancyDays,
    totalAvailableDays,
    vacancyRate: totalAvailableDays > 0 ? totalVacancyDays / totalAvailableDays : 0,
    rooms: roomResults,
  }
}
