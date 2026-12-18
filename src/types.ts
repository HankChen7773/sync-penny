export type TransactionType = 'expense' | 'income'

export interface Transaction {
  id: string
  date: string
  type: TransactionType
  category: string
  amount: number
  paymentMethod: string
  note: string
  createdAt: string
  synced: boolean
}

export interface SyncConfig {
  clientId: string
  spreadsheetId: string
  spreadsheetTitle: string
  sheetName: string
}

export const EXPENSE_CATEGORIES = [
  '餐飲',
  '交通',
  '購物',
  '日用品',
  '娛樂',
  '醫療',
  '房租水電',
  '其他',
] as const

export const INCOME_CATEGORIES = [
  '薪資',
  '獎金',
  '投資',
  '兼職',
  '其他',
] as const

export const PAYMENT_METHODS = [
  '現金',
  '信用卡',
  '行動支付',
  '轉帳',
  '悠遊卡 / 一卡通',
] as const
