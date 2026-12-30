import type { Account, CategoryItem, Transaction } from './types'

/**
 * 總金額彙總表（項目 11）。
 *
 * 原本帳戶餘額、分類總額散在各頁面各自 reduce，雖然有 useMemo，
 * 但每次 transactions 變動仍要多處重算。這裡改成單次掃描算出全部彙總，
 * App 以 useMemo 快取（deps 不變就不重算，進出頁面不會重算），
 * 並同步一份到 Google Sheet 的 Summary 分頁，隨時可查、不用打開 App 重算。
 */

export interface CurrencySummary {
  currency: string
  assets: number
  liabilities: number
  netWorth: number
}

export interface CategoryTotal {
  txType: string
  category: string
  currency: string
  total: number
  count: number
}

export interface AccountPairTotal {
  physicalId: string
  /** 空字串 = 無虛擬帳戶（未分配） */
  virtualId: string
  currency: string
  balance: number
  count: number
}

export interface Aggregates {
  /**
   * 每個帳戶的目前餘額（期初 + 交易），轉帳以匯率換算轉入金額。
   * 注意：虛擬帳戶的 accountBalances 是跨幣別直接相加的單一數字，不可當餘額顯示；
   * 虛擬餘額一律用 pairTotals 依幣別分列。
   */
  accountBalances: Map<string, number>
  /** 依幣別分開的資產/負債/淨資產（不同幣別不直接相加） */
  byCurrency: CurrencySummary[]
  /** 分類總額（依類型+分類+幣別） */
  categoryTotals: CategoryTotal[]
  /**
   * 實體×虛擬配對統計：依交易上的實體/虛擬標籤彙總。
   * 虛擬帳戶跨實體總額 = 同 virtualId 各列加總（同幣別）；
   * 實體帳戶底下的虛擬分配 = 同 physicalId 各列。
   */
  pairTotals: AccountPairTotal[]
  /**
   * 實體帳戶對帳餘額：
   * actual（實際餘額）= 起始 + 收入-支出 + 轉入-轉出（不含同一實體間轉帳）
   * split（分帳餘額）= 起始 + 無虛擬標籤的收入-支出 + 無虛擬標籤側的轉入-轉出（含同一實體間轉帳）
   * virtualTotal（虛擬餘額）= 有虛擬標籤的收入-支出 + 有虛擬標籤側的轉入-轉出
   * allocatedTotal = split + virtualTotal，應與 actual 相等，不等代表資料不一致
   */
  reconciliation: Map<
    string,
    { actual: number; split: number; virtualTotal: number; allocatedTotal: number }
  >
}

export function txCurrency(tx: Transaction, accountsById: Map<string, Account>): string {
  return tx.currency || accountsById.get(tx.accountId)?.currency || 'TWD'
}

export function txToAmount(tx: Transaction): number {
  if (tx.toAmount !== undefined && Number.isFinite(tx.toAmount)) return tx.toAmount
  const rate = tx.exchangeRate && tx.exchangeRate > 0 ? tx.exchangeRate : 1
  return Math.round(tx.amount * rate * 100) / 100
}

