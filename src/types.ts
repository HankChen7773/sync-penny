export type TransactionType = 'expense' | 'income' | 'transfer'

export type AccountType = 'asset' | 'liability'

export type AccountKind = 'physical' | 'virtual'

export interface Account {
  id: string
  name: string
  /** 實體與虛擬帳戶彼此獨立、無從屬關係；統計靠交易上的實體/虛擬標籤 */
  kind: AccountKind
  /** 舊模型虛擬帳戶曾依附的實體帳戶，僅供舊交易遷移，不代表從屬 */
  legacyParentId?: string
  type: AccountType
  initialBalance: number
  currency: string
  isArchived: boolean
  note: string
  /** 自訂顯示順序（帳戶頁），未設定時依原順序 */
  sortOrder?: number
}

export interface Transaction {
  id: string
  date: string
  type: TransactionType
  category: string
  /** 支出/收入金額，或轉帳的「轉出」金額（以 currency 計） */
  amount: number
  /** 實體帳戶 ID（必填） */
  accountId: string
  /** 虛擬帳戶 ID，空字串 = 無 */
  virtualAccountId?: string
  /** 轉帳的轉入實體帳戶 ID */
  toAccountId?: string
  /** 轉帳的轉入虛擬帳戶 ID，空字串 = 無 */
  toVirtualAccountId?: string
  note: string
  createdAt: string
  relatedId?: string
  synced: boolean
  /** 本機同步狀態（只存本機、不寫入試算表）：待新增/待更新/待刪除/已同步 */
  syncState?: 'synced' | 'pendingCreate' | 'pendingUpdate' | 'pendingDelete'
  /** 交易幣別，記帳時依帳戶幣別自動帶入；舊紀錄可能為空字串 */
  currency: string
  /** 轉帳的轉入幣別（依轉入帳戶幣別帶入） */
  toCurrency?: string
  /** 轉帳匯率：1 單位轉出幣別 = exchangeRate 單位轉入幣別，預設 1 */
  exchangeRate?: number
  /** 轉帳實際轉入金額 = amount * exchangeRate */
  toAmount?: number
}

export interface CategoryItem {
  id: string
  name: string
  /**
   * 空字串 = 母分類。母分類只負責把同一領域的子分類匯集在一起，
   * 本身不能被選來記帳；只有子分類（parentId 有值）可以被選擇。
   */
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
  virtualAccountId?: string
  toAccountId?: string
  toVirtualAccountId?: string
  dayOfMonth: number | null
  note: string
  lastPostedMonth: string
  isActive: boolean
  /** 轉帳規則的匯率（1 轉出幣別 = exchangeRate 轉入幣別），預設 1 */
  exchangeRate?: number
  /** 轉帳規則的手續費（轉出幣別），入帳時另產生一筆手續費紀錄 */
  fee?: number
}

export interface CloudInvoice {
  invoiceNumber: string
  date: string
  time: string
  period: string
  categoryId: string
  category: string
  amount: number
  currency: string
  sellerTaxId: string
  sellerName: string
  sellerCategory: string
  items: string
  prizeStatus: string
  prizeAmount: number
  posted: boolean
  postedTxId: string
  accountId: string
  virtualAccountId: string
  note: string
  fetchedAt: string
}

export type FamilyRequestStatus = 'pending' | 'processing' | 'accepted' | 'rejected' | 'cancelled'

export interface FamilyMember {
  memberId: string
  displayName: string
  joinedAt: string
  isActive: boolean
  /** 綁定的個人帳本試算表 ID：一個帳號只能對應一位成員，身份由此認定、不可選擇冒充 */
  ledgerSpreadsheetId: string
}

export interface FamilyRequest {
  requestId: string
  senderId: string
  senderName: string
  recipientId: string
  recipientName: string
  date: string
  type: 'expense' | 'income'
  amount: number
  currency: string
  note: string
  status: FamilyRequestStatus
  createdAt: string
  handledAt: string
  acceptedTxId: string
  updatedAt: string
  /** 由哪筆紀錄發出（防同一筆重複發送），手動通知為空 */
  sourceTxId: string
}

