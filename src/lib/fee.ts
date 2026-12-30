import type { Transaction } from '../types'

/** 手續費附屬紀錄 ID：FEE-<主轉帳ID>，靠 ID 辨識不靠分類名稱 */
export function feeTxId(mainTxId: string): string {
  return `FEE-${mainTxId}`
}

/** 是否為手續費附屬紀錄（ID 前綴或 relatedId 指向主轉帳；主紀錄不存在的孤兒不算鎖定） */
export function isFeeTx(tx: Transaction, all: Transaction[]): boolean {
  if (tx.type !== 'expense' || !tx.relatedId) return false
  if (!all.some((t) => t.id === tx.relatedId && t.type === 'transfer')) return false
  return tx.id === feeTxId(tx.relatedId) || tx.id.startsWith('FEE-') || tx.category === '手續費'
}

/** 找主轉帳的手續費附屬紀錄（靠 ID/relatedId，不靠分類名稱） */
export function findFeeTx(all: Transaction[], mainTxId: string): Transaction | undefined {
  return all.find(
    (t) =>
      t.type === 'expense' &&
      t.relatedId === mainTxId &&
      (t.id === feeTxId(mainTxId) || t.id.startsWith('FEE-') || t.category === '手續費'),
  )
}
