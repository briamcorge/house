/**
 * 360 日历模块（独立模块，暂未接入业务）
 *
 * 规则：每月固定 30 天，每年 360 天。2 月有 29、30 号。
 * 目的：让"月"永远等于 30 天，消除 2 月只有 28 天带来的所有歧义
 *      （11-30 起租的 3 个月 = 90 天，不会变成 91 天；相邻两期不会重叠）。
 *
 * 与真实日期的唯一接口是 today360() / toRealDate()，都只在这一个文件里。
 */

export interface D360 {
  y: number
  m: number // 0-11
  d: number // 1-30
}

const MONTH_LEN = 30
const MONTHS_PER_YEAR = 12

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** 解析 "YYYY-MM-DD"（允许 2 月 29/30 这种虚拟日期）；非法返回 null */
export function parse360(s: string): D360 | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((s || '').trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const d = Number(m[3])
  if (mo < 0 || mo > 11 || d < 1 || d > MONTH_LEN) return null
  return { y, m: mo, d }
}

/** 输出 "YYYY-MM-DD"（2 月可能出现 29/30）；年份固定 4 位，保证字符串排序可用 */
export function format360(x: D360): string {
  return `${String(x.y).padStart(4, '0')}-${pad(x.m + 1)}-${pad(x.d)}`
}

export function isSameDay(a: D360, b: D360): boolean {
  return a.y === b.y && a.m === b.m && a.d === b.d
}

/** a - b 的符号：负/0/正 */
export function compare360(a: D360, b: D360): number {
  if (a.y !== b.y) return a.y - b.y
  if (a.m !== b.m) return a.m - b.m
  return a.d - b.d
}

/** 序数（第几天，从 0 起），便于做加减和差值 */
export function toIndex(x: D360): number {
  return (x.y * MONTHS_PER_YEAR + x.m) * MONTH_LEN + (x.d - 1)
}

export function fromIndex(i: number): D360 {
  const d = ((i % MONTH_LEN) + MONTH_LEN) % MONTH_LEN
  const months = Math.floor(i / MONTH_LEN)
  const m = ((months % MONTHS_PER_YEAR) + MONTHS_PER_YEAR) % MONTHS_PER_YEAR
  const y = Math.floor(months / MONTHS_PER_YEAR)
  return { y, m, d: d + 1 }
}

/** 加/减天数（可负） */
export function addDays360(x: D360, n: number): D360 {
  return fromIndex(toIndex(x) + n)
}

/** 加/减月数，日期不变（30 号加一个月还是 30 号） */
export function addMonths360(x: D360, n: number): D360 {
  return fromIndex(toIndex(x) + n * MONTH_LEN)
}

/** 含头含尾的天数：同一天 = 1；a > b 返回 0 */
export function daysBetween360(a: D360, b: D360): number {
  const n = toIndex(b) - toIndex(a) + 1
  return n > 0 ? n : 0
}

export function min360(a: D360, b: D360): D360 {
  return compare360(a, b) <= 0 ? a : b
}

export function max360(a: D360, b: D360): D360 {
  return compare360(a, b) >= 0 ? a : b
}

/**
 * 真实日期 → 360 日历。
 * 唯一规则：31 号压成 30 号；2 月原样（不把 28 号抬到 30 号）。
 * 这样真实 2-28 在日历里还是 2-28，不会提前判逾期。
 */
export function fromRealDate(y: number, m: number, d: number): D360 {
  return { y, m, d: Math.min(d, MONTH_LEN) }
}

/** 360 日历 → 真实日期字符串（导出/给人看时用；2 月 29/30 落到真实月末） */
export function toRealDate(x: D360): string {
  if (x.m === 1 && x.d >= 29) {
    const febLast = isLeap(x.y) ? 29 : 28
    return `${x.y}-02-${pad(febLast)}`
  }
  return format360(x)
}

export function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
}

/** 今天的 360 日历日期 */
export function today360(now: Date = new Date()): D360 {
  return fromRealDate(now.getFullYear(), now.getMonth(), now.getDate())
}

export interface Period360 {
  index: number
  start: D360
  end: D360
  days: number
}

/**
 * 按付款周期切期：每期固定 monthsPerPeriod 个月（= 30 天/月），
 * 上一期结束日的次日就是下一期开始日 —— 保证不重叠、不留空。
 */
export function generatePeriods360(
  start: D360,
  totalMonths: number,
  monthsPerPeriod: number,
): Period360[] {
  if (monthsPerPeriod <= 0 || totalMonths <= 0) return []
  const out: Period360[] = []
  const totalDays = totalMonths * MONTH_LEN
  let offset = 0
  let index = 1
  while (offset < totalDays) {
    const periodDays = Math.min(monthsPerPeriod * MONTH_LEN, totalDays - offset)
    const s = addDays360(start, offset)
    const e = addDays360(s, periodDays - 1)
    out.push({ index, start: s, end: e, days: periodDays })
    offset += periodDays
    index++
  }
  return out
}

/** 某期金额：月租 ÷ 30 × 天数，保留两位 */
export function periodAmount(monthlyRent: number, days: number): number {
  return Math.round((monthlyRent / MONTH_LEN) * days * 100) / 100
}

/** 月历格子：返回该月 1-30 号（用于渲染日历） */
export function monthCells(y: number, m: number): D360[] {
  return Array.from({ length: MONTH_LEN }, (_, i) => ({ y, m, d: i + 1 }))
}