export interface SyncConfig {
  clientId: string
  spreadsheetId: string
  spreadsheetTitle: string
  sheetName: string
  accountsSheetName: string
  categoriesSheetName: string
  recurringSheetName: string
  summarySheetName: string
  cloudInvoicesSheetName: string
  invoiceScriptUrl: string
  invoiceTriggerToken: string
  invoiceLastSyncAt: string
  invoiceKeySetAt: string
  invoiceAdminSetAt: string
  familyEnabled: boolean
  familySpreadsheetId: string
  familySpreadsheetTitle: string
  familyMemberId: string
  familyLastSyncAt: string
  familyPickerApiKey: string
}

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  asset: '資產',
  liability: '負債',
}

/** 帳戶建立時可選的幣別 */
/** 幣別代碼對應的國家/地區輔助資訊（帳戶幣別選單顯示用） */
export const CURRENCY_COUNTRY_LABELS: Record<string, string> = {
  TWD: '台灣',
  USD: '美國',
  JPY: '日本',
  EUR: '歐元區',
  CNY: '中國',
  HKD: '香港',
  GBP: '英國',
  AUD: '澳洲',
  CAD: '加拿大',
  KRW: '韓國',
  SGD: '新加坡',
  THB: '泰國',
  VND: '越南',
}

export const CURRENCY_OPTIONS = [
  'TWD',
  'USD',
  'JPY',
  'EUR',
  'CNY',
  'HKD',
  'GBP',
  'AUD',
  'CAD',
  'KRW',
  'SGD',
  'THB',
  'VND',
] as const

export const DEFAULT_ACCOUNTS: Account[] = [
  {
    id: 'ACC-CASH',
    name: '現金錢包',
    kind: 'physical',
    type: 'asset',
    initialBalance: 0,
    currency: 'TWD',
    isArchived: false,
    note: '',
  },
]

/**
 * 預設分類：母分類（不可選）底下掛子分類（可選）。
 * 交易紀錄存的是子分類名稱。
 */
export const DEFAULT_CATEGORY_GROUPS: Array<{
  txType: TransactionType
  parent: string
  children: string[]
}> = [
  { txType: 'expense', parent: '餐飲', children: ['早餐', '午餐', '晚餐', '飲料零食'] },
  { txType: 'expense', parent: '交通', children: ['大眾運輸', '計程車叫車', '油資', '停車費'] },
  { txType: 'expense', parent: '購物', children: ['服飾', '3C用品', '家電', '其他購物'] },
  { txType: 'expense', parent: '日用品', children: ['超市雜貨', '生活用品'] },
  { txType: 'expense', parent: '娛樂', children: ['影音訂閱', '遊戲', '旅遊'] },
  { txType: 'expense', parent: '醫療', children: ['門診', '藥品'] },
  { txType: 'expense', parent: '房租水電', children: ['房租', '水電瓦斯', '網路電信'] },
  { txType: 'expense', parent: '其他', children: ['手續費', '其他支出'] },
  { txType: 'income', parent: '薪資', children: ['月薪', '加班費'] },
  { txType: 'income', parent: '獎金', children: ['年終獎金', '績效獎金'] },
  { txType: 'income', parent: '投資', children: ['股息', '利息', '資本利得'] },
  { txType: 'income', parent: '兼職', children: ['兼職收入'] },
  { txType: 'income', parent: '其他', children: ['其他收入'] },
]

export const DEFAULT_CATEGORIES: CategoryItem[] = (() => {
  const result: CategoryItem[] = []
  let expOrder = 0
  let incOrder = 0
  for (const group of DEFAULT_CATEGORY_GROUPS) {
    const isExpense = group.txType === 'expense'
    const parentId = `CAT-${isExpense ? 'EXP' : 'INC'}-P-${group.parent}`
    result.push({
      id: parentId,
      name: group.parent,
      parentId: '',
      txType: group.txType,
      isArchived: false,
      sortOrder: isExpense ? ++expOrder : ++incOrder,
    })
    for (const child of group.children) {
      result.push({
        id: `CAT-${isExpense ? 'EXP' : 'INC'}-${child}`,
        name: child,
        parentId,
        txType: group.txType,
        isArchived: false,
        sortOrder: isExpense ? ++expOrder : ++incOrder,
      })
    }
  }
  return result
})()
