import { createDefaultAccounts, createDefaultCategories } from './id'
import { BigDataCache, createIndexedDbAdapter } from './lib/idb-cache'
import {
  type Account,
  type AccountType,
  type AuthSession,
  type CategoryItem,
  type CloudInvoice,
  type FamilyMember,
  type FamilyRequest,
  type RecurringRule,
  type SyncConfig,
  type Transaction,
} from './types'

const TX_STORAGE_KEY = 'sync_penny_transactions_v1'
const ACCOUNTS_STORAGE_KEY = 'sync_penny_accounts_v1'
const CATEGORIES_STORAGE_KEY = 'sync_penny_categories_v1'
const RECURRING_STORAGE_KEY = 'sync_penny_recurring_v1'
const CONFIG_STORAGE_KEY = 'sync_penny_config_v1'
const AUTH_SESSION_STORAGE_KEY = 'sync_penny_auth_session_v1'
const AUTH_HISTORY_STORAGE_KEY = 'sync_penny_has_auth_v1'
const CLOUD_INVOICES_STORAGE_KEY = 'sync_penny_cloud_invoices_v1'
const FAMILY_STORAGE_KEY = 'sync_penny_family_v1'

/** 大資料快取走 IndexedDB（避開 localStorage 約 5MB 上限）；設定/密鑰仍留 localStorage */
const BIG_DATA_KEYS = [
  TX_STORAGE_KEY,
  ACCOUNTS_STORAGE_KEY,
  CATEGORIES_STORAGE_KEY,
  RECURRING_STORAGE_KEY,
  CLOUD_INVOICES_STORAGE_KEY,
  FAMILY_STORAGE_KEY,
]
const bigCache = new BigDataCache(BIG_DATA_KEYS, {
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  removeItem: (key) => localStorage.removeItem(key),
})

/** App 啟動時呼叫：載入 IndexedDB 快取並遷移舊 localStorage 大資料 */
export async function initStorage(): Promise<void> {
  await bigCache.init(createIndexedDbAdapter())
}

export function getStorageMode(): string {
  return bigCache.mode
}

export async function flushStorage(): Promise<void> {
  await bigCache.flush()
}

/** 本機資料損壞紀錄：key -> 原始字串（已另存備份），供 App 警告並停止自動 push */
const corruptedKeys = new Map<string, string>()
export function getCorruptedStorageKeys(): string[] {
  return Array.from(corruptedKeys.keys())
}
/** pull 復原成功後由 App 呼叫，解除損壞凍結（備份保留供事後檢查） */
export function clearCorruptedStorageKeys(): void {
  corruptedKeys.clear()
}
function noteCorruption(key: string, raw: string | null) {
  if (!raw) return
  corruptedKeys.set(key, raw)
  try {
    localStorage.setItem(`${key}_corrupt_backup`, raw)
  } catch {
    // 備份失敗不阻擋
  }
}

let storageErrorHandler: ((message: string) => void) | null = null
export function setStorageErrorHandler(handler: ((message: string) => void) | null) {
  storageErrorHandler = handler
  bigCache.setErrorHandler(handler)
}
function safeSetItem(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    storageErrorHandler?.('本機儲存已滿或異常，最新變更可能未保存，請盡快同步至 Google Sheet')
  }
}

export const DEFAULT_GOOGLE_CLIENT_ID =
  '426760069264-975lg89hck9nd0c0kpi1c12dci5iilt9.apps.googleusercontent.com'

export function loadTransactions(): Transaction[] {
  try {
    const raw = bigCache.getRaw(TX_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      noteCorruption(TX_STORAGE_KEY, raw)
      return []
    }
    return (parsed as Partial<Transaction>[]).map((tx) => ({
      id: tx.id || '',
      date: tx.date || '',
      type:
        tx.type === 'income' ? 'income' : tx.type === 'transfer' ? 'transfer' : 'expense',
      category: tx.category || '其他',
      amount: Number(tx.amount) || 0,
      accountId: tx.accountId || '',
      virtualAccountId: tx.virtualAccountId || '',
      toAccountId: tx.toAccountId || '',
      toVirtualAccountId: tx.toVirtualAccountId || '',
      note: tx.note || '',
      createdAt: tx.createdAt || '',
      relatedId: tx.relatedId || '',
      synced: tx.syncState ? tx.syncState === 'synced' : Boolean(tx.synced),
      syncState:
        tx.syncState === 'pendingCreate' ||
        tx.syncState === 'pendingUpdate' ||
        tx.syncState === 'pendingDelete' ||
        tx.syncState === 'synced'
          ? tx.syncState
          : tx.synced
            ? 'synced'
            : 'pendingCreate',
      currency: tx.currency || '',
      toCurrency: tx.toCurrency || '',
      exchangeRate:
        tx.exchangeRate !== undefined && Number(tx.exchangeRate) > 0
          ? Number(tx.exchangeRate)
          : undefined,
      toAmount:
        tx.toAmount !== undefined && Number.isFinite(Number(tx.toAmount))
          ? Number(tx.toAmount)
          : undefined,
    }))
  } catch {
    noteCorruption(TX_STORAGE_KEY, bigCache.getRaw(TX_STORAGE_KEY))
    return []
  }
}

