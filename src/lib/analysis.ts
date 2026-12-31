import { txCurrency, txToAmount } from '../aggregates'
import type { Account, CategoryItem, Transaction } from '../types'

export interface PeriodBalance {
  period: string // YYYY-MM 或 YYYY
  currency: string
  income: number
  expense: number
  balance: number
  count: number
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** 月/年度結餘：收入-支出，轉帳不計，依幣別分開 */
export function periodBalances(
  transactions: Transaction[],
  accounts: Account[],
  granularity: 'month' | 'year',
): PeriodBalance[] {
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const map = new Map<string, PeriodBalance>()
  for (const tx of transactions) {
    if (tx.type === 'transfer' || !/^\d{4}-\d{2}/.test(tx.date)) continue
    const period = granularity === 'month' ? tx.date.slice(0, 7) : tx.date.slice(0, 4)
    const currency = txCurrency(tx, byId)
    const key = `${period}::${currency}`
    const entry =
      map.get(key) ??
      ({ period, currency, income: 0, expense: 0, balance: 0, count: 0 } as PeriodBalance)
    if (tx.type === 'income') entry.income += tx.amount
    else entry.expense += tx.amount
    entry.count += 1
    map.set(key, entry)
  }
  return [...map.values()]
    .map((e) => ({
      ...e,
      income: round2(e.income),
      expense: round2(e.expense),
      balance: round2(e.income - e.expense),
    }))
    .sort((a, b) => a.period.localeCompare(b.period) || a.currency.localeCompare(b.currency))
}

export interface CategoryShare {
  name: string
  total: number
  count: number
  ratio: number
}

/** 分類占比：子分類歸到母分類；無母分類者以自身名稱計 */
export function categoryShares(
  transactions: Transaction[],
  accounts: Account[],
  categories: CategoryItem[],
  periodPrefix: string,
  txType: 'income' | 'expense',
  currency: string,
): CategoryShare[] {
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const motherOf = new Map<string, string>()
  const byCatId = new Map(categories.map((c) => [c.id, c]))
  for (const cat of categories) {
    const mother = cat.parentId ? byCatId.get(cat.parentId) : undefined
    motherOf.set(cat.name, mother ? mother.name : cat.name)
  }
  const map = new Map<string, { total: number; count: number }>()
  let sum = 0
  for (const tx of transactions) {
    if (tx.type !== txType || !tx.date.startsWith(periodPrefix)) continue
    if (txCurrency(tx, byId) !== currency) continue
    const name = motherOf.get(tx.category) ?? tx.category
    const entry = map.get(name) ?? { total: 0, count: 0 }
    entry.total += tx.amount
    entry.count += 1
    sum += tx.amount
    map.set(name, entry)
  }
  return [...map.entries()]
    .map(([name, e]) => ({
      name,
      total: round2(e.total),
      count: e.count,
      ratio: sum > 0 ? e.total / sum : 0,
    }))
    .sort((a, b) => b.total - a.total)
}

export interface MonthPoint {
  month: string
  income: number
  expense: number
  balance: number
}

/** 近 N 個月收支（含無資料月份補零），以 endMonth 為最後一個月 */
export function lastMonthsTrend(
  transactions: Transaction[],
  accounts: Account[],
  currency: string,
  endMonth: string,
  months = 12,
): MonthPoint[] {
  const balances = periodBalances(transactions, accounts, 'month').filter(
    (b) => b.currency === currency,
  )
  const byMonth = new Map(balances.map((b) => [b.period, b]))
  const [y, m] = endMonth.split('-').map(Number)
  const points: MonthPoint[] = []
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(y, m - 1 - i, 1)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    const b = byMonth.get(key)
    points.push({
      month: key,
      income: b?.income ?? 0,
      expense: b?.expense ?? 0,
      balance: b?.balance ?? 0,
    })
  }
  return points
}

/**
 * 淨資產走勢：實體帳戶起始金額為起點，依月累計交易影響。
 * 負債帳戶欠款為扣項；轉帳同幣別淨額為零、跨幣別只計該幣別側。
 */
