import type { Aggregates } from '../aggregates'
import type { Account, RecurringRule } from '../types'
import { formatMoney } from './format'

/**
 * 封存前檢查：實體實際餘額歸零、各虛擬標籤各幣別逐組歸零、無啟用中排程引用；
 * 虛擬帳戶各實體各幣別逐組歸零。回傳未歸零原因清單（空陣列 = 可封存）。
 * 逐組（physical×virtual×currency）檢查絕對值，不依幣別加總，
 * 避免不同標籤正負抵銷後誤判歸零。
 */
export function archiveProblems(
  acc: Account,
  aggregates: Aggregates,
  rules: RecurringRule[],
): string[] {
  const problems: string[] = []
  if (acc.kind === 'physical') {
    const actual = aggregates.reconciliation.get(acc.id)?.actual ?? 0
    if (Math.abs(actual) > 0.005) {
      problems.push(`實際餘額 ${formatMoney(actual, acc.currency)} 未歸零`)
    }
    const activeRules = rules.filter(
      (r) => r.isActive && (r.accountId === acc.id || r.toAccountId === acc.id),
    )
    if (activeRules.length > 0) {
      problems.push(`尚有 ${activeRules.length} 條啟用中排程引用此帳戶，請先暫停或改帳戶`)
    }
  }
  for (const pair of aggregates.pairTotals) {
    const hit =
      acc.kind === 'virtual'
        ? pair.virtualId === acc.id
        : pair.physicalId === acc.id && pair.virtualId !== ''
    if (hit && Math.abs(pair.balance) > 0.005) {
      problems.push(
        acc.kind === 'virtual'
          ? `${pair.currency} 餘額 ${formatMoney(pair.balance, pair.currency)} 未歸零`
          : `虛擬分配 ${pair.currency} ${formatMoney(pair.balance, pair.currency)} 未歸零`,
      )
    }
  }
  return problems
}

/**
 * 啟動 pull 後檢查封存帳戶即時餘額，回傳未歸零問題清單（含帳戶名）。
 * 虛擬分配逐組檢查，不依幣別淨額加總。
 */
export function archivedNonZeroProblems(accs: Account[], aggregates: Aggregates): string[] {
  const problems: string[] = []
  for (const acc of accs) {
    if (!acc.isArchived) continue
    if (acc.kind === 'physical') {
      const actual = aggregates.reconciliation.get(acc.id)?.actual ?? 0
      if (Math.abs(actual) > 0.005) {
        problems.push(`「${acc.name}」實際餘額 ${formatMoney(actual, acc.currency)}`)
      }
    }
    for (const pair of aggregates.pairTotals) {
      const hit =
        acc.kind === 'virtual'
          ? pair.virtualId === acc.id
          : pair.physicalId === acc.id && pair.virtualId !== ''
      if (hit && Math.abs(pair.balance) > 0.005) {
        problems.push(`「${acc.name}」虛擬分配 ${pair.currency} ${formatMoney(pair.balance, pair.currency)}`)
      }
    }
  }
  return problems
}
