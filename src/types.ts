export type TransactionType = 'expense' | 'income' | 'transfer'

export type AccountType = 'asset' | 'liability'

export interface Account {
  id: string
  name: string
  parentId?: string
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
  relatedId?: string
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

export interface RecurringRule {
  id: string
  txType: TransactionType
  category: string
  amount: number
  accountId: string
  toAccountId?: string
  dayOfMonth: number | null
  note: string
  lastPostedMonth: string
  isActive: boolean
}

export interface SyncConfig {
  clientId: string
  spreadsheetId: string
  spreadsheetTitle: string
  sheetName: string
  accountsSheetName: string
  categoriesSheetName: string
  recurringSheetName: string
}

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  asset: '資產',
  liability: '負債',
}

export const DEFAULT_ACCOUNTS: Account[] = [
  {
    id: 'ACC-CASH',
    name: '現金錢包',
    type: 'asset',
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
]
