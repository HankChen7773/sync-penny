import { useMemo, useState } from 'react'
import {
  categoryChildShares,
  categorySeries,
  categoryShares,
  lastMonthsTrend,
  netWorthTrend,
  periodBalances,
  type CategoryShare,
} from './lib/analysis'
import type { Account, CategoryItem, Transaction } from './types'

const COLORS = [
  '#38bdf8', '#34d399', '#fbbf24', '#fb7185', '#a855f7', '#f472b6',
  '#2dd4bf', '#facc15', '#60a5fa', '#4ade80', '#f87171', '#c084fc',
]
const fmt = (n: number) =>
  n.toLocaleString('zh-TW', { maximumFractionDigits: 0 })

function Donut({ shares, onSelect }: { shares: CategoryShare[]; onSelect?: (name: string) => void }) {
  const r = 70
  const c = 2 * Math.PI * r
  let offset = 0
  if (shares.length === 0) return <p className="helper">此期間沒有資料</p>
  return (
    <div className="analysis-donut-row">
      <svg width="180" height="180" viewBox="0 0 180 180" role="img" aria-label="分類圓餅圖">
        <circle cx="90" cy="90" r={r} fill="none" stroke="rgba(255,255,255,.08)" strokeWidth="26" />
        {shares.map((s, i) => {
          const len = s.ratio * c
          const el = (
            <circle
              key={s.name}
              cx="90"
              cy="90"
              r={r}
              fill="none"
              stroke={COLORS[i % COLORS.length]}
              strokeWidth="26"
              strokeDasharray={`${Math.max(len - 2, 0)} ${c - len + 2}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 90 90)"
              style={onSelect ? { cursor: 'pointer' } : undefined}
              onClick={onSelect ? () => onSelect(s.name) : undefined}
            />
          )
          offset += len
          return el
        })}
        <text x="90" y="86" textAnchor="middle" fill="#e2e8f0" fontSize="15" fontWeight="700">
          {fmt(shares.reduce((sum, s) => sum + s.total, 0))}
        </text>
        <text x="90" y="106" textAnchor="middle" fill="#94a3b8" fontSize="11">
          總額
        </text>
      </svg>
      <ul className="analysis-legend">
        {shares.map((s, i) => (
          <li
            key={s.name}
            style={onSelect ? { cursor: 'pointer' } : undefined}
            onClick={onSelect ? () => onSelect(s.name) : undefined}
          >
            <span className="analysis-dot" style={{ background: COLORS[i % COLORS.length] }} />
            <span className="analysis-legend-name">{s.name}</span>
            <span>{fmt(s.total)}</span>
            <span className="helper">{(s.ratio * 100).toFixed(1)}%</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function BarsLine({
  points,
}: {
  points: Array<{ label: string; income: number; expense: number; balance: number }>
}) {
  const w = 640
  const h = 220
  const pad = 28
  const max = Math.max(1, ...points.flatMap((p) => [p.income, p.expense, Math.abs(p.balance)]))
  const step = (w - pad * 2) / Math.max(points.length, 1)
  const y = (v: number) => h - pad - (v / max) * (h - pad * 2)
  const line = points
    .map((p, i) => `${pad + step * i + step / 2},${y(Math.max(p.balance, 0))}`)
    .join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="analysis-chart" role="img" aria-label="收支趨勢圖">
      <line x1={pad} y1={h - pad} x2={w - pad} y2={h - pad} stroke="rgba(255,255,255,.18)" />
      {points.map((p, i) => {
        const x = pad + step * i
        const bw = Math.max(step / 3.4, 3)
        return (
          <g key={p.label}>
            <rect x={x + step / 2 - bw - 1} y={y(p.income)} width={bw} height={h - pad - y(p.income)} rx="3" fill="#34d399" />
            <rect x={x + step / 2 + 1} y={y(p.expense)} width={bw} height={h - pad - y(p.expense)} rx="3" fill="#fb7185" />
            <text x={x + step / 2} y={h - 8} textAnchor="middle" fill="#94a3b8" fontSize="11">
              {p.label}
            </text>
          </g>
        )
      })}
      <polyline points={line} fill="none" stroke="#38bdf8" strokeWidth="2.5" />
      {points.map((p, i) => (
        <circle key={`d-${p.label}`} cx={pad + step * i + step / 2} cy={y(Math.max(p.balance, 0))} r="3.5" fill="#38bdf8" />
      ))}
    </svg>
  )
}

function LineChart({
  points,
  color = '#38bdf8',
}: {
  points: Array<{ label: string; value: number }>
  color?: string
}) {
  const w = 640
  const h = 220
  const pad = 34
  if (points.length === 0) return <p className="helper">沒有資料</p>
  const values = points.map((p) => p.value)
  const min = Math.min(0, ...values)
  const max = Math.max(1, ...values)
  const x = (i: number) =>
    points.length === 1 ? w / 2 : pad + (i * (w - pad * 2)) / (points.length - 1)
  const y = (v: number) => h - pad - ((v - min) / (max - min || 1)) * (h - pad * 2)
  const line = points.map((p, i) => `${x(i)},${y(p.value)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="analysis-chart" role="img" aria-label="走勢圖">
      <line x1={pad} y1={y(0)} x2={w - pad} y2={y(0)} stroke="rgba(255,255,255,.18)" />
      <polyline points={line} fill="none" stroke={color} strokeWidth="2.5" />
      {points.map((p, i) => (
        <g key={p.label}>
          <circle cx={x(i)} cy={y(p.value)} r="3.5" fill={color} />
          {(i % Math.ceil(points.length / 8) === 0 || i === points.length - 1) && (
            <text x={x(i)} y={h - 8} textAnchor="middle" fill="#94a3b8" fontSize="11">
              {p.label}
            </text>
          )}
        </g>
      ))}
      <text x={pad} y={16} fill="#94a3b8" fontSize="12">
        最高 {fmt(max)}／最低 {fmt(min)}／最新 {fmt(values[values.length - 1])}
      </text>
    </svg>
  )
}

export default function Analysis({
  transactions,
  accounts,
  categories,
}: {
  transactions: Transaction[]
  accounts: Account[]
  categories: CategoryItem[]
}) {
  const now = new Date()
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const [month, setMonth] = useState(currentMonth)
  const [year, setYear] = useState(String(now.getFullYear()))
  const [txType, setTxType] = useState<'expense' | 'income'>('expense')
  const [currency, setCurrency] = useState('TWD')
  const [categoryName, setCategoryName] = useState('')
  const [monthDrill, setMonthDrill] = useState('')
  const [yearDrill, setYearDrill] = useState('')

  const yearOptions = useMemo(() => {
    const set = new Set<string>([String(now.getFullYear())])
    for (const tx of transactions) if (/^\d{4}-/.test(tx.date)) set.add(tx.date.slice(0, 4))
    return [...set].sort().reverse()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transactions])
  const currencies = useMemo(() => {
    const set = new Set<string>(['TWD'])
    for (const a of accounts) if (a.kind === 'physical' && a.currency) set.add(a.currency)
    return [...set].sort((a, b) => (a === 'TWD' ? -1 : b === 'TWD' ? 1 : a.localeCompare(b)))
  }, [accounts])

  const monthShares = useMemo(
    () => categoryShares(transactions, accounts, categories, month, txType, currency),
    [transactions, accounts, categories, month, txType, currency],
  )
  const yearShares = useMemo(
    () => categoryShares(transactions, accounts, categories, year, txType, currency),
    [transactions, accounts, categories, year, txType, currency],
  )
  const monthChildShares = useMemo(
    () =>
      monthDrill
        ? categoryChildShares(transactions, accounts, categories, month, txType, currency, monthDrill)
        : [],
    [transactions, accounts, categories, month, txType, currency, monthDrill],
  )
  const yearChildShares = useMemo(
    () =>
      yearDrill
        ? categoryChildShares(transactions, accounts, categories, year, txType, currency, yearDrill)
        : [],
    [transactions, accounts, categories, year, txType, currency, yearDrill],
  )
  const trend = useMemo(
    () => lastMonthsTrend(transactions, accounts, currency, currentMonth, 12),
    [transactions, accounts, currency, currentMonth],
  )
  const netTrend = useMemo(
    () => netWorthTrend(transactions, accounts, currency),
    [transactions, accounts, currency],
  )
  const monthBalance = useMemo(
    () =>
      periodBalances(transactions, accounts, 'month').find(
        (b) => b.period === month && b.currency === currency,
      ),
    [transactions, accounts, month, currency],
  )
  const yearBalance = useMemo(
    () =>
      periodBalances(transactions, accounts, 'year').find(
        (b) => b.period === year && b.currency === currency,
      ),
    [transactions, accounts, year, currency],
  )
  const selectableCategories = useMemo(
    () => categories.filter((c) => c.txType === txType && !c.isArchived),
    [categories, txType],
  )
  const effectiveCategory = categoryName || selectableCategories[0]?.name || ''
  const catMonthly = useMemo(
    () =>
      effectiveCategory
        ? categorySeries(transactions, accounts, categories, effectiveCategory, txType, currency, 'month')
        : [],
    [transactions, accounts, categories, effectiveCategory, txType, currency],
  )
  const catYearly = useMemo(
    () =>
      effectiveCategory
        ? categorySeries(transactions, accounts, categories, effectiveCategory, txType, currency, 'year')
        : [],
    [transactions, accounts, categories, effectiveCategory, txType, currency],
  )

  return (
    <section className="card analysis-page">
      <div className="analysis-controls">
        <div className="segmented segmented-2 analysis-type">
          <button
            type="button"
            className={txType === 'expense' ? 'active expense' : ''}
            onClick={() => { setTxType('expense'); setMonthDrill(''); setYearDrill('') }}
          >
            支出
          </button>
          <button
            type="button"
            className={txType === 'income' ? 'active income' : ''}
            onClick={() => { setTxType('income'); setMonthDrill(''); setYearDrill('') }}
          >
            收入
          </button>
        </div>
        {currencies.length > 1 && (
          <select
            className="analysis-select"
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            aria-label="幣別"
          >
            {currencies.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}
      </div>

      <h3 className="analysis-title">
        月{txType === 'expense' ? '支出' : '收入'}分類
        <select
          className="analysis-select"
          value={month.slice(0, 4)}
          onChange={(e) => {
            setMonth(`${e.target.value}-${month.slice(5, 7)}`)
            setMonthDrill('')
          }}
          aria-label="選擇年份"
        >
          {yearOptions.map((y) => (
            <option key={y} value={y}>
              {y} 年
            </option>
          ))}
        </select>
        <select
          className="analysis-select"
          value={month.slice(5, 7)}
          onChange={(e) => {
            setMonth(`${month.slice(0, 4)}-${e.target.value}`)
            setMonthDrill('')
          }}
          aria-label="選擇月份"
        >
          {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map((m) => (
            <option key={m} value={m}>
              {Number(m)} 月
            </option>
          ))}
        </select>
      </h3>
      {monthBalance && (
        <p className="helper">
          {month} 結餘 {fmt(monthBalance.balance)}（收入 {fmt(monthBalance.income)}／支出{' '}
          {fmt(monthBalance.expense)}）
        </p>
      )}
      {monthDrill ? (
        <>
          <p className="helper">
            <button
              type="button"
              className="icon-btn analysis-back"
              title="返回全部"
              aria-label="返回全部"
              onClick={() => setMonthDrill('')}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M19 12H5M12 19l-7-7 7-7" />
              </svg>
            </button>{' '}
            {monthDrill} 細項
          </p>
          <Donut shares={monthChildShares} />
        </>
      ) : (
        <Donut shares={monthShares} onSelect={setMonthDrill} />
      )}

      <h3 className="analysis-title">
        年{txType === 'expense' ? '支出' : '收入'}分類
        <select
          className="analysis-select"
          value={year}
          onChange={(e) => {
            setYear(e.target.value)
            setYearDrill('')
          }}
          aria-label="選擇年度"
        >
          {yearOptions.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </h3>
      {yearBalance && (
        <p className="helper">
          {year} 結餘 {fmt(yearBalance.balance)}（收入 {fmt(yearBalance.income)}／支出{' '}
          {fmt(yearBalance.expense)}）
        </p>
      )}
      {yearDrill ? (
        <>
          <p className="helper">
            <button
              type="button"
              className="icon-btn analysis-back"
              title="返回全部"
              aria-label="返回全部"
              onClick={() => setYearDrill('')}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M19 12H5M12 19l-7-7 7-7" />
              </svg>
            </button>{' '}
            {yearDrill} 細項
          </p>
          <Donut shares={yearChildShares} />
        </>
      ) : (
        <Donut shares={yearShares} onSelect={setYearDrill} />
      )}

      <h3 className="analysis-title">近 12 個月收支趨勢</h3>
      <p className="helper">綠柱收入、紅柱支出、藍線結餘</p>
      <BarsLine
        points={trend.map((p) => ({
          label: p.month.slice(5),
          income: p.income,
          expense: p.expense,
          balance: p.balance,
        }))}
      />

      <h3 className="analysis-title">淨資產走勢（{currency}）</h3>
      <LineChart points={netTrend.map((p) => ({ label: p.month, value: p.netWorth }))} />

      <h3 className="analysis-title">
        分類變化
        <select
          className="analysis-select"
          value={effectiveCategory}
          onChange={(e) => setCategoryName(e.target.value)}
          aria-label="選擇分類"
        >
          {selectableCategories.map((c) => (
            <option key={c.id} value={c.name}>
              {c.parentId ? '　' : ''}
              {c.name}
            </option>
          ))}
        </select>
      </h3>
      <p className="helper">月度變化</p>
      <LineChart
        color="#a855f7"
        points={catMonthly.map((p) => ({ label: p.period, value: p.total }))}
      />
      <p className="helper">年度變化</p>
      <LineChart
        color="#fbbf24"
        points={catYearly.map((p) => ({ label: p.period, value: p.total }))}
      />
    </section>
  )
}
