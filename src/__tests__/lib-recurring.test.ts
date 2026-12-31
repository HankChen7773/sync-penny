import { describe, expect, it } from 'vitest'
import { planRecurringPosting } from '../lib/recurring'
import type { Account, RecurringRule, Transaction } from '../types'

function acc(partial: Partial<Account> & { id: string }): Account {
  return {
    name: partial.id,
    kind: 'physical',
    type: 'asset',
    initialBalance: 0,
    currency: 'TWD',
    isArchived: false,
    note: '',
    ...partial,
  }
}
function rule(partial: Partial<RecurringRule> & { id: string }): RecurringRule {
  return {
    txType: 'expense',
    category: '房租',
    amount: 1000,
    accountId: 'cash',
    dayOfMonth: 15,
    note: '',
    lastPostedMonth: '',
    isActive: true,
    ...partial,
  }
}
function tx(partial: Partial<Transaction> & { id: string }): Transaction {
  return {
    date: '2026-02-15',
    type: 'expense',
    category: '房租',
    amount: 1000,
    accountId: 'cash',
    note: '',
    createdAt: '2026-02-15 00:00:00',
    synced: true,
    syncState: 'synced',
    currency: 'TWD',
    ...partial,
  }
}

const accounts = [acc({ id: 'cash' }), acc({ id: 'bank', name: '銀行', currency: 'USD' })]
let seq = 0
const idGen = (dateStr: string, kind: string) => `TX-${kind}-${dateStr}-${++seq}`
const opts = { idGen, nowIso: '2026-03-05 09:00:00' }

describe('planRecurringPosting 水位', () => {
  it('每月 31 日：2 月夾到 28 日入帳，3 月未到期水位停在 2 月', () => {
    const r = rule({ id: 'r1', dayOfMonth: 31, lastPostedMonth: '2026-01' })
    const plan = planRecurringPosting([r], [], '2026-03-05', accounts, opts)
    expect(plan.newTxs.map((t) => t.date)).toEqual(['2026-02-28'])
    expect(plan.watermarkByRuleId.get('r1')).toBe('2026-02')
    expect(plan.nextRules[0].lastPostedMonth).toBe('2026-02')
  })

  it('每月 31 日：3/31 開啟補 2 月與 3 月，水位推進到 3 月', () => {
    const r = rule({ id: 'r1', dayOfMonth: 31, lastPostedMonth: '2026-01' })
    const plan = planRecurringPosting([r], [], '2026-03-31', accounts, opts)
    expect(plan.newTxs.map((t) => t.date)).toEqual(['2026-02-28', '2026-03-31'])
    expect(plan.watermarkByRuleId.get('r1')).toBe('2026-03')
  })

  it('當月未到期：不入帳、水位不動', () => {
    const r = rule({ id: 'r1', dayOfMonth: 15, lastPostedMonth: '2026-02' })
    const plan = planRecurringPosting([r], [], '2026-03-10', accounts, opts)
    expect(plan.newTxs).toEqual([])
    expect(plan.watermarkByRuleId.size).toBe(0)
    expect(plan.nextRules[0].lastPostedMonth).toBe('2026-02')
  })

  it('積壓超過 24 個月：先補 24 個月，下次續補', () => {
    const r = rule({ id: 'r1', dayOfMonth: 1, lastPostedMonth: '2023-01' })
    const plan = planRecurringPosting([r], [], '2026-03-15', accounts, opts)
    expect(plan.newTxs).toHaveLength(24)
    expect(plan.newTxs[0].date).toBe('2023-02-01')
    expect(plan.newTxs[23].date).toBe('2025-01-01')
    expect(plan.watermarkByRuleId.get('r1')).toBe('2025-01')
    const again = planRecurringPosting(plan.nextRules, plan.newTxs, '2026-03-15', accounts, opts)
    expect(again.newTxs).toHaveLength(14)
    expect(again.watermarkByRuleId.get('r1')).toBe('2026-03')
  })

  it('已入帳月份不重複，水位照常推進', () => {
    const r = rule({ id: 'r1', dayOfMonth: 15, lastPostedMonth: '2026-01' })
    const existing = tx({ id: 'old', relatedId: 'r1', date: '2026-02-15' })
    const plan = planRecurringPosting([r], [existing], '2026-03-20', accounts, opts)
    expect(plan.newTxs.map((t) => t.date)).toEqual(['2026-03-15'])
    expect(plan.watermarkByRuleId.get('r1')).toBe('2026-03')
  })

  it('全部已入帳：無新交易但水位推進', () => {
    const r = rule({ id: 'r1', dayOfMonth: 15, lastPostedMonth: '2026-01' })
    const existing = [
      tx({ id: 'a', relatedId: 'r1', date: '2026-02-15' }),
      tx({ id: 'b', relatedId: 'r1', date: '2026-03-15' }),
    ]
    const plan = planRecurringPosting([r], existing, '2026-03-20', accounts, opts)
    expect(plan.newTxs).toEqual([])
    expect(plan.watermarkByRuleId.get('r1')).toBe('2026-03')
  })

  it('新規則無水位：只處理當月，不回補歷史', () => {
    const r = rule({ id: 'r1', dayOfMonth: 15, lastPostedMonth: '' })
    const plan = planRecurringPosting([r], [], '2026-03-20', accounts, opts)
    expect(plan.newTxs.map((t) => t.date)).toEqual(['2026-03-15'])
    expect(plan.watermarkByRuleId.get('r1')).toBe('2026-03')
  })

  it('暫停、手動觸發（dayOfMonth null）、金額 0 規則跳過', () => {
    const rules = [
      rule({ id: 'paused', isActive: false, lastPostedMonth: '2026-01' }),
      rule({ id: 'manual', dayOfMonth: null, lastPostedMonth: '2026-01' }),
      rule({ id: 'zero', amount: 0, lastPostedMonth: '2026-01' }),
    ]
    const plan = planRecurringPosting(rules, [], '2026-03-20', accounts, opts)
    expect(plan.newTxs).toEqual([])
    expect(plan.watermarkByRuleId.size).toBe(0)
  })

  it('同實體同虛擬的轉帳規則跳過；同實體不同虛擬可入帳', () => {
    const bad = rule({
      id: 'bad', txType: 'transfer', toAccountId: 'cash', lastPostedMonth: '2026-02',
    })
    const ok = rule({
      id: 'ok', txType: 'transfer', toAccountId: 'cash',
      virtualAccountId: 'virt-a', toVirtualAccountId: 'virt-b', lastPostedMonth: '2026-02',
    })
    const plan = planRecurringPosting([bad, ok], [], '2026-03-20', accounts, opts)
    expect(plan.newTxs).toHaveLength(1)
    expect(plan.newTxs[0].relatedId).toBe('ok')
  })
})