export function saveTransactions(transactions: Transaction[]): void {
  bigCache.setRaw(TX_STORAGE_KEY, JSON.stringify(transactions))
}

export function loadAccounts(): Account[] {
  try {
    const raw = bigCache.getRaw(ACCOUNTS_STORAGE_KEY)
    if (!raw) return createDefaultAccounts()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length === 0) {
      noteCorruption(ACCOUNTS_STORAGE_KEY, raw)
      return createDefaultAccounts()
    }
    return (parsed as Array<Partial<Account> & { polarity?: string }>).map((acc) => {
      const legacyType = String(acc.type || '')
      const accType: AccountType =
        acc.type === 'liability' || acc.polarity === 'liability' || legacyType === 'credit'
          ? 'liability'
          : 'asset'
      const legacyParentId =
        acc.legacyParentId || (acc as { parentId?: string }).parentId || ''
      const kind =
        acc.kind === 'virtual' || (!acc.kind && legacyParentId) ? 'virtual' : 'physical'
      return {
        id: acc.id || '',
        name: acc.name || '未命名帳戶',
        kind,
        legacyParentId,
        type: accType,
        initialBalance: kind === 'virtual' ? 0 : Number(acc.initialBalance) || 0,
        currency: kind === 'virtual' ? '' : acc.currency || 'TWD',
        isArchived: Boolean(acc.isArchived),
        note: acc.note || '',
        sortOrder: acc.sortOrder !== undefined && acc.sortOrder !== null ? Number(acc.sortOrder) : undefined,
      }
    })
  } catch {
    noteCorruption(ACCOUNTS_STORAGE_KEY, bigCache.getRaw(ACCOUNTS_STORAGE_KEY))
    return createDefaultAccounts()
  }
}

export function saveAccounts(accounts: Account[]): void {
  bigCache.setRaw(ACCOUNTS_STORAGE_KEY, JSON.stringify(accounts))
}

export function loadCategories(): CategoryItem[] {
  try {
    const raw = bigCache.getRaw(CATEGORIES_STORAGE_KEY)
    if (!raw) return createDefaultCategories()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length === 0) {
      noteCorruption(CATEGORIES_STORAGE_KEY, raw)
      return createDefaultCategories()
    }
    return (parsed as Partial<CategoryItem>[]).map((cat, idx) => ({
      id: cat.id || '',
      name: cat.name || '未命名分類',
      parentId: cat.parentId || '',
      txType:
        cat.txType === 'income'
          ? 'income'
          : cat.txType === 'transfer'
            ? 'transfer'
            : 'expense',
      isArchived: Boolean(cat.isArchived),
      sortOrder: Number(cat.sortOrder) || idx + 1,
    }))
  } catch {
    noteCorruption(CATEGORIES_STORAGE_KEY, bigCache.getRaw(CATEGORIES_STORAGE_KEY))
    return createDefaultCategories()
  }
}

export function saveCategories(categories: CategoryItem[]): void {
  bigCache.setRaw(CATEGORIES_STORAGE_KEY, JSON.stringify(categories))
}

export function loadRecurringRules(): RecurringRule[] {
  try {
    const raw = bigCache.getRaw(RECURRING_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      noteCorruption(RECURRING_STORAGE_KEY, raw)
      return []
    }
    return (parsed as Partial<RecurringRule>[]).map((rule) => ({
      id: rule.id || '',
      txType:
        rule.txType === 'income'
          ? 'income'
          : rule.txType === 'transfer'
            ? 'transfer'
            : 'expense',
      category: rule.category || '其他',
      amount: Number(rule.amount) || 0,
      accountId: rule.accountId || '',
      virtualAccountId: rule.virtualAccountId || '',
      toAccountId: rule.toAccountId || '',
      toVirtualAccountId: rule.toVirtualAccountId || '',
      dayOfMonth:
        rule.dayOfMonth === null || rule.dayOfMonth === undefined
          ? null
          : Math.min(31, Math.max(1, Number(rule.dayOfMonth) || 1)),
      note: rule.note || '',
      lastPostedMonth: rule.lastPostedMonth || '',
      isActive: rule.isActive !== false,
      exchangeRate:
        rule.exchangeRate !== undefined && Number(rule.exchangeRate) > 0
          ? Number(rule.exchangeRate)
          : undefined,
      fee:
        rule.fee !== undefined && Number(rule.fee) > 0 ? Number(rule.fee) : undefined,
    }))
  } catch {
    noteCorruption(RECURRING_STORAGE_KEY, bigCache.getRaw(RECURRING_STORAGE_KEY))
    return []
  }
}