export function netWorthTrend(
  transactions: Transaction[],
  accounts: Account[],
  currency: string,
): Array<{ month: string; netWorth: number }> {
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const physical = accounts.filter(
    (a) => a.kind === 'physical' && !a.isArchived && (a.currency || 'TWD') === currency,
  )
  const signOf = (id: string) => (byId.get(id)?.type === 'liability' ? -1 : 1)
  let net = physical.reduce(
    (sum, a) => sum + (a.type === 'liability' ? -a.initialBalance : a.initialBalance),
    0,
  )
  const deltaByMonth = new Map<string, number>()
  const add = (month: string, delta: number) =>
    deltaByMonth.set(month, (deltaByMonth.get(month) ?? 0) + delta)
  for (const tx of transactions) {
    if (!/^\d{4}-\d{2}/.test(tx.date)) continue
    const month = tx.date.slice(0, 7)
    if (tx.type === 'transfer') {
      const fromAcc = byId.get(tx.accountId)
      const toAcc = tx.toAccountId ? byId.get(tx.toAccountId) : undefined
      if (fromAcc?.kind === 'physical' && (fromAcc.currency || 'TWD') === currency) {
        add(month, -tx.amount * signOf(tx.accountId) * (fromAcc.type === 'liability' ? -1 : 1))
      }
      if (toAcc?.kind === 'physical' && (toAcc.currency || 'TWD') === currency) {
        add(month, txToAmount(tx) * signOf(toAcc.id) * (toAcc.type === 'liability' ? -1 : 1))
      }
    } else {
      const acc = byId.get(tx.accountId)
      if (!acc || acc.kind !== 'physical' || (acc.currency || 'TWD') !== currency) continue
      const delta = (tx.type === 'income' ? tx.amount : -tx.amount) * signOf(tx.accountId)
      add(month, acc.type === 'liability' ? -delta : delta)
    }
  }
  const months = [...deltaByMonth.keys()].sort()
  return months.map((month) => {
    net += deltaByMonth.get(month) ?? 0
    return { month, netWorth: round2(net) }
  })
}

export interface CategorySeriesPoint {
  period: string
  total: number
  count: number
}

/** 分類月/年度變化：母分類含其子分類，子分類只算自身 */
export function categorySeries(
  transactions: Transaction[],
  accounts: Account[],
  categories: CategoryItem[],
  categoryName: string,
  txType: 'income' | 'expense',
  currency: string,
  granularity: 'month' | 'year',
): CategorySeriesPoint[] {
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const target = categories.find((c) => c.name === categoryName)
  const names = new Set<string>([categoryName])
  if (target && !target.parentId) {
    for (const c of categories) if (c.parentId === target.id) names.add(c.name)
  }
  const map = new Map<string, CategorySeriesPoint>()
  for (const tx of transactions) {
    if (tx.type !== txType || !names.has(tx.category)) continue
    if (!/^\d{4}-\d{2}/.test(tx.date) || txCurrency(tx, byId) !== currency) continue
    const period = granularity === 'month' ? tx.date.slice(0, 7) : tx.date.slice(0, 4)
    const entry = map.get(period) ?? { period, total: 0, count: 0 }
    entry.total += tx.amount
    entry.count += 1
    map.set(period, entry)
  }
  return [...map.values()]
    .map((e) => ({ ...e, total: round2(e.total) }))
    .sort((a, b) => a.period.localeCompare(b.period))
}

/** 母分類底下子分類占比（圓餅圖鑽取）；直接記在母分類的舊紀錄列為「（母分類本身）」 */
export function categoryChildShares(
  transactions: Transaction[],
  accounts: Account[],
  categories: CategoryItem[],
  periodPrefix: string,
  txType: 'income' | 'expense',
  currency: string,
  motherName: string,
): CategoryShare[] {
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const mother = categories.find((c) => c.name === motherName)
  const childNames = new Set(
    mother ? categories.filter((c) => c.parentId === mother.id).map((c) => c.name) : [],
  )
  const map = new Map<string, { total: number; count: number }>()
  let sum = 0
  for (const tx of transactions) {
    if (tx.type !== txType || !tx.date.startsWith(periodPrefix)) continue
    if (txCurrency(tx, byId) !== currency) continue
    const name = childNames.has(tx.category)
      ? tx.category
      : tx.category === motherName
        ? `${motherName}（本身）`
        : null
    if (!name) continue
    const entry = map.get(name) ?? { total: 0, count: 0 }
    entry.total += tx.amount
    entry.count += 1
    sum += tx.amount
    map.set(name, entry)
  }
  return [...map.entries()]
    .map(([name, e]) => ({
      name,
      total: round2(e.total),
      count: e.count,
      ratio: sum > 0 ? e.total / sum : 0,
    }))
    .sort((a, b) => b.total - a.total)
}