describe('planRecurringPosting 交易內容', () => {
  it('支出：分類、備註、幣別、待同步狀態', () => {
    const r = rule({ id: 'r1', note: '房租', lastPostedMonth: '2026-02' })
    const plan = planRecurringPosting([r], [], '2026-03-20', accounts, opts)
    const t = plan.newTxs[0]
    expect(t).toMatchObject({
      date: '2026-03-15', type: 'expense', category: '房租', amount: 1000,
      accountId: 'cash', note: '[固定] 房租', relatedId: 'r1',
      synced: false, syncState: 'pendingCreate', currency: 'TWD',
      createdAt: '2026-03-05 09:00:00',
    })
  })

  it('轉帳含手續費：產生 FEE 附屬紀錄，匯率換算轉入金額', () => {
    const r = rule({
      id: 'r1', txType: 'transfer', category: '', amount: 100,
      toAccountId: 'bank', exchangeRate: 31.5, fee: 15.005, lastPostedMonth: '2026-02',
    })
    const plan = planRecurringPosting([r], [], '2026-03-20', accounts, opts)
    expect(plan.newTxs).toHaveLength(2)
    const [main, fee] = plan.newTxs
    expect(main).toMatchObject({
      type: 'transfer', category: '轉帳', toAccountId: 'bank',
      currency: 'TWD', toCurrency: 'USD', exchangeRate: 31.5, toAmount: 3150,
    })
    expect(fee.id).toBe(`FEE-${main.id}`)
    expect(fee).toMatchObject({
      type: 'expense', category: '手續費', amount: 15.01,
      relatedId: main.id, accountId: 'cash', currency: 'TWD',
      note: '轉帳至 銀行 手續費',
    })
  })

  it('轉帳無手續費只產生主紀錄；收入幣別依帳戶', () => {
    const r = rule({
      id: 'r1', txType: 'income', category: '月薪', accountId: 'bank',
      lastPostedMonth: '2026-02',
    })
    const plan = planRecurringPosting([r], [], '2026-03-20', accounts, opts)
    expect(plan.newTxs).toHaveLength(1)
    expect(plan.newTxs[0]).toMatchObject({ type: 'income', category: '月薪', currency: 'USD' })
  })
})

import { normalizeLastPostedMonth } from '../lib/recurring'
describe('水位序列號還原', () => {
  it('46357 還原為 2026-12，且 1/1 排程正常補登', () => {
    expect(normalizeLastPostedMonth('46357')).toBe('2026-12')
    expect(normalizeLastPostedMonth('2026-12-01')).toBe('2026-12')
    const r = rule({ id: 'r-serial', dayOfMonth: 1, lastPostedMonth: '46357' })
    const plan = planRecurringPosting([r], [], '2027-01-01', accounts, opts)
    expect(plan.newTxs.map((t) => t.date)).toEqual(['2027-01-01'])
    expect(plan.watermarkByRuleId.get('r-serial')).toBe('2027-01')
  })
})
