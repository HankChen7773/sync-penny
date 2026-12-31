import { describe, expect, it } from 'vitest'
import {
  categorySeries,
  categoryShares,
  lastMonthsTrend,
  netWorthTrend,
  periodBalances,
} from '../lib/analysis'
import type { Account, CategoryItem, Transaction } from '../types'

const accounts: Account[] = [
  { id: 'cash', name: '現金', kind: 'physical', legacyParentId: '', type: 'asset', initialBalance: 1000, currency: 'TWD', isArchived: false, note: '' },
  { id: 'card', name: '信用卡', kind: 'physical', legacyParentId: '', type: 'liability', initialBalance: 200, currency: 'TWD', isArchived: false, note: '' },
  { id: 'usd', name: '美金', kind: 'physical', legacyParentId: '', type: 'asset', initialBalance: 100, currency: 'USD', isArchived: false, note: '' },
]
const categories: CategoryItem[] = [
  { id: 'food', name: '飲食', parentId: '', txType: 'expense', isArchived: false, sortOrder: 1 },
  { id: 'lunch', name: '午餐', parentId: 'food', txType: 'expense', isArchived: false, sortOrder: 2 },
  { id: 'salary', name: '薪資', parentId: '', txType: 'income', isArchived: false, sortOrder: 3 },
]
const tx = (patch: Partial<Transaction>): Transaction => ({
  id: Math.random().toString(),
  date: '2026-12-01',
  type: 'expense',
  category: '午餐',
  amount: 100,
  accountId: 'cash',
  virtualAccountId: '',
  toAccountId: '',
  toVirtualAccountId: '',
  note: '',
  createdAt: '',
  relatedId: '',
  synced: true,
  syncState: 'synced',
  currency: 'TWD',
  toCurrency: '',
  ...patch,
})
const txs: Transaction[] = [
  tx({ date: '2026-11-05', type: 'income', category: '薪資', amount: 5000 }),
  tx({ date: '2026-11-06', amount: 300 }),
  tx({ date: '2026-12-01', amount: 200 }),
  tx({ date: '2026-12-02', type: 'income', category: '薪資', amount: 5000 }),
  tx({ date: '2026-12-03', type: 'transfer', category: '轉帳', amount: 999, toAccountId: 'card' }),
  tx({ date: '2027-01-01', amount: 50, accountId: 'usd', currency: 'USD' }),
]

describe('periodBalances 月/年度結餘', () => {
  it('月結餘：收入-支出、轉帳不計、依幣別分開', () => {
    const rows = periodBalances(txs, accounts, 'month')
    expect(rows).toContainEqual({ period: '2026-11', currency: 'TWD', income: 5000, expense: 300, balance: 4700, count: 2 })
    expect(rows).toContainEqual({ period: '2026-12', currency: 'TWD', income: 5000, expense: 200, balance: 4800, count: 2 })
    expect(rows).toContainEqual({ period: '2027-01', currency: 'USD', income: 0, expense: 50, balance: -50, count: 1 })
  })
  it('年結餘跨月加總', () => {
    const rows = periodBalances(txs, accounts, 'year')
    expect(rows.find((r) => r.period === '2026')).toMatchObject({ income: 10000, expense: 500, balance: 9500 })
  })
})

describe('categoryShares 分類占比', () => {
  it('子分類歸母分類、占比正確', () => {
    const shares = categoryShares(txs, accounts, categories, '2026-12', 'expense', 'TWD')
    expect(shares).toEqual([{ name: '飲食', total: 200, count: 1, ratio: 1 }])
  })
})

describe('lastMonthsTrend 近12個月', () => {
  it('補零並依序排列', () => {
    const points = lastMonthsTrend(txs, accounts, 'TWD', '2026-12', 12)
    expect(points).toHaveLength(12)
    expect(points[0].month).toBe('2026-01')
    expect(points[10]).toMatchObject({ month: '2026-11', balance: 4700 })
    expect(points[11]).toMatchObject({ month: '2026-12', income: 5000, expense: 200 })
  })
})

describe('netWorthTrend 淨資產走勢', () => {
  it('起始淨資產含負債扣項，逐月累計、轉帳還款淨額正確', () => {
    const trend = netWorthTrend(txs, accounts, 'TWD')
    // 起始 1000-200=800；11月 +4700=5500；12月 +4800，轉帳現金->信用卡還款 999 淨資產不變
    expect(trend).toEqual([
      { month: '2026-11', netWorth: 5500 },
      { month: '2026-12', netWorth: 10300 },
    ])
  })
})

describe('categorySeries 分類變化', () => {
  it('母分類含子分類，月與年都正確', () => {
    expect(categorySeries(txs, accounts, categories, '飲食', 'expense', 'TWD', 'month')).toEqual([
      { period: '2026-11', total: 300, count: 1 },
      { period: '2026-12', total: 200, count: 1 },
    ])
    expect(categorySeries(txs, accounts, categories, '飲食', 'expense', 'TWD', 'year')).toEqual([
      { period: '2026', total: 500, count: 2 },
    ])
  })
})

import { categoryChildShares } from '../lib/analysis'
describe('categoryChildShares 圓餅鑽取', () => {
  it('母分類展開子分類，母分類本身舊紀錄獨立列', () => {
    const rows = categoryChildShares(
      [...txs, tx({ date: '2026-12-05', category: '飲食', amount: 100 })],
      accounts, categories, '2026-12', 'expense', 'TWD', '飲食',
    )
    expect(rows).toEqual([
      { name: '午餐', total: 200, count: 1, ratio: 2 / 3 },
      { name: '飲食（本身）', total: 100, count: 1, ratio: 1 / 3 },
    ])
  })
})