export function saveRecurringRules(rules: RecurringRule[]): void {
  bigCache.setRaw(RECURRING_STORAGE_KEY, JSON.stringify(rules))
}

export function loadSyncConfig(): SyncConfig {
  const envClientId =
    (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() ||
    DEFAULT_GOOGLE_CLIENT_ID
  const defaults: SyncConfig = {
    clientId: envClientId,
    spreadsheetId: '',
    spreadsheetTitle: '',
    sheetName: 'Transactions',
    accountsSheetName: 'Accounts',
    categoriesSheetName: 'Categories',
    recurringSheetName: 'Recurring',
    summarySheetName: 'Summary',
    cloudInvoicesSheetName: 'CloudInvoices',
    invoiceScriptUrl: '',
    invoiceTriggerToken: '',
    invoiceLastSyncAt: '',
    invoiceKeySetAt: '',
    invoiceAdminSetAt: '',
    familyEnabled: false,
    familySpreadsheetId: '',
    familySpreadsheetTitle: '',
    familyMemberId: '',
    familyLastSyncAt: '',
    familyPickerApiKey: '',
  }

  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY)
    if (!raw) return defaults
    const parsedRaw: unknown = JSON.parse(raw)
    if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
      noteCorruption(CONFIG_STORAGE_KEY, raw)
      return defaults
    }
    const parsed = parsedRaw as Partial<SyncConfig>
    return {
      clientId: parsed.clientId?.trim() || defaults.clientId,
      spreadsheetId: parsed.spreadsheetId?.trim() || '',
      spreadsheetTitle: parsed.spreadsheetTitle?.trim() || '',
      sheetName: parsed.sheetName?.trim() || 'Transactions',
      accountsSheetName: parsed.accountsSheetName?.trim() || 'Accounts',
      categoriesSheetName: parsed.categoriesSheetName?.trim() || 'Categories',
      recurringSheetName: parsed.recurringSheetName?.trim() || 'Recurring',
      summarySheetName: parsed.summarySheetName?.trim() || 'Summary',
      cloudInvoicesSheetName: parsed.cloudInvoicesSheetName?.trim() || 'CloudInvoices',
      invoiceScriptUrl: parsed.invoiceScriptUrl?.trim() || '',
      invoiceTriggerToken: parsed.invoiceTriggerToken?.trim() || '',
      invoiceLastSyncAt: parsed.invoiceLastSyncAt?.trim() || '',
      invoiceKeySetAt: parsed.invoiceKeySetAt?.trim() || '',
      invoiceAdminSetAt: parsed.invoiceAdminSetAt?.trim() || '',
      familyEnabled: parsed.familyEnabled === true,
      familySpreadsheetId: parsed.familySpreadsheetId?.trim() || '',
      familySpreadsheetTitle: parsed.familySpreadsheetTitle?.trim() || '',
      familyMemberId: parsed.familyMemberId?.trim() || '',
      familyLastSyncAt: parsed.familyLastSyncAt?.trim() || '',
      familyPickerApiKey: parsed.familyPickerApiKey?.trim() || '',
    }
  } catch {
    noteCorruption(CONFIG_STORAGE_KEY, localStorage.getItem(CONFIG_STORAGE_KEY))
    return defaults
  }
}

export function saveSyncConfig(config: SyncConfig): void {
  safeSetItem(CONFIG_STORAGE_KEY, JSON.stringify(config))
}

// access token 只放記憶體、不落地儲存；舊版存過的 token 一併清掉
let memoryAuthSession: AuthSession | null = null
export function loadAuthSession(): AuthSession | null {
  try {
    localStorage.removeItem(AUTH_SESSION_STORAGE_KEY)
  } catch {
    // ignore
  }
  if (!memoryAuthSession) return null
  if (memoryAuthSession.expiresAt <= Date.now() + 15_000) {
    memoryAuthSession = null
    return null
  }
  return memoryAuthSession
}

export function saveAuthSession(session: AuthSession): void {
  memoryAuthSession = session
}

export function clearAuthSession(): void {
  memoryAuthSession = null
  try {
    localStorage.removeItem(AUTH_SESSION_STORAGE_KEY)
  } catch {
    // ignore
  }
}