export function computeAggregates(
  accounts: Account[],
  _categories: CategoryItem[],
  transactions: Transaction[],
): Aggregates {
  const accountsById = new Map(accounts.map((a) => [a.id, a]))
  const accountBalances = new Map<string, number>()
  for (const acc of accounts)
    accountBalances.set(acc.id, acc.kind === 'virtual' ? 0 : acc.initialBalance)

  const categoryMap = new Map<string, CategoryTotal>()
  const pairMap = new Map<string, AccountPairTotal>()
  const addPair = (physicalId: string, virtualId: string, delta: number, currency: string) => {
    if (!physicalId) return
    const key = `${physicalId}::${virtualId}::${currency}`
    const entry = pairMap.get(key)
    if (entry) {
      entry.balance += delta
      entry.count += 1
    } else {
      pairMap.set(key, { physicalId, virtualId, currency, balance: delta, count: 1 })
    }
  }

  // 負債帳戶餘額以正數記錄欠款：資產轉入 = 還款，欠款扣抵；
  // 負債支出（刷卡）欠款增加、收入/還款欠款減少，方向與資產帳戶相反。
  const signOf = (accountId: string) =>
    accountsById.get(accountId)?.type === 'liability' ? -1 : 1

  for (const tx of transactions) {
    if (tx.type === 'transfer') {
      const fromDelta = -tx.amount * signOf(tx.accountId)
      const toDelta = txToAmount(tx) * signOf(tx.toAccountId || '')
      addPair(tx.accountId, tx.virtualAccountId || '', fromDelta, txCurrency(tx, accountsById))
      if (tx.toAccountId) {
        addPair(
          tx.toAccountId,
          tx.toVirtualAccountId || '',
          toDelta,
          tx.toCurrency || accountsById.get(tx.toAccountId)?.currency || 'TWD',
        )
      }
      accountBalances.set(tx.accountId, (accountBalances.get(tx.accountId) ?? 0) + fromDelta)
      if (tx.virtualAccountId) {
        accountBalances.set(
          tx.virtualAccountId,
          (accountBalances.get(tx.virtualAccountId) ?? 0) + fromDelta,
        )
      }
      if (tx.toAccountId) {
        accountBalances.set(
          tx.toAccountId,
          (accountBalances.get(tx.toAccountId) ?? 0) + toDelta,
        )
      }
      if (tx.toVirtualAccountId) {
        accountBalances.set(
          tx.toVirtualAccountId,
          (accountBalances.get(tx.toVirtualAccountId) ?? 0) + toDelta,
        )
      }
    } else {
      const delta = (tx.type === 'income' ? tx.amount : -tx.amount) * signOf(tx.accountId)
      addPair(tx.accountId, tx.virtualAccountId || '', delta, txCurrency(tx, accountsById))
      accountBalances.set(tx.accountId, (accountBalances.get(tx.accountId) ?? 0) + delta)
      if (tx.virtualAccountId) {
        accountBalances.set(
          tx.virtualAccountId,
          (accountBalances.get(tx.virtualAccountId) ?? 0) + delta,
        )
      }
      const currency = txCurrency(tx, accountsById)
      const key = `${tx.type}::${tx.category}::${currency}`
      const entry = categoryMap.get(key)
      if (entry) {
        entry.total += tx.amount
        entry.count += 1
      } else {
        categoryMap.set(key, {
          txType: tx.type,
          category: tx.category,
          currency,
          total: tx.amount,
          count: 1,
        })
      }
    }
  }

  const currencyMap = new Map<string, CurrencySummary>()
  for (const acc of accounts) {
    if (acc.isArchived || acc.kind === 'virtual') continue // 淨資產只算實體帳戶，虛擬是標籤統計
    const currency = acc.currency || 'TWD'
    let entry = currencyMap.get(currency)
    if (!entry) {
      entry = { currency, assets: 0, liabilities: 0, netWorth: 0 }
      currencyMap.set(currency, entry)
    }
    // 淨資產只用實際餘額（1.1），不重複加總分帳/虛擬餘額；虛擬帳戶不納入
    const bal = accountBalances.get(acc.id) ?? acc.initialBalance
    if (acc.type === 'liability') entry.liabilities -= bal // 負債為扣項：餘額以正數記錄欠款，彙總時扣除
    else entry.assets += bal
  }
  for (const entry of currencyMap.values()) {
    entry.netWorth = entry.assets + entry.liabilities
  }
  const byCurrency = Array.from(currencyMap.values()).sort((a, b) =>
    a.currency === 'TWD' ? -1 : b.currency === 'TWD' ? 1 : a.currency.localeCompare(b.currency),
  )

  const categoryTotals = Array.from(categoryMap.values()).sort(
    (a, b) => a.txType.localeCompare(b.txType) || b.total - a.total,
  )

  const pairTotals = Array.from(pairMap.values()).sort(
    (a, b) =>
      a.physicalId.localeCompare(b.physicalId) || b.balance - a.balance,
  )

  const reconciliation = new Map<
    string,
    { actual: number; split: number; virtualTotal: number; allocatedTotal: number }
  >()
  for (const acc of accounts) {
    if (acc.kind !== 'physical') continue
    reconciliation.set(acc.id, {
      actual: acc.initialBalance,
      split: acc.initialBalance,
      virtualTotal: 0,
      allocatedTotal: 0,
    })
  }
  for (const tx of transactions) {
    if (tx.type === 'transfer') {
      const sides = [
        { physicalId: tx.accountId, virtualId: tx.virtualAccountId || '', delta: -tx.amount * signOf(tx.accountId) },
        ...(tx.toAccountId
          ? [{ physicalId: tx.toAccountId, virtualId: tx.toVirtualAccountId || '', delta: txToAmount(tx) * signOf(tx.toAccountId) }]
          : []),
      ]
      const samePhysical = tx.toAccountId === tx.accountId
      for (const side of sides) {
        const entry = reconciliation.get(side.physicalId)
        if (!entry) continue
        if (!samePhysical) entry.actual += side.delta
        if (side.virtualId) entry.virtualTotal += side.delta
        else entry.split += side.delta
      }
    } else {
      const entry = reconciliation.get(tx.accountId)
      if (!entry) continue
      const delta = (tx.type === 'income' ? tx.amount : -tx.amount) * signOf(tx.accountId)
      entry.actual += delta
      if (tx.virtualAccountId) entry.virtualTotal += delta
      else entry.split += delta
    }
  }
  for (const entry of reconciliation.values()) {
    entry.allocatedTotal = entry.split + entry.virtualTotal
  }
  return { accountBalances, byCurrency, categoryTotals, pairTotals, reconciliation }
}
