import { useEffect, useMemo, useRef, useState } from 'react'

interface WheelDatePickerProps {
  value?: string // 鍙楁帶锛歒YYY-MM-DD
  defaultValue?: string // 闈炲彈鎺?
  onChange?: (value: string) => void
  min?: string // YYYY-MM-DD锛岄檺鍒跺彲閫夊勾浠借寖鍥?
  max?: string // YYYY-MM-DD
  title?: string // 寮圭獥鏍囬锛岄粯璁ゃ€岄€夋嫨鏃ユ湡銆?
  virtual?: boolean // 璐︽湡妯″紡锛氭瘡鏈堝浐瀹?1-30 鍙凤紙2 鏈堣兘閫?29/30锛?
  className?: string // 搴旂敤鍒拌Е鍙戞寜閽?
  disabled?: boolean
  [key: string]: unknown // 鍏朵綑灞炴€ч€忎紶鍒拌Е鍙戞寜閽?
}

const ITEM_HEIGHT = 44 // 鍗曚釜閫夐」楂樺害 h-11 = 44px

/** 鐪熷疄鏈堜唤澶╂暟 */
function realDaysInMonth(year: number, month: number): number {
  // month 涓?1-12锛孞S Date 鏈堜唤 0 鍩猴紝浼?0 鍗充笂鏈堟渶鍚庝竴澶?
  return new Date(year, month, 0).getDate()
}

function formatDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function parseDate(value: string | undefined, virtual: boolean): { year: number; month: number; day: number } | null {
  if (!value) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12) return null
  if (day < 1 || day > (virtual ? 30 : realDaysInMonth(year, month))) return null
  return { year, month, day }
}

interface WheelColumnProps {
  items: string[]
  index: number
  onSelect: (index: number) => void
}

function WheelColumn({ items, index, onSelect }: WheelColumnProps) {
  const columnRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(false)
  const lastEmittedRef = useRef(index)

  useEffect(() => {
    const el = columnRef.current
    if (!el) return
    if (!mountedRef.current) {
      // 鎸傝浇锛堟墦寮€寮圭獥锛夋椂瀹氫綅鍒板綋鍓嶉€変腑椤?
      mountedRef.current = true
      el.scrollTo({ top: index * ITEM_HEIGHT })
      return
    }
    // 浠呭綋 index 鏄鍔ㄥ閮ㄥ彉鍖栵紙濡傚垏鎹㈡湀浠藉悗鏃ユ湡琚?clamp锛夋椂鏍℃浣嶇疆锛?
    // 鏈垪鑷韩鎷栧姩寮曡捣鐨?index 鍙樺寲涓嶅仛 scrollTo锛岄伩鍏嶄笌鎵嬫寚婊氬姩鎵撴灦瀵艰嚧涓嶈窡鎵?
    if (index !== lastEmittedRef.current) {
      el.scrollTo({ top: index * ITEM_HEIGHT })
    }
  }, [index])

  return (
    <div className="relative flex-1">
      <div
        ref={columnRef}
        className="h-[132px] overflow-y-auto py-[44px] no-scrollbar snap-y snap-mandatory"
        onScroll={(e) => {
          const el = e.currentTarget
          const idx = Math.round(el.scrollTop / ITEM_HEIGHT)
          if (idx !== lastEmittedRef.current) {
            lastEmittedRef.current = idx
            onSelect(idx)
          }
        }}
      >
        {items.map((item, i) => (
          <div
            key={item}
            className={`flex h-11 snap-center items-center justify-center text-[15px] ${
              i === index ? 'font-semibold text-gray-900' : 'text-gray-400'
            }`}
          >
            {item}
          </div>
        ))}
      </div>
      {/* 閫変腑琛屼笅鏂规寚绀虹嚎锛堥潤鎬侊紝涓庡弬鑰冨浘涓€鑷达級 */}
      <div className="pointer-events-none absolute left-1/2 top-[88px] h-px w-[72%] -translate-x-1/2 bg-gray-300" />
    </div>
  )
}

