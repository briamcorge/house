import {
  format360, generatePeriods360, periodAmount, addDays360, compare360, D360,
} from '../lib/calendar360'

const $ = (id: string) => document.getElementById(id) as HTMLElement

const dateBtn = $('dateBtn') as HTMLButtonElement
const picker = $('picker')
const pickGrid = $('pickGrid')
const pickYear = $('pickYear') as HTMLSelectElement
const pickMonth = $('pickMonth') as HTMLSelectElement
const rentInput = $('rent') as HTMLInputElement
const monthsInput = $('months') as HTMLInputElement
const methodSelect = $('method') as HTMLSelectElement
const rowsEl = $('rows')
const sumEl = $('sum')
const errEl = $('err')
const gridEl = $('grid')
const monthTitle = $('monthTitle')

let start: D360 = { y: 2026, m: 10, d: 30 }
let pickerView = { y: 2026, m: 10 }
let periods: { index: number; start: D360; end: D360; days: number }[] = []
let view = { y: 2026, m: 10 }

function options(values: number[], current: number, suffix: string) {
  return values.map(v => `<option value="${v}"${v === current ? ' selected' : ''}>${v}${suffix}</option>`).join('')
}

function fillPickerSelects() {
  pickYear.innerHTML = options(Array.from({ length: 21 }, (_, i) => 2020 + i), pickerView.y, ' 年')
  pickMonth.innerHTML = options(Array.from({ length: 12 }, (_, i) => i + 1), pickerView.m + 1, ' 月')
}

function cellClass(cur: D360): string {
  const inPeriod = periods.some(p => compare360(p.start, cur) <= 0 && compare360(cur, p.end) <= 0)
  const isFebEnd = cur.m === 1 && cur.d >= 29
  return `cell${inPeriod ? ' in' : ''}${isFebEnd ? ' feb' : ''}`
}

function renderPicker() {
  fillPickerSelects()
  const { y, m } = pickerView
  const cells: string[] = []
  for (let d = 1; d <= 30; d++) {
    const cur: D360 = { y, m, d }
    const sel = cur.y === start.y && cur.m === start.m && cur.d === start.d
    cells.push(`<div class="cell${sel ? ' sel' : ''}${m === 1 && d >= 29 ? ' feb' : ''}" data-d="${d}">${d}</div>`)
  }
  pickGrid.innerHTML = cells.join('')
}

function renderResult() {
  errEl.style.display = 'none'
  const rent = Number(rentInput.value) || 0
  const months = Math.max(1, Number(monthsInput.value) || 1)
  const per = Math.max(1, Number(methodSelect.value) || 1)

  periods = generatePeriods360(start, months, per)
  rowsEl.innerHTML = periods.map(p => `
    <tr>
      <td>第${p.index}期</td>
      <td>${format360(p.start)}</td>
      <td>${format360(p.end)}</td>
      <td class="num">${p.days}</td>
      <td class="num">¥${periodAmount(rent, p.days).toFixed(2)}</td>
    </tr>`).join('')

  const totalDays = periods.reduce((s, p) => s + p.days, 0)
  const totalMoney = periods.reduce((s, p) => s + periodAmount(rent, p.days), 0)
  sumEl.innerHTML = `合计 <b>${periods.length}</b> 期 / <b>${totalDays}</b> 天 / <b>¥${totalMoney.toFixed(2)}</b>
    <br>校验：${totalDays} = ${months} × 30 天 ${totalDays === months * 30 ? '✅' : '❌'}`

  dateBtn.textContent = format360(start)
  view = { y: start.y, m: start.m }
  renderMonth()
}

function renderMonth() {
  const { y, m } = view
  monthTitle.textContent = `${y} 年 ${m + 1} 月`
  const cells: string[] = []
  for (let d = 1; d <= 30; d++) cells.push(`<div class="${cellClass({ y, m, d })}">${d}</div>`)
  gridEl.innerHTML = cells.join('')
}

dateBtn.addEventListener('click', () => {
  if (!picker.hidden) { picker.hidden = true; return }
  pickerView = { y: start.y, m: start.m }
  renderPicker()
  picker.hidden = false
})

pickYear.addEventListener('change', () => {
  pickerView = { y: Number(pickYear.value), m: pickerView.m }
  renderPicker()
})

pickMonth.addEventListener('change', () => {
  pickerView = { y: pickerView.y, m: Number(pickMonth.value) - 1 }
  renderPicker()
})

pickGrid.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest('[data-d]') as HTMLElement | null
  if (!el) return
  start = { y: pickerView.y, m: pickerView.m, d: Number(el.dataset.d) }
  picker.hidden = true
  renderResult()
})

$('run').addEventListener('click', renderResult)
rentInput.addEventListener('input', renderResult)
monthsInput.addEventListener('input', renderResult)
methodSelect.addEventListener('change', renderResult)
$('prev').addEventListener('click', () => {
  const t = addDays360({ y: view.y, m: view.m, d: 1 }, -1)
  view = { y: t.y, m: t.m }
  renderMonth()
})
$('next').addEventListener('click', () => {
  const t = addDays360({ y: view.y, m: view.m, d: 30 }, 1)
  view = { y: t.y, m: t.m }
  renderMonth()
})

renderResult()
