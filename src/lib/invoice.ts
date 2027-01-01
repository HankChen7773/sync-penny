import type { CloudInvoice, Transaction } from '../types'

/**
 * 未入帳發票篩選：除了發票表狀態，還要對照交易表。
 * 跨年保留邏輯會清掉前一年度已入帳發票列，下次同步又被撈回成未入帳；
 * 只要交易表已有該發票號碼的入帳紀錄，就不得再顯示為未入帳。
 */
export function unpostedInvoices(
  invoices: CloudInvoice[],
  transactions: Transaction[],
): CloudInvoice[] {
  const postedNumbers = new Set(
    transactions
      .filter((t) => t.relatedId && t.syncState !== 'pendingDelete')
      .map((t) => t.relatedId as string),
  )
  return invoices.filter((inv) => !inv.posted && !postedNumbers.has(inv.invoiceNumber))
}
