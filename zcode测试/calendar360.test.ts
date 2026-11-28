import { describe, it, expect } from 'vitest'
import {
  parse360, format360, addDays360, addMonths360, daysBetween360,
  generatePeriods360, periodAmount, fromRealDate, toRealDate, today360,
  compare360, isSameDay, monthCells,
} from '../src/lib/calendar360'

describe('360 日历：解析与格式化', () => {
  it('允许 2 月 29/30 号', () => {
    expect(format360(parse360('2027-02-30')!)).toBe('2027-02-30')
    expect(format360(parse360('2027-02-29')!)).toBe('2027-02-29')
  })

  it('拒绝 31 号和不存在的格式', () => {
    expect(parse360('2027-01-31')).toBeNull()
    expect(parse360('2027-13-01')).toBeNull()
    expect(parse360('2027-1-1')).toBeNull()
    expect(parse360('')).toBeNull()
  })

  it('年份固定 4 位，0000-9999 可用，字符串排序与时间一致', () => {
    expect(format360(parse360('0999-01-01')!)).toBe('0999-01-01')
    expect(format360(parse360('0001-02-30')!)).toBe('0001-02-30')
    expect(parse360('10000-01-01')).toBeNull()
    const a = format360(parse360('0999-12-30')!)
    const b = format360(parse360('1000-01-01')!)
    expect(a < b).toBe(true)
  })

  it('2 月 29/30 号就是普通日期，原样显示', () => {
    expect(format360({ y: 2027, m: 1, d: 29 })).toBe('2027-02-29')
    expect(format360({ y: 2027, m: 1, d: 30 })).toBe('2027-02-30')
  })
})

describe('360 日历：加减与差值', () => {
  it('11-30 加一天是 12-01', () => {
    expect(format360(addDays360(parse360('2026-11-30')!, 1))).toBe('2026-12-01')
  })

  it('2-29 加一天是 2-30，再加一天是 3-01', () => {
    const d29 = parse360('2027-02-29')!
    expect(format360(addDays360(d29, 1))).toBe('2027-02-30')
    expect(format360(addDays360(d29, 2))).toBe('2027-03-01')
  })

  it('跨年', () => {
    expect(format360(addDays360(parse360('2026-12-30')!, 1))).toBe('2027-01-01')
  })

  it('加一个月日期不变', () => {
    expect(format360(addMonths360(parse360('2026-11-30')!, 3))).toBe('2027-02-30')
  })

  it('含头含尾天数：11-30 ~ 02-29 是 90 天', () => {
    expect(daysBetween360(parse360('2026-11-30')!, parse360('2027-02-29')!)).toBe(90)
  })

  it('同一天是 1 天，倒序是 0 天', () => {
    const d = parse360('2026-11-30')!
    expect(daysBetween360(d, d)).toBe(1)
    expect(daysBetween360(parse360('2026-12-01')!, parse360('2026-11-30')!)).toBe(0)
  })
})

describe('360 日历：切期不重叠、不留空', () => {
  const start = parse360('2026-11-30')!

  it('季付 12 个月 → 4 期，每期 90 天', () => {
    const ps = generatePeriods360(start, 12, 3)
    expect(ps).toHaveLength(4)
    expect(ps.map(p => p.days)).toEqual([90, 90, 90, 90])
    expect(format360(ps[0].start)).toBe('2026-11-30')
    expect(format360(ps[0].end)).toBe('2027-02-29')
    expect(format360(ps[1].start)).toBe('2027-02-30')
    expect(format360(ps[1].end)).toBe('2027-05-29')
  })

  it('任何相邻两期：上一期止 + 1 天 = 下一期起', () => {
    for (const cfg of [[12, 1], [12, 3], [12, 6], [7, 2]] as const) {
      const ps = generatePeriods360(start, cfg[0], cfg[1])
      for (let i = 1; i < ps.length; i++) {
        expect(isSameDay(addDays360(ps[i - 1].end, 1), ps[i].start)).toBe(true)
      }
    }
  })

  it('总天数 = 月数 × 30', () => {
    for (const cfg of [[12, 1], [12, 3], [7, 2], [13, 3]] as const) {
      const ps = generatePeriods360(start, cfg[0], cfg[1])
      const sum = ps.reduce((s, p) => s + p.days, 0)
      expect(sum).toBe(cfg[0] * 30)
    }
  })

  it('每期金额之和 = 月租 × 月数（分位四舍五入误差 ≤ 1 元）', () => {
    for (const rent of [2000, 2300, 2400, 7595]) {
      const ps = generatePeriods360(start, 12, 3)
      const total = ps.reduce((s, p) => s + periodAmount(rent, p.days), 0)
      expect(Math.abs(total - rent * 12)).toBeLessThanOrEqual(1)
    }
  })

  it('13 个月会产生一个零头期', () => {
    const ps = generatePeriods360(start, 13, 3)
    expect(ps[ps.length - 1].days).toBe(30)
  })
})

describe('360 日历：与真实日期的唯一接口', () => {
  it('真实 2 月原样映射：28 还是 28，闰年 29 还是 29', () => {
    expect(format360(fromRealDate(2027, 1, 28))).toBe('2027-02-28')
    expect(format360(fromRealDate(2028, 1, 29))).toBe('2028-02-29')
    expect(format360(fromRealDate(2027, 1, 27))).toBe('2027-02-27')
  })

  it('只有 31 号压成 30 号', () => {
    expect(format360(fromRealDate(2026, 2, 31))).toBe('2026-03-30')
    expect(format360(fromRealDate(2027, 6, 31))).toBe('2027-07-30')
    expect(format360(fromRealDate(2027, 6, 30))).toBe('2027-07-30')
  })

  it('虚拟 2 月 29/30 导出时落到真实月末', () => {
    expect(toRealDate({ y: 2027, m: 1, d: 30 })).toBe('2027-02-28')
    expect(toRealDate({ y: 2027, m: 1, d: 29 })).toBe('2027-02-28')
    expect(toRealDate({ y: 2028, m: 1, d: 30 })).toBe('2028-02-29')
    expect(toRealDate({ y: 2027, m: 0, d: 15 })).toBe('2027-01-15')
  })

  it('today360 可用：真实 2-28 不会变成 2-30', () => {
    expect(format360(today360(new Date(2026, 10, 28)))).toBe('2026-11-28')
    expect(format360(today360(new Date(2027, 1, 28)))).toBe('2027-02-28')
  })
})

describe('360 日历：排序与月历', () => {
  it('compare360 / min / max 语义', () => {
    const a = parse360('2027-02-30')!
    const b = parse360('2027-03-01')!
    expect(compare360(a, b)).toBeLessThan(0)
    expect(format360(a)).toBe('2027-02-30')
  })

  it('每月 30 格', () => {
    const cells = monthCells(2027, 1)
    expect(cells).toHaveLength(30)
    expect(format360(cells[28])).toBe('2027-02-29')
    expect(format360(cells[29])).toBe('2027-02-30')
  })
})
