import type { Aggregates } from '../aggregates'
import type { Account, RecurringRule } from '../types'
import { formatMoney } from './format'

/**
 * 封存前檢查：實體實際餘額歸零、各虛擬標籤各幣別歸零、無啟用中排程引用；
 * 虛擬帳戶各幣別歸零。回傳未歸零原因清單（空陣列 = 可封存）。
 *
 * 注意（現況紀錄）：虛擬分配目前是「依幣別加總後」才比零，
 * 同幣別下不同虛擬標籤（或同一虛擬跨實體）正負可互相抵銷，
 * 個別標籤未歸零仍可能通過檢查。此為已知淨額抵銷問題（第三輪第 8 項），
 * 本次抽取不修，測試以現況紀錄。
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
  const byCurrency = new Map<string, number>()
  for (const pair of aggregates.pairTotals) {
    const hit =
      acc.kind === 'virtual'
        ? pair.virtualId === acc.id
        : pair.physicalId === acc.id && pair.virtualId !== ''
    if (hit) byCurrency.set(pair.currency, (byCurrency.get(pair.currency) ?? 0) + pair.balance)
  }
  for (const [cur, bal] of byCurrency) {
    if (Math.abs(bal) > 0.005) {
      problems.push(
        acc.kind === 'virtual'
          ? `${cur} 餘額 ${formatMoney(bal, cur)} 未歸零`
          : `虛擬分配 ${cur} ${formatMoney(bal, cur)} 未歸零`,
      )
    }
  }
  return problems
}

/**
 * 啟動 pull 後檢查封存帳戶即時餘額，回傳未歸零問題清單（含帳戶名）。
 * 虛擬分配同樣是依幣別淨額加總（見 archiveProblems 的現況紀錄註解）。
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
    const byCurrency = new Map<string, number>()
    for (const pair of aggregates.pairTotals) {
      const hit =
        acc.kind === 'virtual'
          ? pair.virtualId === acc.id
          : pair.physicalId === acc.id && pair.virtualId !== ''
      if (hit) byCurrency.set(pair.currency, (byCurrency.get(pair.currency) ?? 0) + pair.balance)
    }
    for (const [cur, bal] of byCurrency) {
      if (Math.abs(bal) > 0.005) {
        problems.push(`「${acc.name}」虛擬分配 ${cur} ${formatMoney(bal, cur)}`)
      }
    }
  }
  return problems
}
