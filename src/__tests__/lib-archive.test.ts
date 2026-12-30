import { describe, expect, it } from 'vitest'
import { computeAggregates } from '../aggregates'
import { archiveProblems, archivedNonZeroProblems } from '../lib/archive'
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
let seq = 0
function tx(partial: Partial<Transaction> & { accountId: string }): Transaction {
  seq += 1
  return {
    id: `TX-${seq}`,
    date: '2026-12-01',
    type: 'income',
    category: '其他',
    amount: 0,
    note: '',
    createdAt: '2026-12-01 00:00:00',
    synced: true,
    syncState: 'synced',
    currency: 'TWD',
    ...partial,
  }
}
function rule(partial: Partial<RecurringRule> & { id: string }): RecurringRule {
  return {
    txType: 'expense', category: '房租', amount: 1000, accountId: 'cash',
    dayOfMonth: 15, note: '', lastPostedMonth: '', isActive: true, ...partial,
  }
}

const cash = acc({ id: 'cash', name: '現金' })
const bankUsd = acc({ id: 'bank', name: '美金戶', currency: 'USD' })
const virtA = acc({ id: 'virt-a', name: '旅遊', kind: 'virtual', currency: '' })
const virtB = acc({ id: 'virt-b', name: '預備金', kind: 'virtual', currency: '' })

describe('archiveProblems', () => {
  it('實體餘額歸零、無虛擬分配、無排程引用 → 可封存', () => {
    const agg = computeAggregates([cash, virtA], [], [])
    expect(archiveProblems(cash, agg, [])).toEqual([])
  })

  it('實體實際餘額未歸零擋下（含起始金額）', () => {
    const withInitial = acc({ id: 'cash', name: '現金', initialBalance: 500 })
    const agg = computeAggregates([withInitial], [], [])
    expect(archiveProblems(withInitial, agg, [])).toEqual(['實際餘額 $500 未歸零'])
  })

  it('虛擬分配未歸零擋下（實際餘額已歸零時仍擋）', () => {
    // 收入 100 標虛擬、支出 100 無標籤：實際 0，虛擬分配 +100
    const agg = computeAggregates([cash, virtA], [], [
      tx({ accountId: 'cash', type: 'income', amount: 100, virtualAccountId: 'virt-a' }),
      tx({ accountId: 'cash', type: 'expense', amount: 100 }),
    ])
    expect(archiveProblems(cash, agg, [])).toEqual(['虛擬分配 TWD $100 未歸零'])
  })

  it('啟用中排程引用擋下（轉出與轉入都算），暫停不算', () => {
    const agg = computeAggregates([cash], [], [])
    const rules = [
      rule({ id: 'r1', accountId: 'cash' }),
      rule({ id: 'r2', accountId: 'other', toAccountId: 'cash', txType: 'transfer' }),
      rule({ id: 'r3', accountId: 'cash', isActive: false }),
    ]
    expect(archiveProblems(cash, agg, rules)).toEqual([
      '尚有 2 條啟用中排程引用此帳戶，請先暫停或改帳戶',
    ])
  })

  it('虛擬帳戶依幣別分列檢查，不跨幣別相加', () => {
    const agg = computeAggregates([cash, bankUsd, virtA], [], [
      tx({ accountId: 'cash', type: 'income', amount: 100, virtualAccountId: 'virt-a' }),
      tx({ accountId: 'bank', type: 'income', amount: 50, virtualAccountId: 'virt-a', currency: 'USD' }),
    ])
    const problems = archiveProblems(virtA, agg, [])
    expect(problems).toHaveLength(2)
    expect(problems).toContain('TWD 餘額 $100 未歸零')
    expect(problems).toContain('USD 餘額 $50 未歸零')
  })

  it('虛擬帳戶歸零可封存（現況：封存虛擬不查排程引用）', () => {
    const agg = computeAggregates([cash, virtA], [], [])
    expect(archiveProblems(virtA, agg, [rule({ id: 'r1', virtualAccountId: 'virt-a' })])).toEqual([])
  })

  // 第三輪第 8 項淨額抵銷已修：逐組檢查，個別標籤正負不得抵銷。
  it('同幣別虛擬 A +100、B -100 不抵銷，實體不可封存', () => {
    const agg = computeAggregates([cash, virtA, virtB], [], [
      tx({ accountId: 'cash', type: 'income', amount: 100, virtualAccountId: 'virt-a' }),
      tx({ accountId: 'cash', type: 'expense', amount: 100, virtualAccountId: 'virt-b' }),
    ])
    expect(archiveProblems(cash, agg, [])).toEqual([
      '虛擬分配 TWD $100 未歸零',
      '虛擬分配 TWD -$100 未歸零',
    ])
  })

  it('同一虛擬跨實體 +100/-100 不抵銷，虛擬不可封存', () => {
    const bank = acc({ id: 'bank2', name: '銀行' })
    const agg = computeAggregates([cash, bank, virtA], [], [
      tx({ accountId: 'cash', type: 'income', amount: 100, virtualAccountId: 'virt-a' }),
      tx({ accountId: 'bank2', type: 'expense', amount: 100, virtualAccountId: 'virt-a' }),
    ])
    expect(archiveProblems(virtA, agg, [])).toEqual([
      'TWD 餘額 -$100 未歸零',
      'TWD 餘額 $100 未歸零',
    ])
  })
})

describe('archivedNonZeroProblems', () => {
  it('封存實體餘額非零列出帳戶名；未封存不列', () => {
    const archived = acc({ id: 'old', name: '舊帳戶', initialBalance: 300, isArchived: true })
    const agg = computeAggregates([cash, archived], [], [
      tx({ accountId: 'cash', type: 'income', amount: 999 }),
    ])
    expect(archivedNonZeroProblems([cash, archived], agg)).toEqual([
      '「舊帳戶」實際餘額 $300',
    ])
  })

  it('封存虛擬分配非零列出；全歸零回空陣列', () => {
    const archivedVirt = acc({ id: 'virt-a', name: '旅遊', kind: 'virtual', currency: '', isArchived: true })
    const agg = computeAggregates([cash, archivedVirt], [], [
      tx({ accountId: 'cash', type: 'income', amount: 100, virtualAccountId: 'virt-a' }),
      tx({ accountId: 'cash', type: 'expense', amount: 100 }),
    ])
    expect(archivedNonZeroProblems([cash, archivedVirt], agg)).toEqual([
      '「旅遊」虛擬分配 TWD $100',
    ])
    const aggZero = computeAggregates([cash, archivedVirt], [], [])
    expect(archivedNonZeroProblems([cash, archivedVirt], aggZero)).toEqual([])
  })
})
