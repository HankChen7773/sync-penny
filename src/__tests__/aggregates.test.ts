import { describe, expect, it } from 'vitest'
import { computeAggregates, txCurrency, txToAmount } from '../aggregates'
import type { Account, Transaction } from '../types'

let seq = 0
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
function tx(partial: Partial<Transaction> & { accountId: string }): Transaction {
  seq += 1
  return {
    id: `TX-${seq}`,
    date: '2026-12-01',
    type: 'expense',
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

const cash = acc({ id: 'cash', initialBalance: 1000 })
const bankUsd = acc({ id: 'bank-usd', initialBalance: 500, currency: 'USD' })
const card = acc({ id: 'card', type: 'liability', initialBalance: 200 })
const virtA = acc({ id: 'virt-a', kind: 'virtual', currency: '' })
const virtB = acc({ id: 'virt-b', kind: 'virtual', currency: '', type: 'liability' })

describe('computeAggregates 淨資產', () => {
  it('只算實體帳戶：虛擬標籤不重複計入、封存帳戶排除', () => {
    const archived = acc({ id: 'old', initialBalance: 9999, isArchived: true })
    const agg = computeAggregates(
      [cash, bankUsd, card, virtA, archived],
      [],
      [
        tx({ accountId: 'cash', type: 'income', amount: 300, virtualAccountId: 'virt-a' }),
        tx({ accountId: 'cash', type: 'expense', amount: 100 }),
        tx({ accountId: 'old', type: 'income', amount: 1 }),
      ],
    )
    // TWD：cash 1000+300-100=1200 資產；card 欠款 200 為負債扣項
    // USD：500。封存 old 的 9999+1 不計；虛擬 virt-a 的 300 不重複計
    expect(agg.byCurrency).toEqual([
      { currency: 'TWD', assets: 1200, liabilities: -200, netWorth: 1000 },
      { currency: 'USD', assets: 500, liabilities: 0, netWorth: 500 },
    ])
  })

  it('TWD 排第一，其餘幣別依字母排序；不同幣別不相加', () => {
    const jpy = acc({ id: 'jpy', initialBalance: 10000, currency: 'JPY' })
    const agg = computeAggregates([jpy, bankUsd, cash], [], [])
    expect(agg.byCurrency.map((c) => c.currency)).toEqual(['TWD', 'JPY', 'USD'])
  })

  it('空帳戶清單回傳空彙總', () => {
    const agg = computeAggregates([], [], [])
    expect(agg.byCurrency).toEqual([])
    expect(agg.pairTotals).toEqual([])
    expect(agg.categoryTotals).toEqual([])
    expect(agg.accountBalances.size).toBe(0)
    expect(agg.reconciliation.size).toBe(0)
  })

  it('虛擬帳戶起始金額不計入 accountBalances（固定從 0 起算）', () => {
    const virtWithInit = acc({ id: 'v', kind: 'virtual', currency: '', initialBalance: 777 })
    const agg = computeAggregates([cash, virtWithInit], [], [])
    expect(agg.accountBalances.get('v')).toBe(0)
    expect(agg.accountBalances.get('cash')).toBe(1000)
  })
})

describe('負債帳戶符號慣例（正數 = 欠款）', () => {
  it('負債支出欠款增加、負債收入欠款減少', () => {
    const agg = computeAggregates(
      [card],
      [],
      [
        tx({ accountId: 'card', type: 'expense', amount: 300 }),
        tx({ accountId: 'card', type: 'income', amount: 50 }),
      ],
    )
    expect(agg.accountBalances.get('card')).toBe(200 + 300 - 50)
    expect(agg.byCurrency[0].netWorth).toBe(-450)
  })

  it('資產轉入負債 = 還款扣抵；負債轉出到資產 = 欠款增加', () => {
    const repay = computeAggregates(
      [cash, card],
      [],
      [tx({ accountId: 'cash', type: 'transfer', amount: 200, toAccountId: 'card', toAmount: 200 })],
    )
    expect(repay.accountBalances.get('cash')).toBe(800)
    expect(repay.accountBalances.get('card')).toBe(0)

    const borrow = computeAggregates(
      [cash, card],
      [],
      [tx({ accountId: 'card', type: 'transfer', amount: 150, toAccountId: 'cash', toAmount: 150 })],
    )
    expect(borrow.accountBalances.get('cash')).toBe(1150)
    expect(borrow.accountBalances.get('card')).toBe(350)
  })

  it('負債虛擬標籤同方向：刷卡標籤欠款增加', () => {
    const agg = computeAggregates(
      [card, virtB],
      [],
      [tx({ accountId: 'card', type: 'expense', amount: 80, virtualAccountId: 'virt-b' })],
    )
    const pair = agg.pairTotals.find((p) => p.virtualId === 'virt-b')
    expect(pair?.balance).toBe(80)
    expect(agg.accountBalances.get('virt-b')).toBe(80)
  })
})

describe('pairTotals（實體×虛擬×幣別）', () => {
  it('同一虛擬帳戶在不同實體/幣別下分列，不跨幣別相加', () => {
    const agg = computeAggregates(
      [cash, bankUsd, virtA],
      [],
      [
        tx({ accountId: 'cash', type: 'income', amount: 30000, virtualAccountId: 'virt-a', currency: 'TWD' }),
        tx({ accountId: 'bank-usd', type: 'income', amount: 1000, virtualAccountId: 'virt-a', currency: 'USD' }),
        tx({ accountId: 'cash', type: 'expense', amount: 500 }),
      ],
    )
    const virtRows = agg.pairTotals.filter((p) => p.virtualId === 'virt-a')
    expect(virtRows).toHaveLength(2)
    expect(virtRows).toContainEqual(
      expect.objectContaining({ physicalId: 'cash', currency: 'TWD', balance: 30000 }),
    )
    expect(virtRows).toContainEqual(
      expect.objectContaining({ physicalId: 'bank-usd', currency: 'USD', balance: 1000 }),
    )
    // 無標籤部分以 virtualId '' 分列
    expect(agg.pairTotals).toContainEqual(
      expect.objectContaining({ physicalId: 'cash', virtualId: '', balance: -500 }),
    )
  })

  it('轉帳兩側各記一列，轉入側用轉入幣別與轉入金額', () => {
    const agg = computeAggregates(
      [cash, bankUsd, virtA],
      [],
      [
        tx({
          accountId: 'cash',
          type: 'transfer',
          amount: 32000,
          currency: 'TWD',
          virtualAccountId: 'virt-a',
          toAccountId: 'bank-usd',
          toCurrency: 'USD',
          exchangeRate: 0.03125,
          toAmount: 1000,
          toVirtualAccountId: 'virt-a',
        }),
      ],
    )
    expect(agg.pairTotals).toContainEqual(
      expect.objectContaining({ physicalId: 'cash', virtualId: 'virt-a', currency: 'TWD', balance: -32000 }),
    )
    expect(agg.pairTotals).toContainEqual(
      expect.objectContaining({ physicalId: 'bank-usd', virtualId: 'virt-a', currency: 'USD', balance: 1000 }),
    )
  })

  it('同組多筆累加 balance 與 count', () => {
    const agg = computeAggregates(
      [cash, virtA],
      [],
      [
        tx({ accountId: 'cash', type: 'income', amount: 100, virtualAccountId: 'virt-a' }),
        tx({ accountId: 'cash', type: 'expense', amount: 30, virtualAccountId: 'virt-a' }),
      ],
    )
    expect(agg.pairTotals).toEqual([
      { physicalId: 'cash', virtualId: 'virt-a', currency: 'TWD', balance: 70, count: 2 },
    ])
  })
})

describe('reconciliation 三餘額對帳', () => {
  it('實際 = 無標籤分帳 + 虛擬標籤總額（含同實體內分帳轉帳）', () => {
    const agg = computeAggregates(
      [cash, virtA, virtB],
      [],
      [
        tx({ accountId: 'cash', type: 'income', amount: 500, virtualAccountId: 'virt-a' }),
        tx({ accountId: 'cash', type: 'expense', amount: 200 }),
        // 同實體內虛擬 A 換 B：實際餘額不變，標籤間移動
        tx({
          accountId: 'cash',
          type: 'transfer',
          amount: 100,
          virtualAccountId: 'virt-a',
          toAccountId: 'cash',
          toVirtualAccountId: 'virt-b',
          toAmount: 100,
        }),
        // 無標籤轉到虛擬：實際不變，分帳減少、虛擬增加
        tx({
          accountId: 'cash',
          type: 'transfer',
          amount: 50,
          toAccountId: 'cash',
          toVirtualAccountId: 'virt-a',
          toAmount: 50,
        }),
      ],
    )
    const rec = agg.reconciliation.get('cash')!
    expect(rec.actual).toBe(1000 + 500 - 200)
    expect(rec.split).toBe(1000 - 200 - 50)
    expect(rec.virtualTotal).toBe(500 - 100 + 100 + 50)
    expect(rec.allocatedTotal).toBe(rec.actual)
  })

  it('跨實體轉帳與負債帳戶也對得上', () => {
    const agg = computeAggregates(
      [cash, card, virtA],
      [],
      [
        tx({ accountId: 'card', type: 'expense', amount: 300, virtualAccountId: 'virt-a' }),
        tx({
          accountId: 'cash',
          type: 'transfer',
          amount: 200,
          toAccountId: 'card',
          toAmount: 200,
          toVirtualAccountId: 'virt-a',
        }),
      ],
    )
    for (const rec of agg.reconciliation.values()) {
      expect(rec.allocatedTotal).toBe(rec.actual)
    }
    expect(agg.reconciliation.get('cash')!.actual).toBe(800)
    expect(agg.reconciliation.get('card')!.actual).toBe(200 + 300 - 200)
  })

  it('虛擬帳戶不進 reconciliation', () => {
    const agg = computeAggregates([cash, virtA], [], [])
    expect([...agg.reconciliation.keys()]).toEqual(['cash'])
  })
})

describe('txToAmount / txCurrency / categoryTotals', () => {
  it('toAmount 有值優先；無值以匯率計算並四捨五入到分', () => {
    expect(txToAmount(tx({ accountId: 'cash', amount: 100, toAmount: 999, exchangeRate: 2 }))).toBe(999)
    expect(txToAmount(tx({ accountId: 'cash', amount: 100, exchangeRate: 0.03125 }))).toBe(3.13)
    expect(txToAmount(tx({ accountId: 'cash', amount: 100 }))).toBe(100)
  })

  it('匯率異常（0/負數）退回 1；toAmount NaN 退回匯率計算', () => {
    expect(txToAmount(tx({ accountId: 'cash', amount: 100, exchangeRate: 0 }))).toBe(100)
    expect(txToAmount(tx({ accountId: 'cash', amount: 100, exchangeRate: -2 }))).toBe(100)
    expect(txToAmount(tx({ accountId: 'cash', amount: 100, toAmount: NaN, exchangeRate: 2 }))).toBe(200)
  })

  it('txCurrency：交易幣別優先，空值退回帳戶幣別，再退回 TWD', () => {
    const byId = new Map([[bankUsd.id, bankUsd]])
    expect(txCurrency(tx({ accountId: 'bank-usd', currency: 'JPY' }), byId)).toBe('JPY')
    expect(txCurrency(tx({ accountId: 'bank-usd', currency: '' }), byId)).toBe('USD')
    expect(txCurrency(tx({ accountId: 'ghost', currency: '' }), byId)).toBe('TWD')
  })

  it('categoryTotals 依類型+分類+幣別分組，轉帳不計', () => {
    const agg = computeAggregates(
      [cash, bankUsd],
      [],
      [
        tx({ accountId: 'cash', type: 'expense', category: '午餐', amount: 100 }),
        tx({ accountId: 'cash', type: 'expense', category: '午餐', amount: 50 }),
        tx({ accountId: 'bank-usd', type: 'expense', category: '午餐', amount: 10, currency: 'USD' }),
        tx({ accountId: 'cash', type: 'income', category: '午餐', amount: 20 }),
        tx({ accountId: 'cash', type: 'transfer', category: '轉帳', amount: 999, toAccountId: 'bank-usd', toAmount: 30 }),
      ],
    )
    expect(agg.categoryTotals).toContainEqual(
      { txType: 'expense', category: '午餐', currency: 'TWD', total: 150, count: 2 },
    )
    expect(agg.categoryTotals).toContainEqual(
      { txType: 'expense', category: '午餐', currency: 'USD', total: 10, count: 1 },
    )
    expect(agg.categoryTotals.some((c) => c.txType === 'transfer')).toBe(false)
  })
})