export default function WheelDatePicker({
  value,
  defaultValue,
  onChange,
  min,
  max,
  title = '閫夋嫨鏃ユ湡',
  virtual = false,
  className,
  disabled,
  ...rest
}: WheelDatePickerProps) {
  const [open, setOpen] = useState(false)
  const [internal, setInternal] = useState(defaultValue ?? '')
  const dayCount = (y: number, m: number) => (virtual ? 30 : realDaysInMonth(y, m))

  // 榛樿骞翠唤鑼冨洿锛堟棤 min/max 鏃讹級锛涒殸锔?涓嬫柟 yearStart/yearEnd 浼氬姩鎬佹墿灞曞埌鍖呭惈褰撳墠鍊煎勾浠斤紝
  // 閬垮厤宸叉湁鍊艰秴鑼冨洿锛堝 Excel 瀵煎叆鐨勫巻鍙茶处鍗?2008 骞淬€?0 骞撮暱鍚堝悓鍒?2056 骞达級鏃舵墦寮€鍐嶇‘瀹氳闈欓粯绡℃敼
  const minYear = min ? Number(min.slice(0, 4)) : 2010
  const maxYear = max ? Number(max.slice(0, 4)) : 2050
  const parsedForRange = parseDate(value ?? internal, virtual)
  const yearStart = Math.min(minYear, parsedForRange?.year ?? minYear)
  const yearEnd = Math.max(maxYear, parsedForRange?.year ?? maxYear)

  const years = useMemo(() => {
    const list: string[] = []
    for (let y = yearStart; y <= yearEnd; y++) list.push(String(y))
    return list
  }, [yearStart, yearEnd])

  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => String(i + 1)), [])

  const [selYear, setSelYear] = useState(() => new Date().getFullYear())
  const [selMonth, setSelMonth] = useState(() => new Date().getMonth() + 1)
  const [selDay, setSelDay] = useState(() => new Date().getDate())

  const days = useMemo(
    () => Array.from({ length: dayCount(selYear, selMonth) }, (_, i) => String(i + 1)),
    [selYear, selMonth, virtual]
  )

  function openPicker() {
    const parsed = parseDate(value ?? internal, virtual)
    const now = new Date()
    let year = parsed ? parsed.year : now.getFullYear()
    let month = parsed ? parsed.month : now.getMonth() + 1
    let day = parsed ? parsed.day : now.getDate()

    if (year < yearStart) year = yearStart
    if (year > yearEnd) year = yearEnd
    if (day > dayCount(year, month)) day = dayCount(year, month)

    setSelYear(year)
    setSelMonth(month)
    setSelDay(day)
    setOpen(true)
  }

  function handleYearSelect(index: number) {
    const year = yearStart + index
    if (year === selYear) return
    setSelYear(year)
    setSelDay(Math.min(selDay, dayCount(year, selMonth)))
  }

  function handleMonthSelect(index: number) {
    const month = index + 1
    if (month === selMonth) return
    setSelMonth(month)
    setSelDay(Math.min(selDay, dayCount(selYear, month)))
  }

  function handleDaySelect(index: number) {
    setSelDay(index + 1)
  }

  function handleConfirm() {
    const result = formatDate(selYear, selMonth, selDay)
    onChange?.(result)
    if (value === undefined) setInternal(result)
    setOpen(false)
  }

  function handleCancel() {
    setOpen(false)
  }

  const displayValue = value !== undefined ? value : internal

  return (
    <>
      <button
        type="button"
        {...rest}
        className={`${className ?? ''} text-left`.trim()}
        disabled={disabled}
        onClick={openPicker}
      >
        {displayValue ? displayValue : <span className="text-gray-400">閫夋嫨鏃ユ湡</span>}
      </button>

      {open && (
        <div className="anim-overlay-fade fixed inset-0 z-[60] flex items-center justify-center p-6">
          <div className="absolute inset-0 bg-black/40" onClick={handleCancel} />
          <div className="relative w-full max-w-xs overflow-hidden rounded-2xl bg-white">
            <div className="pb-1 pt-4 text-center text-[16px] font-medium text-gray-900">{title}</div>
            <div className="flex px-4 py-2">
              <WheelColumn items={years} index={selYear - yearStart} onSelect={handleYearSelect} />
              <WheelColumn items={months} index={selMonth - 1} onSelect={handleMonthSelect} />
              <WheelColumn items={days} index={selDay - 1} onSelect={handleDaySelect} />
            </div>
            <div className="mt-1 flex border-t border-gray-200">
              <button
                type="button"
                className="flex-1 border-r border-gray-200 py-3 text-[15px] text-blue-600"
                onClick={handleCancel}
              >
                鍙栨秷
              </button>
              <button
                type="button"
                className="flex-1 py-3 text-[15px] font-medium text-blue-600"
                onClick={handleConfirm}
              >
                纭畾
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