export function hasGoogleAuthHistory(): boolean {
  return localStorage.getItem(AUTH_HISTORY_STORAGE_KEY) === 'true'
}

export function setGoogleAuthHistory(value: boolean): void {
  if (value) {
    localStorage.setItem(AUTH_HISTORY_STORAGE_KEY, 'true')
  } else {
    localStorage.removeItem(AUTH_HISTORY_STORAGE_KEY)
  }
}

export function clearAllLocalData(): void {
  bigCache.clearAll()
  const keys = [CONFIG_STORAGE_KEY, AUTH_SESSION_STORAGE_KEY, AUTH_HISTORY_STORAGE_KEY]
  for (const key of keys) {
    localStorage.removeItem(key)
    localStorage.removeItem(`${key}_corrupt_backup`)
  }
  corruptedKeys.clear()
}

export function loadCloudInvoices(): CloudInvoice[] {
  try {
    const raw = bigCache.getRaw(CLOUD_INVOICES_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      noteCorruption(CLOUD_INVOICES_STORAGE_KEY, raw)
      return []
    }
    return parsed as CloudInvoice[]
  } catch {
    noteCorruption(CLOUD_INVOICES_STORAGE_KEY, bigCache.getRaw(CLOUD_INVOICES_STORAGE_KEY))
    return []
  }
}

export function saveCloudInvoices(invoices: CloudInvoice[]): void {
  bigCache.setRaw(CLOUD_INVOICES_STORAGE_KEY, JSON.stringify(invoices))
}

export interface FamilyCache {
  members: FamilyMember[]
  requests: FamilyRequest[]
}

export function loadFamilyCache(): FamilyCache {
  try {
    const raw = bigCache.getRaw(FAMILY_STORAGE_KEY)
    if (!raw) return { members: [], requests: [] }
    const parsed = JSON.parse(raw) as Partial<FamilyCache>
    return {
      members: Array.isArray(parsed.members) ? parsed.members : [],
      requests: Array.isArray(parsed.requests) ? parsed.requests : [],
    }
  } catch {
    noteCorruption(FAMILY_STORAGE_KEY, bigCache.getRaw(FAMILY_STORAGE_KEY))
    return { members: [], requests: [] }
  }
}

export function saveFamilyCache(cache: FamilyCache): void {
  bigCache.setRaw(FAMILY_STORAGE_KEY, JSON.stringify(cache))
}

/**
 * 舊模型遷移：舊交易只存一個帳戶，可能是虛擬（子）帳戶。
 * 新模型交易同時存實體 + 虛擬：舊帳戶若是虛擬帳戶，
 * 實體改為其依附的實體帳戶、虛擬填該帳戶；若是實體帳戶，虛擬填無。
 */
export function migrateTransactionAccountRefs(
  accounts: Account[],
  transactions: Transaction[],
): Transaction[] {
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const resolve = (accountId: string, virtualId?: string) => {
    if (virtualId) return { accountId, virtualAccountId: virtualId }
    const acc = byId.get(accountId)
    if (acc?.kind === 'virtual' && acc.legacyParentId)
      return { accountId: acc.legacyParentId, virtualAccountId: acc.id }
    return { accountId, virtualAccountId: '' }
  }
  return transactions.map((tx) => {
    const from = resolve(tx.accountId, tx.virtualAccountId)
    const to = tx.toAccountId
      ? resolve(tx.toAccountId, tx.toVirtualAccountId)
      : { accountId: tx.toAccountId || '', virtualAccountId: '' }
    return {
      ...tx,
      accountId: from.accountId,
      virtualAccountId: from.virtualAccountId,
      toAccountId: to.accountId,
      toVirtualAccountId: to.virtualAccountId,
    }
  })
}

export function migrateRecurringAccountRefs(
  accounts: Account[],
  rules: RecurringRule[],
): RecurringRule[] {
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const resolve = (accountId: string, virtualId?: string) => {
    if (virtualId) return { accountId, virtualAccountId: virtualId }
    const acc = byId.get(accountId)
    if (acc?.kind === 'virtual' && acc.legacyParentId)
      return { accountId: acc.legacyParentId, virtualAccountId: acc.id }
    return { accountId, virtualAccountId: '' }
  }
  return rules.map((rule) => {
    const from = resolve(rule.accountId, rule.virtualAccountId)
    const to = rule.toAccountId
      ? resolve(rule.toAccountId, rule.toVirtualAccountId)
      : { accountId: rule.toAccountId || '', virtualAccountId: '' }
    return {
      ...rule,
      accountId: from.accountId,
      virtualAccountId: from.virtualAccountId,
      toAccountId: to.accountId,
      toVirtualAccountId: to.virtualAccountId,
    }
  })
}
