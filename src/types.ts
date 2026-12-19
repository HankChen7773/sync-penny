export type TransactionType = 'expense' | 'income' | 'transfer'

export type AccountType = 'cash' | 'bank' | 'ewallet' | 'credit'

export type AccountPolarity = 'asset' | 'liability'

export interface Account {
  id: string
  name: string
  parentId?: string
  polarity: AccountPolarity
  type: AccountType
  initialBalance: number
  currency: string
  isArchived: boolean
  note: string
}

export interface Transaction {
  id: string
  date: string
  type: TransactionType
  category: string
  amount: number
  accountId: string
  toAccountId?: string
  note: string
  createdAt: string
  synced: boolean
}

export interface CategoryItem {
  id: string
  name: string
  parentId?: string
  txType: TransactionType
  isArchived: boolean
  sortOrder: number
}

export interface AuthSession {
  accessToken: string
  expiresAt: number
}

export interface SyncConfig {
  clientId: string
  spreadsheetId: string
  spreadsheetTitle: string
  sheetName: string
  accountsSheetName: string
  categoriesSheetName: string
}

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  cash: '現金',
  bank: '銀行帳戶',
  ewallet: '電子錢包',
  credit: '信用卡',
}

export const ACCOUNT_POLARITY_LABELS: Record<AccountPolarity, string> = {
  asset: '正項帳戶',
  liability: '負項帳戶',
}

export function defaultPolarityForAccountType(type: AccountType): AccountPolarity {
  return type === 'credit' ? 'liability' : 'asset'
}

export const DEFAULT_ACCOUNTS: Account[] = [
  {
    id: 'ACC-CASH',
    name: '現金錢包',
    polarity: 'asset',
    type: 'cash',
    initialBalance: 0,
    currency: 'TWD',
    isArchived: false,
    note: '',
  },
  {
    id: 'ACC-BANK',
    name: '銀行帳戶',
    polarity: 'asset',
    type: 'bank',
    initialBalance: 0,
    currency: 'TWD',
    isArchived: false,
    note: '',
  },
  {
    id: 'ACC-CREDIT',
    name: '信用卡',
    polarity: 'liability',
    type: 'credit',
    initialBalance: 0,
    currency: 'TWD',
    isArchived: false,
    note: '',
  },
]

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

export const TRANSFER_CATEGORIES = [
  '帳戶轉帳',
  '信用卡繳款',
  '提款 / 存款',
  '資金調撥',
] as const

export const DEFAULT_CATEGORIES: CategoryItem[] = [
  ...EXPENSE_CATEGORIES.map((name, idx) => ({
    id: `CAT-EXP-${idx + 1}`,
    name,
    txType: 'expense' as const,
    isArchived: false,
    sortOrder: idx + 1,
  })),
  ...INCOME_CATEGORIES.map((name, idx) => ({
    id: `CAT-INC-${idx + 1}`,
    name,
    txType: 'income' as const,
    isArchived: false,
    sortOrder: idx + 1,
  })),
  ...TRANSFER_CATEGORIES.map((name, idx) => ({
    id: `CAT-TRF-${idx + 1}`,
    name,
    txType: 'transfer' as const,
    isArchived: false,
    sortOrder: idx + 1,
  })),
]
