import { useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { Calculator } from './Calculator'
import Analysis from './Analysis'
import { computeAggregates, txCurrency, txToAmount } from './aggregates'
import { archiveProblems, archivedNonZeroProblems } from './lib/archive'
import {
  getCurrentMonthRange,
  getTodayDateString,
  getYesterdayDateString,
} from './lib/date'
import { feeTxId, findFeeTx, isFeeTx } from './lib/fee'
import { unpostedInvoices } from './lib/invoice'
import { formatMoney, round2 } from './lib/format'
import { mergeRemoteTransactions } from './lib/merge'
import { normalizeLastPostedMonth, planRecurringPosting } from './lib/recurring'
import {
  FAMILY_CATEGORY,
  isNicknameTaken,
  planFamilySync,
} from './lib/family'
import { appIdFromClientId, pickFamilySpreadsheet } from './google/picker'
import {
  createDefaultAccounts,
  createDefaultCategories,
  generateAccountId,
  generateCategoryId,
  generateRecurringId,
  generateTransactionId,
  type TxIdKind,
} from './id'
import {
  type AuthSession,
  isGisLoaded,
  requestGoogleAccessToken,
  revokeGoogleAccessToken,
} from './google/gis'
import {
  appendTransactionsToSheet,
  deleteTransactionsFromSheet,
  fetchAccountsFromSheet,
  fetchAllSheetData,
  formatTaipeiDateTime,
  fetchCategoriesFromSheet,
  fetchRecurringFromSheet,
  fetchTransactionsFromSheet,
  findOrCreateSyncPennySpreadsheet,
  listExistingSyncPennySpreadsheets,
  verifySpreadsheetAccess,
  renameCategoryInTransactionsSheet,
  syncAccountsToSheet,
  syncAppConfigToSheet,
  syncSummaryToSheet,
  syncCategoriesToSheet,
  syncRecurringToSheet,
  updateCloudInvoiceInSheet,
  updateTransactionInSheet,
  appendFamilyMember,
  appendFamilyRequest,
  checkSpreadsheetEditAccess,
  createFamilySpreadsheet,
  deleteFamilyRequests,
  fetchFamilyData,
  fetchFamilyRequest,
  updateFamilyMember,
  updateFamilyRequest,
} from './google/sheets'
import {
  clearAllLocalData,
  clearAuthSession,
  clearCorruptedStorageKeys,
  getCorruptedStorageKeys,
  setStorageErrorHandler,
  hasGoogleAuthHistory,
  loadAccounts,
  loadAuthSession,
  loadCategories,
  loadCloudInvoices,
  loadFamilyCache,
  loadRecurringRules,
  loadSyncConfig,
  loadTransactions,
  migrateRecurringAccountRefs,
  migrateTransactionAccountRefs,
  saveAccounts,
  saveAuthSession,
  saveCategories,
  saveCloudInvoices,
  saveFamilyCache,
  saveRecurringRules,
  saveSyncConfig,
  saveTransactions,
  setGoogleAuthHistory,
} from './storage'
import {
  ACCOUNT_TYPE_LABELS,
  CURRENCY_COUNTRY_LABELS,
  CURRENCY_OPTIONS,
  type Account,
  type AccountType,
  type CategoryItem,
  type CloudInvoice,
  type FamilyMember,
  type FamilyRequest,
  type RecurringRule,
  type SyncConfig,
  type Transaction,
  type TransactionType,
} from './types'

type Tab = 'list' | 'accounts' | 'categories' | 'analysis' | 'settings'

const TX_TYPE_LABELS: Record<TransactionType, string> = {
  expense: '支出',
  income: '收入',
  transfer: '轉帳',
}

type NoticeKind = 'info' | 'success' | 'error'
interface NoticeLogEntry {
  id: number
  kind: NoticeKind
  text: string
  at: Date
}

/** 母分類（無 parentId）不可選；只有子分類可以記帳。孤兒子分類（母分類遺失）仍可選。 */
function isSelectableCategory(cat: CategoryItem, all: CategoryItem[]): boolean {
  if (cat.isArchived) return false
  if (cat.parentId) return true
  // 無母分類者本身就是母分類，不可選（即使目前還沒有子分類）
  void all
  return false
}

function selectableCategories(all: CategoryItem[], txType: TransactionType): CategoryItem[] {
  return all
    .filter((c) => c.txType === txType && isSelectableCategory(c, all))
    .sort((a, b) => a.sortOrder - b.sortOrder)
}

function firstSelectableCategoryName(all: CategoryItem[], txType: TransactionType): string {
  return selectableCategories(all, txType)[0]?.name || ''
}

/** 依母分類分組子分類；母分類遺失/封存的子分類歸到「未分組」 */
function groupCategoriesByParent(
  all: CategoryItem[],
  txType: TransactionType,
  includeArchived = false,
): Array<{ parent: CategoryItem | null; children: CategoryItem[] }> {
  const pool = all.filter(
    (c) => c.txType === txType && (includeArchived || !c.isArchived),
  )
  const parents = pool.filter((c) => !c.parentId).sort((a, b) => a.sortOrder - b.sortOrder)
  const groups: Array<{ parent: CategoryItem | null; children: CategoryItem[] }> = parents.map(
    (parent) => ({
      parent,
      children: pool
        .filter((c) => c.parentId === parent.id)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    }),
  )
  const orphans = pool.filter(
    (c) => c.parentId && !parents.some((parent) => parent.id === c.parentId),
  )
  if (orphans.length > 0) groups.push({ parent: null, children: orphans })
  return groups
}

const iconProps = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const
const PlusIcon = () => (
  <svg {...iconProps}>
    <path d="M12 5v14M5 12h14" />
  </svg>
)
const CopyIcon = () => (
  <svg {...iconProps}>
    <rect x="9" y="9" width="12" height="12" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
)
const TrashIcon = () => (
  <svg {...iconProps}>
    <path d="M3 6h18" />
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
    <path d="M10 11v6M14 11v6" />
  </svg>
)
const PauseIcon = () => (
  <svg {...iconProps}>
    <rect x="6" y="4" width="4" height="16" rx="1" />
    <rect x="14" y="4" width="4" height="16" rx="1" />
  </svg>
)
const PlayIcon = () => (
  <svg {...iconProps}>
    <path d="M6 4l14 8-14 8Z" />
  </svg>
)
const PowerIcon = () => (
  <svg {...iconProps}>
    <path d="M12 2v10" />
    <path d="M18.4 6.6a9 9 0 1 1-12.8 0" />
  </svg>
)
const ManualIcon = () => (
  <svg {...iconProps}>
    <path d="M4 3l7.5 18 2.3-7.2L21 11.5z" />
  </svg>
)
const SettingsIcon = () => (
  <svg {...iconProps}>
    <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3" />
    <path d="M1 14h6M9 8h6M17 16h6" />
  </svg>
)

const RefreshIcon = () => (
  <svg {...iconProps}>
    <path d="M23 4v6h-6M1 20v-6h6" />
    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
  </svg>
)

const WarningIcon = () => (
  <svg {...iconProps}>
    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
    <path d="M12 9v4M12 17h.01" />
  </svg>
)

const FolderIcon = () => (
  <svg {...iconProps}>
    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2Z" />
  </svg>
)
const TagIcon = () => (
  <svg {...iconProps}>
    <path d="M12 2H2v10l9.29 9.29a1 1 0 0 0 1.42 0l8.58-8.58a1 1 0 0 0 0-1.42Z" />
    <circle cx="7" cy="7" r="1" />
  </svg>
)

/** Web App URL 格式驗證（第 3 項） */
function isValidScriptUrl(url: string): boolean {
  return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.trim())
}

/** 產生長隨機密鑰（前端一鍵產生，使用者只保管） */
function generateSecret(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => chars[b % chars.length]).join('')
}

function BellPlusIcon({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
      <path d="M12 8v6M9 11h6" />
    </svg>
  )
}

function App() {
  const [tab, setTab] = useState<Tab>('list')
  const [accounts, setAccounts] = useState<Account[]>(() => loadAccounts())
  const [transactions, setTransactions] = useState<Transaction[]>(() =>
    migrateTransactionAccountRefs(accounts, loadTransactions()),
  )
  const [categoriesList, setCategoriesList] = useState<CategoryItem[]>(() => loadCategories())
  const [recurringRules, setRecurringRules] = useState<RecurringRule[]>(() =>
    migrateRecurringAccountRefs(accounts, loadRecurringRules()),
  )
  const [config, setConfig] = useState<SyncConfig>(() => loadSyncConfig())
  const configRef = useRef(config)
  const transactionsRef = useRef(transactions)
  const accountsRef = useRef(accounts)
  const categoriesRef = useRef(categoriesList)
  const recurringRef = useRef(recurringRules)
  // 全服務同步序列化佇列：pull/push/發票同步一次只跑一個；
  // navigator.locks 做跨分頁互斥（Safari 分頁與主畫面 PWA 同開不互相覆蓋）
  const syncQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  // 巢狀呼叫必須明確標記 nested：只有「已在佇列任務內、且被該任務 await」
  // 的呼叫才可直接執行；獨立的外部呼叫一律排隊取鎖，不可用深度判斷
  // （深度分不出巢狀與併發外部呼叫，會讓併發呼叫繞過佇列與跨分頁鎖）
  const enqueueSync = <T,>(
    task: () => Promise<T>,
    options?: { nested?: boolean },
  ): Promise<T> => {
    if (options?.nested) return task()
    const runTask = async (): Promise<T> => {
      if (typeof navigator !== 'undefined' && 'locks' in navigator) {
        return await navigator.locks.request('syncpenny-sync', task)
      }
      return await task()
    }
    const run = syncQueueRef.current.then(runTask, runTask)
    syncQueueRef.current = run.catch(() => undefined)
    return run
  }
  // 本機資料損壞：凍結所有 push，pull 復原成功後解除
  const isStorageCorrupted = () => getCorruptedStorageKeys().length > 0
  // 主檔本機待辦標記：離線改過的主檔 pull 時不被遠端覆蓋；
  // 持久化到 localStorage（重新整理不遺失）＋版本計數（push 只清到送出版本）
  type MasterKey = 'accounts' | 'categories' | 'recurring'
  const MASTER_DIRTY_STORAGE_KEY = 'syncpenny_master_dirty_v1'
  const loadMasterDirty = (): Record<MasterKey, number> => {
    try {
      const raw = localStorage.getItem(MASTER_DIRTY_STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<Record<MasterKey, number>>
        return {
          accounts: Number(parsed.accounts) || 0,
          categories: Number(parsed.categories) || 0,
          recurring: Number(parsed.recurring) || 0,
        }
      }
    } catch {
      // 損壞就當無待辦
    }
    return { accounts: 0, categories: 0, recurring: 0 }
  }
  const masterDirtyVersionsRef = useRef<Record<MasterKey, number>>(loadMasterDirty())
  const [masterDirty, setMasterDirty] = useState(() => ({
    accounts: masterDirtyVersionsRef.current.accounts > 0,
    categories: masterDirtyVersionsRef.current.categories > 0,
    recurring: masterDirtyVersionsRef.current.recurring > 0,
  }))
  const masterDirtyRef = useRef(masterDirty)
  const persistMasterDirty = () => {
    try {
      localStorage.setItem(MASTER_DIRTY_STORAGE_KEY, JSON.stringify(masterDirtyVersionsRef.current))
    } catch {
      // 寫入失敗不阻擋
    }
    const next = {
      accounts: masterDirtyVersionsRef.current.accounts > 0,
      categories: masterDirtyVersionsRef.current.categories > 0,
      recurring: masterDirtyVersionsRef.current.recurring > 0,
    }
    masterDirtyRef.current = next
    setMasterDirty(next)
  }
  /** 標記主檔有待辦，回傳目前版本（push 送出時記下，成功後 clearMasterDirtyUpTo） */
  const markMasterDirty = (key: MasterKey): number => {
    masterDirtyVersionsRef.current = {
      ...masterDirtyVersionsRef.current,
      [key]: masterDirtyVersionsRef.current[key] + 1,
    }
    persistMasterDirty()
    return masterDirtyVersionsRef.current[key]
  }
  const clearMasterDirtyUpTo = (key: MasterKey, version: number) => {
    if (masterDirtyVersionsRef.current[key] <= version) {
      masterDirtyVersionsRef.current = { ...masterDirtyVersionsRef.current, [key]: 0 }
      persistMasterDirty()
    }
  }
  const resetMasterDirty = () => {
    masterDirtyVersionsRef.current = { accounts: 0, categories: 0, recurring: 0 }
    persistMasterDirty()
  }
  const pullInFlightRef = useRef(false)
  const triggerInFlightRef = useRef<Set<string>>(new Set())
  const [cloudInvoices, setCloudInvoices] = useState<CloudInvoice[]>(() => loadCloudInvoices())
  const updateCloudInvoices = (list: CloudInvoice[]) => {
    setCloudInvoices(list)
    saveCloudInvoices(list)
  }
  const [invoiceScriptUrlInput, setInvoiceScriptUrlInput] = useState('')
  const [invoiceTokenInput, setInvoiceTokenInput] = useState('')
  const [invoiceKeyInput, setInvoiceKeyInput] = useState('')
  const [adminTokenInput, setAdminTokenInput] = useState('')
  const [syncTokenGenerated, setSyncTokenGenerated] = useState(false)
  const [adminTokenGenerated, setAdminTokenGenerated] = useState(false)
  const [originalAdminTokenInput, setOriginalAdminTokenInput] = useState('')
  const [scriptAdminSet, setScriptAdminSet] = useState<boolean | null>(null)
  const [scriptKeySet, setScriptKeySet] = useState<boolean | null>(null)
  const [invoiceStatusLoading, setInvoiceStatusLoading] = useState(false)
  const invoiceSyncInFlightRef = useRef(false)
  const [invoiceSyncing, setInvoiceSyncing] = useState(false)
  const [familyMembers, setFamilyMembers] = useState<FamilyMember[]>(() => loadFamilyCache().members)
  const [familyRequests, setFamilyRequests] = useState<FamilyRequest[]>(() => loadFamilyCache().requests)
  const familyRef = useRef({ members: familyMembers, requests: familyRequests })
  const updateFamilyCache = (members: FamilyMember[], requests: FamilyRequest[]) => {
    familyRef.current = { members, requests }
    setFamilyMembers(members)
    setFamilyRequests(requests)
    saveFamilyCache({ members, requests })
  }
  const familySyncInFlightRef = useRef(false)
  const [familySyncing, setFamilySyncing] = useState(false)
  const [showFamilyModal, setShowFamilyModal] = useState(false)
  const [familyNicknameInput, setFamilyNicknameInput] = useState('')
  const [familyApiKeyInput, setFamilyApiKeyInput] = useState('')
  const [showFamilySendModal, setShowFamilySendModal] = useState(false)
  const [familySendRecipientId, setFamilySendRecipientId] = useState('')
  const [familySendType, setFamilySendType] = useState<'expense' | 'income'>('expense')
  const [familySendAmount, setFamilySendAmount] = useState('')
  const [familySendDate, setFamilySendDate] = useState(getTodayDateString())
  const [familySendNote, setFamilySendNote] = useState('')
  const [familySendSourceTxId, setFamilySendSourceTxId] = useState('')
  const [authSession, setAuthSession] = useState<AuthSession | null>(() => loadAuthSession())
  const [authGateDismissed, setAuthGateDismissed] = useState(false)
  const [authGateBusy, setAuthGateBusy] = useState(false)
  const [authGateError, setAuthGateError] = useState('')
  const [authGateReady, setAuthGateReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ id: number; kind: NoticeKind; text: string } | null>(
    null,
  )
  // 本次開啟服務收到的所有提示紀錄（項目 13，只存在記憶體，重新開啟即清空）
  const [noticeLog, setNoticeLog] = useState<NoticeLogEntry[]>([])
  const noticeSeqRef = useRef(0)
  const showNotice = (n: { kind: NoticeKind; text: string }) => {
    noticeSeqRef.current += 1
    const id = noticeSeqRef.current
    setNotice({ id, ...n })
    setNoticeLog((prev) => [{ id, kind: n.kind, text: n.text, at: new Date() }, ...prev])
  }
  // 只記錄到設定頁提示紀錄、不跳 toast（發票自動背景同步用）
  const logNotice = (n: { kind: NoticeKind; text: string }) => {
    noticeSeqRef.current += 1
    const id = noticeSeqRef.current
    setNoticeLog((prev) => [{ id, kind: n.kind, text: n.text, at: new Date() }, ...prev])
  }
  // 提示 5 秒自動消失
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    setStorageErrorHandler((message) => showNotice({ kind: 'error', text: message }))
    const corrupted = getCorruptedStorageKeys()
    if (corrupted.length > 0) {
      showNotice({
        kind: 'error',
        text: '偵測到本機資料損壞，已保留原始備份並停止自動同步，請從 Google Sheet 重新讀取',
      })
    }
    return () => setStorageErrorHandler(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 通用二次確認對話框（刪除/取消/關閉編輯頁前確認，避免誤觸）
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string
    message: string
    confirmLabel: string
    onConfirm: () => void | Promise<void>
  } | null>(null)
  const askConfirm = (
    title: string,
    message: string,
    confirmLabel: string,
    onConfirm: () => void | Promise<void>,
  ) => setConfirmDialog({ title, message, confirmLabel, onConfirm })
  /** 關閉新增/編輯頁前確認放棄未儲存內容；內容無異動時直接關閉不詢問 */
  const confirmDiscardAndClose = (label: string, close: () => void, isDirty = true) => {
    if (!isDirty) {
      close()
      return
    }
    askConfirm(
      `放棄${label}？`,
      '目前輸入的內容尚未儲存，關閉後將被清除，下次打開不會殘留。確定要關閉嗎？',
      '放棄並關閉',
      close,
    )
  }

  // Transaction form state
  const [txType, setTxType] = useState<TransactionType>('expense')
  const [amountInput, setAmountInput] = useState('')
  const [category, setCategory] = useState<string>(() =>
    firstSelectableCategoryName(categoriesList, 'expense'),
  )
  const [date, setDate] = useState<string>(getTodayDateString())
  const defaultPhysicalAccountId = (list: Account[]) =>
    list.find((a) => a.kind === 'physical' && !a.isArchived && a.name === '現金錢包')?.id ||
    list.find((a) => a.kind === 'physical' && !a.isArchived)?.id ||
    ''
  const [accountId, setAccountId] = useState<string>(() => defaultPhysicalAccountId(accounts))
  const [virtualAccountId, setVirtualAccountId] = useState('')
  const [toAccountId, setToAccountId] = useState<string>(() => {
    const active = accounts.filter((a) => a.kind === 'physical' && !a.isArchived)
    return active.find((a) => a.id !== defaultPhysicalAccountId(accounts))?.id || active[0]?.id || ''
  })
  const [toVirtualAccountId, setToVirtualAccountId] = useState('')
  const [feeInput, setFeeInput] = useState('')
  const [exchangeRateInput, setExchangeRateInput] = useState('1')
  const [note, setNote] = useState('')

  // Account edit & new account form state
  const [accViewType, setAccViewType] = useState<AccountType>('asset')
  const [accViewKind, setAccViewKind] = useState<'physical' | 'virtual'>('physical')
  const [accOrderMode, setAccOrderMode] = useState(false)
  const [catOrderMode, setCatOrderMode] = useState(false)
  const dragRef = useRef<{ kind: 'account' | 'category'; id: string; startY: number; rowHeight: number; moved: boolean } | null>(null)
  const [accKind, setAccKind] = useState<'physical' | 'virtual'>('physical')
  const [accName, setAccName] = useState('')
  const [accParentId, setAccParentId] = useState('')
  const [accType, setAccType] = useState<AccountType>('asset')
  const [accInitialBalance, setAccInitialBalance] = useState('0')
  const [accNote, setAccNote] = useState('')
  const [accCurrency, setAccCurrency] = useState<string>('TWD')
  const [editingAccId, setEditingAccId] = useState<string | null>(null)
  const [editingAccName, setEditingAccName] = useState('')
  const [editingAccNote, setEditingAccNote] = useState('')
  const [editingAccInitial, setEditingAccInitial] = useState('')

  // Category management state
  const [catManageType, setCatManageType] = useState<TransactionType>('expense')
  const [newCatParentId, setNewCatParentId] = useState('')
  const [newCatName, setNewCatName] = useState('')
  const [editingCatId, setEditingCatId] = useState<string | null>(null)
  const [editingCatName, setEditingCatName] = useState('')
  // 分類頁目前選中的母分類 tab（項目 2）
  const [catTabParentId, setCatTabParentId] = useState<string>('')

  // 可被選擇的分類 = 子分類（母分類不可選，項目 1）
  const activeCategories = useMemo(
    () => selectableCategories(categoriesList, txType),
    [categoriesList, txType],
  )
  const categoryGroups = useMemo(
    () => groupCategoriesByParent(categoriesList, txType),
    [categoriesList, txType],
  )
  const orderedActiveCategories = activeCategories
  const managedCategories = useMemo(
    () =>
      categoriesList
        .filter((c) => c.txType === catManageType)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [categoriesList, catManageType],
  )
  const parentCategoriesForManage = useMemo(
    () => managedCategories.filter((c) => !c.parentId && !c.isArchived),
    [managedCategories],
  )
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.isArchived), [accounts])
  const parentAccounts = useMemo(
    () => activeAccounts.filter((a) => a.kind === 'physical'),
    [activeAccounts],
  )
  const physicalAccounts = [...parentAccounts].sort((a, b) => (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER))
  const virtualAccounts = activeAccounts.filter((a) => a.kind === 'virtual').sort((a, b) => (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER))
  /** 負債帳戶為扣項：餘額正數代表欠款，顯示與彙總時取負 */
const isForeignToForeignTransfer = (
  accounts: Account[],
  fromId: string,
  toId: string,
): boolean => {
  const from = accounts.find((a) => a.id === fromId)
  const to = accounts.find((a) => a.id === toId)
  if (!from || !to) return false
  return (from.currency || 'TWD') !== 'TWD' && (to.currency || 'TWD') !== 'TWD'
}

  const signedBalance = (acc: Account | undefined, bal: number) =>
    acc?.type === 'liability' ? -bal : bal
  /** 虛擬帳戶分資產/負債，不能橫跨正負項：依實體帳戶的正負項過濾 */
  const virtualAccountsForPhysical = (physicalId: string) => {
    const physical = accounts.find((a) => a.id === physicalId)
    return virtualAccounts.filter((a) => !physical || a.type === physical.type)
  }
  const virtualAccountsOf = (physicalId: string) => virtualAccountsForPhysical(physicalId)
  /** 虛擬標籤正負項與實體不符時清除（第 4 項） */
  const clearMismatchedVirtual = (physicalId: string, virtualId: string): string => {
    if (!virtualId) return ''
    const physical = accounts.find((a) => a.id === physicalId)
    const virtual = accounts.find((a) => a.id === virtualId)
    return physical && virtual && physical.type === virtual.type ? virtualId : ''
  }
  const validateVirtualPair = (physicalId: string, virtualId: string): boolean => {
    if (!virtualId) return true
    const physical = accounts.find((a) => a.id === physicalId)
    const virtual = accounts.find((a) => a.id === virtualId)
    return Boolean(physical && virtual && physical.type === virtual.type)
  }
  const isSameCurrencyTransfer = (fromId: string, toId: string): boolean => {
    const from = accounts.find((a) => a.id === fromId)
    const to = accounts.find((a) => a.id === toId)
    return Boolean(from && to && (from.currency || 'TWD') === (to.currency || 'TWD'))
  }
  const accountNameMap = useMemo(() => {
    return new Map(accounts.map((a) => [a.id, a.name]))
  }, [accounts])
  const isAuthValid = Boolean(authSession)
  const isSheetConfigured = Boolean(config.spreadsheetId.trim())
  const authPromiseRef = useRef<Promise<AuthSession | null> | null>(null)

  const ensureGoogleAuthSession = async (): Promise<AuthSession | null> => {
    if (authSession && authSession.expiresAt > Date.now() + 15_000) {
      return authSession
    }
    if ((!hasGoogleAuthHistory() && !isSheetConfigured) || !config.clientId.trim()) {
      return null
    }
    if (!isGisLoaded()) return null
    if (authPromiseRef.current) return authPromiseRef.current

    const p = requestGoogleAccessToken(config.clientId, { silent: true })
      .then((session) => {
        saveAuthSession(session)
        setGoogleAuthHistory(true)
        setAuthSession(session)
        return session
      })
      .catch(() => null)
      .finally(() => {
        authPromiseRef.current = null
      })

    authPromiseRef.current = p
    return p
  }

  useEffect(() => {
    if (!authSession) return
    const now = Date.now()
    const msToExpire = Math.max(0, authSession.expiresAt - now - 15_000)
    const msToRefresh = Math.max(0, authSession.expiresAt - now - 120_000)

    const refreshTimer = window.setTimeout(() => {
      if (!config.clientId.trim() || !isGisLoaded()) return
      void requestGoogleAccessToken(config.clientId, { silent: true })
        .then((nextSession) => {
          saveAuthSession(nextSession)
          setAuthSession(nextSession)
        })
        .catch(() => {
          // 靜默續約失敗時維持現有工作階段直到真正過期
        })
    }, msToRefresh)

    const expireTimer = window.setTimeout(() => {
      clearAuthSession()
      setAuthSession(null)
    }, msToExpire)

    return () => {
      window.clearTimeout(refreshTimer)
      window.clearTimeout(expireTimer)
    }
  }, [authSession, config.clientId])

  useEffect(() => {
    if (authSession || (!hasGoogleAuthHistory() && !isSheetConfigured) || !config.clientId.trim()) {
      return
    }

    let cancelled = false
    let attempts = 0
    let inFlight = false

    const trySilentRestore = () => {
      if (cancelled || inFlight) return
      if (!isGisLoaded()) {
        attempts += 1
        if (attempts < 10) {
          window.setTimeout(trySilentRestore, 500)
        }
        return
      }
      inFlight = true
      void requestGoogleAccessToken(config.clientId, { silent: true })
        .then((session) => {
          if (cancelled) return
          saveAuthSession(session)
          setGoogleAuthHistory(true)
          setAuthSession(session)
        })
        .catch(() => {
          // 若瀏覽器封鎖背景視窗或已登出 Google，將於下次點擊時自動連線
        })
        .finally(() => {
          inFlight = false
        })
    }

    const startTimer = window.setTimeout(trySilentRestore, 200)
    return () => {
      cancelled = true
      window.clearTimeout(startTimer)
    }
  }, [authSession, isSheetConfigured, config.clientId])

  // 授權遮罩：需要授權時先遮住服務，由使用者點擊按鈕觸發彈窗，
  // 避免進畫面操作到一半被彈窗打斷。先等 800ms 讓靜默恢復有機會成功，避免閃爍。
  useEffect(() => {
    if (authSession) {
      setAuthGateReady(false)
      return
    }
    const timer = window.setTimeout(() => setAuthGateReady(true), 800)
    return () => window.clearTimeout(timer)
  }, [authSession])

  const showAuthGate =
    authGateReady &&
    !authGateDismissed &&
    !isAuthValid &&
    isSheetConfigured &&
    Boolean(config.clientId.trim()) &&
    hasGoogleAuthHistory()

  const handleAuthGateClick = async () => {
    setAuthGateBusy(true)
    setAuthGateError('')
    try {
      const session = await ensureGoogleAuthSession()
      if (!session) {
        setAuthGateError('授權未完成，請確認彈窗未被封鎖後再試一次')
      }
    } finally {
      setAuthGateBusy(false)
    }
  }

  const pendingTransactions = useMemo(
    () => transactions.filter((t) => (t.syncState ?? (t.synced ? 'synced' : 'pendingCreate')) !== 'synced'),
    [transactions],
  )
  const visibleTransactions = useMemo(
    () => transactions.filter((t) => t.syncState !== 'pendingDelete'),
    [transactions],
  )
  const pendingMasterCount =
    (masterDirty.accounts ? 1 : 0) +
    (masterDirty.categories ? 1 : 0) +
    (masterDirty.recurring ? 1 : 0)
  const totalPendingCount = pendingTransactions.length + pendingMasterCount

  const [todayLabelDate] = useState<string>(() => getTodayDateString())
  const [yesterdayLabelDate] = useState<string>(() => getYesterdayDateString())
  const [listMonth, setListMonth] = useState<string>(() => getTodayDateString().slice(0, 7))
  const [listFilterDate, setListFilterDate] = useState<string>(() => getTodayDateString())
  const [listFilterPhysicalAccountId, setListFilterPhysicalAccountId] = useState<string>('')
  const [listFilterVirtualAccountId, setListFilterVirtualAccountId] = useState<string>('')
  const [listFilterCategory, setListFilterCategory] = useState<string>('')
  const [listDateMode, setListDateMode] = useState<'wheel' | 'range'>('wheel')
  const [listRangeStart, setListRangeStart] = useState<string>('')
  const [listRangeEnd, setListRangeEnd] = useState<string>('')
  const [listVisibleCount, setListVisibleCount] = useState(100)
  const listSentinelRef = useRef<HTMLDivElement | null>(null)
  const [pickerMode, setPickerMode] = useState<'category' | 'account' | 'toAccount' | 'virtualAccount' | 'toVirtualAccount' | null>(null)
  const [pickerSearch, setPickerSearch] = useState('')
  const [detailAccountId, setDetailAccountId] = useState<string>('')
  const [accDetailRangeStart, setAccDetailRangeStart] = useState<string>(
    () => getCurrentMonthRange().start,
  )
  const [accDetailRangeEnd, setAccDetailRangeEnd] = useState<string>(
    () => getCurrentMonthRange().end,
  )
  const [detailCategoryId, setDetailCategoryId] = useState<string>('')
  const [catDetailRangeStart, setCatDetailRangeStart] = useState<string>(
    () => getCurrentMonthRange().start,
  )
  const [catDetailRangeEnd, setCatDetailRangeEnd] = useState<string>(
    () => getCurrentMonthRange().end,
  )
  const [showAddAccountModal, setShowAddAccountModal] = useState(false)
  const [showAddCategoryModal, setShowAddCategoryModal] = useState(false)
  const [showAddTxModal, setShowAddTxModal] = useState(false)
  const [showRecurringModal, setShowRecurringModal] = useState(false)
  const [showInvoiceModal, setShowInvoiceModal] = useState(false)
  const [showInvoiceGuide, setShowInvoiceGuide] = useState(false)
  const [showArchivedModal, setShowArchivedModal] = useState(false)
  const [showAddRecurringForm, setShowAddRecurringForm] = useState(false)
  const [editingRecurringId, setEditingRecurringId] = useState<string | null>(null)
  const [recTxType, setRecTxType] = useState<TransactionType>('expense')
  const [recCategory, setRecCategory] = useState<string>(() =>
    firstSelectableCategoryName(categoriesList, 'expense'),
  )
  const [recExchangeRate, setRecExchangeRate] = useState('1')
  const [recAmount, setRecAmount] = useState('')
  const [recAccountId, setRecAccountId] = useState<string>(() => defaultPhysicalAccountId(accounts))
  const [recVirtualAccountId, setRecVirtualAccountId] = useState('')
  const [recToAccountId, setRecToAccountId] = useState<string>(() => {
    const active = accounts.filter((a) => a.kind === 'physical' && !a.isArchived)
    return active.find((a) => a.id !== defaultPhysicalAccountId(accounts))?.id || active[0]?.id || ''
  })
  const [recToVirtualAccountId, setRecToVirtualAccountId] = useState('')
  const [recDayOfMonth, setRecDayOfMonth] = useState('')
  const [recFeeInput, setRecFeeInput] = useState('')
  const [recNote, setRecNote] = useState('')
  const recurringCheckInFlightRef = useRef(false)
  const startupRecurringDoneRef = useRef(false)
  const lastRecurringCheckDateRef = useRef(getTodayDateString())
  const [calcTarget, setCalcTarget] = useState<'add' | 'edit' | null>(null)
  const [confirmAction, setConfirmAction] = useState<'signOut' | 'clearCache' | null>(null)
  const [editingTx, setEditingTx] = useState<Transaction | null>(null)
  const [editTxDate, setEditTxDate] = useState('')
  const [editTxAmount, setEditTxAmount] = useState('')
  const [editTxCategory, setEditTxCategory] = useState('')
  const [editTxAccountId, setEditTxAccountId] = useState('')
  const [editTxVirtualAccountId, setEditTxVirtualAccountId] = useState('')
  const [editTxToAccountId, setEditTxToAccountId] = useState('')
  const [editTxToVirtualAccountId, setEditTxToVirtualAccountId] = useState('')
  const [editTxNote, setEditTxNote] = useState('')
  const [editTxExchangeRate, setEditTxExchangeRate] = useState('1')
  const [editTxFee, setEditTxFee] = useState('')
  // 新增表單重置：每次打開都是乾淨的，不殘留上次取消的輸入
  const resetAddTxForm = () => {
    setTxType('expense')
    setAmountInput('')
    setCategory(firstSelectableCategoryName(categoriesList, 'expense'))
    setDate(getTodayDateString())
    const active = accounts.filter((a) => a.kind === 'physical' && !a.isArchived)
    setAccountId(defaultPhysicalAccountId(accounts))
    setVirtualAccountId('')
    setToAccountId(active.find((a) => a.id !== defaultPhysicalAccountId(accounts))?.id || active[0]?.id || '')
    setToVirtualAccountId('')
    setFeeInput('')
    setExchangeRateInput('1')
    setNote('')
  }
  const resetAddAccountForm = () => {
    setAccKind('physical')
    setAccName('')
    setAccParentId(defaultPhysicalAccountId(accounts))
    setAccInitialBalance('0')
    setAccNote('')
    setAccCurrency('TWD')
  }
  const resetAddCategoryForm = (parentId: string) => {
    setNewCatName('')
    setNewCatParentId(parentId)
  }
  const resetRecurringForm = () => {
    setEditingRecurringId(null)
    setRecTxType('expense')
    setRecCategory(firstSelectableCategoryName(categoriesList, 'expense'))
    setRecAmount('')
    const active = accounts.filter((a) => a.kind === 'physical' && !a.isArchived)
    setRecAccountId(defaultPhysicalAccountId(accounts))
    setRecVirtualAccountId('')
    setRecToAccountId(active.find((a) => a.id !== defaultPhysicalAccountId(accounts))?.id || active[0]?.id || '')
    setRecToVirtualAccountId('')
    setRecExchangeRate('1')
    setRecDayOfMonth('')
    setRecFeeInput('')
    setRecNote('')
  }

  // 表單開啟時的內容快照，用來判斷關閉前是否有異動（改了又改回去 = 無異動）
  const addTxSnapshotRef = useRef('')
  const editTxSnapshotRef = useRef('')
  const addAccountSnapshotRef = useRef('')
  const addCategorySnapshotRef = useRef('')
  const recurringSnapshotRef = useRef('')
  const addTxFormValue = () =>
    JSON.stringify([txType, amountInput, category, date, accountId, virtualAccountId, toAccountId, toVirtualAccountId, feeInput, exchangeRateInput, note])
  const editTxFormValue = () =>
    JSON.stringify([editTxDate, editTxAmount, editTxCategory, editTxAccountId, editTxVirtualAccountId, editTxToAccountId, editTxToVirtualAccountId, editTxNote, editTxExchangeRate, editTxFee])
  const addAccountFormValue = () =>
    JSON.stringify([accKind, accType, accParentId, accName, accCurrency, accInitialBalance, accNote])
  const addCategoryFormValue = () =>
    JSON.stringify([catManageType, newCatParentId, newCatName])
  const recurringFormValue = () =>
    JSON.stringify([recTxType, recCategory, recAmount, recAccountId, recVirtualAccountId, recToAccountId, recToVirtualAccountId, recExchangeRate, recDayOfMonth, recFeeInput, recNote])
  useEffect(() => {
    if (showAddTxModal) addTxSnapshotRef.current = addTxFormValue()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAddTxModal])
  useEffect(() => {
    if (editingTx) editTxSnapshotRef.current = editTxFormValue()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingTx])
  useEffect(() => {
    if (showAddAccountModal) addAccountSnapshotRef.current = addAccountFormValue()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAddAccountModal])
  useEffect(() => {
    if (showAddCategoryModal) addCategorySnapshotRef.current = addCategoryFormValue()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAddCategoryModal])
  useEffect(() => {
    if (showAddRecurringForm) recurringSnapshotRef.current = recurringFormValue()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAddRecurringForm, editingRecurringId])

  const todayDayBtnRef = useRef<HTMLButtonElement | null>(null)
  const [scrollToTodayTick, setScrollToTodayTick] = useState(0)

  useEffect(() => {
    if (tab !== 'list') return
    const timer = window.setTimeout(() => {
      todayDayBtnRef.current?.scrollIntoView({
        behavior: scrollToTodayTick === 0 ? 'auto' : 'smooth',
        inline: 'center',
        block: 'nearest',
      })
    }, 30)
    return () => window.clearTimeout(timer)
  }, [scrollToTodayTick, tab, listMonth])

  const txDateSet = useMemo(() => {
    const set = new Set<string>()
    for (const tx of transactions) {
      if (tx.date) set.add(tx.date)
    }
    return set
  }, [transactions])

  // 載具未入帳：日期外框黃色；家人通知未入帳：星期幾文字黃色，兩者分開標示
  const unpostedInvoiceDateSet = useMemo(() => {
    const set = new Set<string>()
    for (const inv of unpostedInvoices(cloudInvoices, transactions)) {
      if (inv.date) set.add(inv.date)
    }
    return set
  }, [cloudInvoices, transactions])

  const familyNoticeDateSet = useMemo(() => {
    const set = new Set<string>()
    if (config.familyEnabled && config.familyMemberId) {
      for (const req of familyRequests) {
        if (
          req.recipientId === config.familyMemberId &&
          (req.status === 'pending' || req.status === 'processing') &&
          req.date
        ) {
          set.add(req.date)
        }
      }
    }
    return set
  }, [familyRequests, config.familyEnabled, config.familyMemberId])

  const monthDays = useMemo(() => {
    const [yStr, mStr] = listMonth.split('-')
    const year = Number(yStr) || 2026
    const month = Number(mStr) || 1
    const daysCount = new Date(year, month, 0).getDate()
    const weekdays = ['日', '一', '二', '三', '四', '五', '六']
    const days: Array<{
      dateStr: string
      dayNum: number
      weekday: string
      hasTx: boolean
      hasUnpostedInvoice: boolean
      hasFamilyNotice: boolean
    }> = []
    for (let d = 1; d <= daysCount; d += 1) {
      const dd = String(d).padStart(2, '0')
      const dateStr = `${listMonth}-${dd}`
      const wd = weekdays[new Date(year, month - 1, d).getDay()]
      days.push({
        dateStr,
        dayNum: d,
        weekday: wd,
        hasTx: txDateSet.has(dateStr),
        hasUnpostedInvoice: unpostedInvoiceDateSet.has(dateStr),
        hasFamilyNotice: familyNoticeDateSet.has(dateStr),
      })
    }
    return days
  }, [listMonth, txDateSet, unpostedInvoiceDateSet, familyNoticeDateSet])

  const shiftListMonth = (delta: number) => {
    const [yStr, mStr] = listMonth.split('-')
    const d = new Date(Number(yStr), Number(mStr) - 1 + delta, 1)
    const nextMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    setListMonth(nextMonth)
    if (listFilterDate && !listFilterDate.startsWith(nextMonth)) {
      setListFilterDate('')
    }
  }

  const categoryDisplayMap = useMemo(() => {
    const rawMap = new Map(categoriesList.map((c) => [c.id, c]))
    const displayMap = new Map<string, string>()
    for (const cat of categoriesList) {
      const parent = cat.parentId ? rawMap.get(cat.parentId) : undefined
      displayMap.set(`${cat.txType}::${cat.name}`, parent ? `${parent.name} / ${cat.name}` : cat.name)
    }
    return displayMap
  }, [categoriesList])

  const listFilterCategoryOptions = useMemo(() => {
    // 篩選只列子分類；舊紀錄若用了母分類名稱也保留該名稱可篩
    const names = new Set<string>()
    for (const c of categoriesList) {
      if (c.txType !== 'transfer' && c.parentId) names.add(c.name)
    }
    for (const tx of transactions) {
      if (tx.category && tx.type !== 'transfer') names.add(tx.category)
    }
    return Array.from(names)
  }, [categoriesList, transactions])

  const cloudInvoicePseudoTxs = useMemo<Transaction[]>(
    () =>
      unpostedInvoices(cloudInvoices, transactions)
        .map((inv) => ({
          id: `CLOUDINV::${inv.invoiceNumber}`,
          date: inv.date,
          type: 'expense' as const,
          category: inv.category || '載具匯入',
          amount: inv.amount,
          accountId: inv.accountId || defaultPhysicalAccountId(accounts),
          virtualAccountId: inv.virtualAccountId || '',
          toAccountId: '',
          toVirtualAccountId: '',
          note: inv.note,
          createdAt: inv.fetchedAt.replace('T', ' '),
          relatedId: inv.invoiceNumber,
          synced: true,
          currency: inv.currency || 'TWD',
        })),
    [cloudInvoices, accounts, transactions],
  )

  const familyPseudoTxs = useMemo<Transaction[]>(
    () =>
      config.familyEnabled && config.familyMemberId
        ? familyRequests
            .filter(
              (req) =>
                (req.recipientId === config.familyMemberId &&
                  (req.status === 'pending' || req.status === 'processing')) ||
                // 發出方持續看到自己發出的通知與狀態（只有被拒絕可刪除、不可取消撤回）
                req.senderId === config.familyMemberId,
            )
            .map((req) => ({
              id: `FAMILYREQ::${req.requestId}`,
              date: req.date,
              type: req.type,
              category: FAMILY_CATEGORY,
              amount: req.amount,
              accountId: defaultPhysicalAccountId(accounts),
              virtualAccountId: '',
              toAccountId: '',
              toVirtualAccountId: '',
              note: req.note,
              createdAt: req.createdAt,
              relatedId: req.requestId,
              synced: true,
              currency: req.currency || 'TWD',
            }))
        : [],
    [familyRequests, accounts, config.familyEnabled, config.familyMemberId],
  )

  const groupedTransactions = useMemo(() => {
    let source = [...visibleTransactions, ...cloudInvoicePseudoTxs, ...familyPseudoTxs]
    if (listDateMode === 'range' && (listRangeStart || listRangeEnd)) {
      source = source.filter(
        (tx) =>
          (!listRangeStart || tx.date >= listRangeStart) &&
          (!listRangeEnd || tx.date <= listRangeEnd),
      )
    } else if (listDateMode === 'wheel' && listFilterDate) {
      source = source.filter((tx) => tx.date === listFilterDate)
    }
    if (listFilterPhysicalAccountId) {
      source = source.filter(
        (tx) =>
          tx.accountId === listFilterPhysicalAccountId ||
          (tx.type === 'transfer' && tx.toAccountId === listFilterPhysicalAccountId),
      )
    }
    if (listFilterVirtualAccountId) {
      source = source.filter(
        (tx) =>
          tx.virtualAccountId === listFilterVirtualAccountId ||
          tx.toVirtualAccountId === listFilterVirtualAccountId,
      )
    }
    if (listFilterCategory) {
      source = source.filter((tx) => tx.category === listFilterCategory)
    }

    const groups = new Map<string, Transaction[]>()
    for (const tx of source) {
      const key = tx.date || '未知日期'
      const list = groups.get(key)
      if (list) list.push(tx)
      else groups.set(key, [tx])
    }

    return Array.from(groups.entries())
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([dateKey, items]) => {
        const label =
          dateKey === todayLabelDate
            ? `今天 · ${dateKey}`
            : dateKey === yesterdayLabelDate
              ? `昨天 · ${dateKey}`
              : dateKey
        const dailyExpenseByCurrency = new Map<string, number>()
        const accountsMapForDaily = new Map(accounts.map((a) => [a.id, a]))
        for (const i of items) {
          if (i.type !== 'expense') continue
          // 家人通知未入帳不計入當日支出小計
          if (i.id.startsWith('FAMILYREQ::')) continue
          const cur = txCurrency(i, accountsMapForDaily)
          dailyExpenseByCurrency.set(cur, (dailyExpenseByCurrency.get(cur) ?? 0) + i.amount)
        }
        return { dateKey, label, items, dailyExpenseByCurrency }
      })
  }, [
    visibleTransactions,
    cloudInvoicePseudoTxs,
    familyPseudoTxs,
    accounts,
    listFilterDate,
    listFilterPhysicalAccountId,
    listFilterVirtualAccountId,
    listFilterCategory,
    listDateMode,
    listRangeStart,
    listRangeEnd,
    todayLabelDate,
    yesterdayLabelDate,
  ])

  // 明細增量渲染：先畫 100 筆，滑到底部哨兵再加 100；篩選改變重置
  useEffect(() => {
    setListVisibleCount(100)
  }, [listFilterDate, listFilterPhysicalAccountId, listFilterVirtualAccountId, listFilterCategory, listDateMode, listRangeStart, listRangeEnd])
  const groupedTotalCount = groupedTransactions.reduce((sum, g) => sum + g.items.length, 0)
  useEffect(() => {
    const sentinel = listSentinelRef.current
    if (!sentinel) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setListVisibleCount((n) => (n < groupedTotalCount ? n + 100 : n))
        }
      },
      { rootMargin: '400px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [groupedTotalCount, tab])
  const visibleGroupedTransactions = useMemo(() => {
    let remaining = listVisibleCount
    const result: typeof groupedTransactions = []
    for (const group of groupedTransactions) {
      if (remaining <= 0) break
      if (group.items.length <= remaining) {
        result.push(group)
        remaining -= group.items.length
      } else {
        result.push({ ...group, items: group.items.slice(0, remaining) })
        remaining = 0
      }
    }
    return result
  }, [groupedTransactions, listVisibleCount])

  const selectedAccountDetails = useMemo(() => {
    if (!detailAccountId) return null
    const target = accounts.find((a) => a.id === detailAccountId)
    if (!target) return null

    const isVirtual = target.kind === 'virtual'
    const inScope = (physicalId: string, virtualId?: string) =>
      isVirtual ? virtualId === target.id : physicalId === target.id
    const inPeriod = (date: string) =>
      (!accDetailRangeStart || date >= accDetailRangeStart) &&
      (!accDetailRangeEnd || date <= accDetailRangeEnd)

    const items = visibleTransactions
      .filter(
        (tx) =>
          inPeriod(tx.date) &&
          (inScope(tx.accountId, tx.virtualAccountId) ||
            (tx.type === 'transfer' &&
              tx.toAccountId &&
              inScope(tx.toAccountId, tx.toVirtualAccountId))),
      )
      .sort((a, b) => b.date.localeCompare(a.date))

    // 小計依幣別分開（虛擬帳戶不跨幣別相加）；負債帳戶套符號與逐筆一致
    const accountsMap = new Map(accounts.map((a) => [a.id, a]))
    const periodNetByCurrency = new Map<string, number>()
    const addNet = (currency: string, delta: number) =>
      periodNetByCurrency.set(currency, (periodNetByCurrency.get(currency) ?? 0) + delta)
    for (const tx of items) {
      const cur = txCurrency(tx, accountsMap)
      if (tx.type === 'income') {
        addNet(cur, tx.amount)
      } else if (tx.type === 'expense') {
        addNet(cur, -tx.amount)
      } else if (tx.type === 'transfer') {
        const fromInScope = inScope(tx.accountId, tx.virtualAccountId)
        const toInScope = Boolean(
          tx.toAccountId && inScope(tx.toAccountId, tx.toVirtualAccountId),
        )
        if (fromInScope && !toInScope) addNet(cur, -tx.amount)
        else if (!fromInScope && toInScope) addNet(tx.toCurrency || cur, txToAmount(tx))
        else if (fromInScope && toInScope && tx.accountId !== tx.toAccountId) {
          addNet(tx.toCurrency || cur, txToAmount(tx))
          addNet(cur, -tx.amount)
        }
      }
    }
    if (target.type === 'liability') {
      for (const [cur, net] of periodNetByCurrency) periodNetByCurrency.set(cur, -net)
    }

    return { account: target, items, periodNetByCurrency }
  }, [detailAccountId, accDetailRangeStart, accDetailRangeEnd, accounts, visibleTransactions])

  const selectedCategoryDetails = useMemo(() => {
    if (!detailCategoryId) return null
    const target = categoriesList.find((c) => c.id === detailCategoryId)
    if (!target) return null

    const childNames = target.parentId
      ? []
      : categoriesList
          .filter((c) => c.parentId === target.id && c.txType === target.txType)
          .map((c) => c.name)
    const scopeNames = new Set([target.name, ...childNames])
    const inPeriod = (date: string) =>
      (!catDetailRangeStart || date >= catDetailRangeStart) &&
      (!catDetailRangeEnd || date <= catDetailRangeEnd)

    const items = visibleTransactions
      .filter(
        (tx) =>
          inPeriod(tx.date) &&
          tx.type === target.txType &&
          scopeNames.has(tx.category),
      )
      .sort((a, b) => b.date.localeCompare(a.date))

    const accountsById = new Map(accounts.map((a) => [a.id, a]))
    const totalsByCurrency = new Map<string, number>()
    for (const tx of items) {
      const cur = txCurrency(tx, accountsById)
      totalsByCurrency.set(cur, (totalsByCurrency.get(cur) ?? 0) + tx.amount)
    }
    const totalAmount = items.reduce((sum, tx) => sum + tx.amount, 0)
    return { category: target, items, totalAmount, totalsByCurrency }
  }, [detailCategoryId, catDetailRangeStart, catDetailRangeEnd, categoriesList, visibleTransactions, accounts])

  // 總金額彙總表：單次掃描算完並快取，進出頁面不重算（項目 11）
  const aggregates = useMemo(
    () => computeAggregates(accounts, categoriesList, visibleTransactions),
    [accounts, categoriesList, visibleTransactions],
  )
  const accountBalances = aggregates.accountBalances
  const accountsById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])
  const txAccountLabel = (tx: Transaction) => {
    const side = (physicalId: string, virtualId?: string) => {
      const physical = accountsById.get(physicalId)?.name || physicalId
      const virtual = virtualId ? accountsById.get(virtualId)?.name : ''
      return virtual ? `${physical} / ${virtual}` : physical
    }
    return tx.type === 'transfer'
      ? `${side(tx.accountId, tx.virtualAccountId)} → ${side(tx.toAccountId || '', tx.toVirtualAccountId)}`
      : side(tx.accountId, tx.virtualAccountId)
  }

  const updateConfig = (patch: Partial<SyncConfig>) => {
    const next = { ...configRef.current, ...patch }
    configRef.current = next
    saveSyncConfig(next)
    setConfig(next)
  }

  const updateTransactions = (next: Transaction[]) => {
    transactionsRef.current = next
    setTransactions(next)
    saveTransactions(next)
  }

  const updateAccounts = (next: Account[]) => {
    accountsRef.current = next
    setAccounts(next)
    saveAccounts(next)
  }

  const updateCategories = (next: CategoryItem[]) => {
    categoriesRef.current = next
    setCategoriesList(next)
    saveCategories(next)
  }

  const updateRecurringRules = (next: RecurringRule[]) => {
    recurringRef.current = next
    setRecurringRules(next)
    saveRecurringRules(next)
  }

  // 彙總表同步到 Google Sheet 的 Summary 分頁（項目 11）：資料變動後 debounce 2 秒寫入
  const summarySyncTimerRef = useRef<number | null>(null)
  const summaryFirstRunRef = useRef(true)
  useEffect(() => {
    if (summaryFirstRunRef.current) {
      summaryFirstRunRef.current = false
      return
    }
    if (!authSession || !config.spreadsheetId.trim()) return
    if (summarySyncTimerRef.current) window.clearTimeout(summarySyncTimerRef.current)
    summarySyncTimerRef.current = window.setTimeout(() => {
      if (isStorageCorrupted()) return
      void enqueueSync(() =>
        syncSummaryToSheet(
          authSession.accessToken,
          config.spreadsheetId.trim(),
          config.summarySheetName?.trim() || 'Summary',
          accountsRef.current,
          aggregates,
          transactionsRef.current,
        ),
      ).catch(() => {
        // 彙總表同步失敗不影響記帳，下次資料變動會再試
      })
    }, 2000)
    return () => {
      if (summarySyncTimerRef.current) window.clearTimeout(summarySyncTimerRef.current)
    }
  }, [aggregates, accounts, authSession, config.spreadsheetId, config.summarySheetName])

  const processDueRecurringRules = async (
    rulesList: RecurringRule[],
    txList: Transaction[],
    session: AuthSession | null,
    sheetId: string,
    txSheetName: string,
    recSheetName: string,
    nestedInSyncQueue = false,
  ): Promise<{
    postedCount: number
    updatedTransactions: Transaction[]
    updatedRules: RecurringRule[]
  }> => {
    if (recurringCheckInFlightRef.current) {
      return { postedCount: 0, updatedTransactions: txList, updatedRules: rulesList }
    }
    recurringCheckInFlightRef.current = true
    try {
      const { newTxs, watermarkByRuleId, nextRules } = planRecurringPosting(
        rulesList,
        txList,
        getTodayDateString(),
        accounts,
        { nowIso: formatTaipeiDateTime(new Date()) },
      )

      if (newTxs.length === 0 && watermarkByRuleId.size === 0) {
        return { postedCount: 0, updatedTransactions: txList, updatedRules: rulesList }
      }

      let nextTxs = [...newTxs, ...txList]

      updateRecurringRules(nextRules)
      updateTransactions(nextTxs)

      const recurringVersion = watermarkByRuleId.size > 0 ? markMasterDirty('recurring') : 0
      if (session && sheetId.trim() && !isStorageCorrupted()) {
        try {
          await enqueueSync(async () => {
            if (newTxs.length > 0) {
              await appendTransactionsToSheet(
                session.accessToken,
                sheetId.trim(),
                txSheetName.trim() || 'Transactions',
                newTxs,
              )
              const postedIds = new Set(newTxs.map((t) => t.id))
              nextTxs = transactionsRef.current.map((t) =>
                postedIds.has(t.id) &&
                JSON.stringify({ ...t, synced: false, syncState: 'pendingCreate' }) ===
                  JSON.stringify(newTxs.find((n) => n.id === t.id))
                  ? { ...t, synced: true, syncState: 'synced' as const }
                  : t,
              )
              updateTransactions(nextTxs)
            }
            await syncRecurringToSheet(
              session.accessToken,
              sheetId.trim(),
              recSheetName.trim() || 'Recurring',
              recurringRef.current,
            )
            if (recurringVersion > 0) clearMasterDirtyUpTo('recurring', recurringVersion)
          }, { nested: nestedInSyncQueue })
        } catch {
          // 若網路或授權暫時失敗，已先保存在本地待同步
        }
      }

      return {
        postedCount: newTxs.length,
        updatedTransactions: nextTxs,
        updatedRules: nextRules,
      }
    } finally {
      recurringCheckInFlightRef.current = false
    }
  }

  const handleTypeChange = (nextType: TransactionType) => {
    setTxType(nextType)
    setCategory(firstSelectableCategoryName(categoriesList, nextType))
  }

  const handleGoogleSignIn = async () => {
    setNotice(null)
    setBusy(true)
    try {
      const session = await requestGoogleAccessToken(config.clientId)
      saveAuthSession(session)
      setGoogleAuthHistory(true)
      setAuthSession(session)

      // 絕對 ID 綁定優先；暫時性錯誤（429/5xx/網路）中止請重試，不誤綁/不清本機；
      // 真的不可存取才走名稱搜尋；同名多份讓使用者選（取消即中止）；新建前 pending 檢查不可繞過
      let preferredId = configRef.current.spreadsheetId?.trim() || ''
      const pendingCount = transactionsRef.current.filter(
        (t) => (t.syncState ?? (t.synced ? 'synced' : 'pendingCreate')) !== 'synced',
      ).length
      const confirmCreateNew = (): boolean =>
        window.confirm(
          '找不到既有帳本，將建立新的試算表。' +
            (pendingCount > 0
              ? `本機有 ${pendingCount} 筆待同步紀錄，建立新帳本會清除本機資料，確定要繼續嗎？`
              : '確定要建立嗎？'),
        )
      if (preferredId) {
        let verified: { spreadsheetId: string; spreadsheetTitle: string } | null = null
        try {
          verified = await verifySpreadsheetAccess(session.accessToken, preferredId)
        } catch {
          showNotice({ kind: 'error', text: '驗證試算表連線失敗（暫時性錯誤），請稍後再試，未變更本機資料' })
          setBusy(false)
          return
        }
        if (!verified) {
          // ID 不可存取（404/403 等）：改走名稱搜尋，但綁定前要使用者確認
          preferredId = ''
          let candidates: Awaited<ReturnType<typeof listExistingSyncPennySpreadsheets>>
          try {
            candidates = await listExistingSyncPennySpreadsheets(session.accessToken)
          } catch {
            showNotice({ kind: 'error', text: '搜尋帳本失敗（暫時性錯誤），請稍後再試，未變更本機資料' })
            setBusy(false)
            return
          }
          if (candidates.length > 1) {
            const choice = window.prompt(
              `原帳本無法存取。找到 ${candidates.length} 份同名帳本，請輸入要連結的編號（取消則中止）：\n` +
                candidates.map((c, i) => `${i + 1}. ${c.spreadsheetTitle} (${c.spreadsheetId.slice(0, 8)}…)`).join('\n'),
              '1',
            )
            if (choice === null) {
              setBusy(false)
              return
            }
            const picked = candidates[Number(choice) - 1]
            if (!picked) {
              showNotice({ kind: 'error', text: '編號無效，已中止登入，未變更本機資料' })
              setBusy(false)
              return
            }
            preferredId = picked.spreadsheetId
          } else if (candidates.length === 1) {
            const ok = window.confirm(
              `原帳本無法存取，找到另一份同名帳本「${candidates[0].spreadsheetTitle}」，確定要改連結這份嗎？` +
                (pendingCount > 0 ? `本機 ${pendingCount} 筆待同步紀錄將併入該帳本。` : ''),
            )
            if (!ok) {
              setBusy(false)
              return
            }
            preferredId = candidates[0].spreadsheetId
          } else if (!confirmCreateNew()) {
            setBusy(false)
            return
          }
        }
      } else {
        // 本機無 ID：先查既有帳本，沒有才新建（新建前 pending 確認不可繞過）
        let candidates: Awaited<ReturnType<typeof listExistingSyncPennySpreadsheets>>
        try {
          candidates = await listExistingSyncPennySpreadsheets(session.accessToken)
        } catch {
          showNotice({ kind: 'error', text: '搜尋帳本失敗（暫時性錯誤），請稍後再試，未變更本機資料' })
          setBusy(false)
          return
        }
        if (candidates.length === 0 && !confirmCreateNew()) {
          setBusy(false)
          return
        }
        if (candidates.length > 1) {
          const choice = window.prompt(
            `找到 ${candidates.length} 份同名帳本，請輸入要連結的編號（取消則中止）：\n` +
              candidates.map((c, i) => `${i + 1}. ${c.spreadsheetTitle} (${c.spreadsheetId.slice(0, 8)}…)`).join('\n'),
            '1',
          )
          if (choice === null) {
            setBusy(false)
            return
          }
          const picked = candidates[Number(choice) - 1]
          if (!picked) {
            showNotice({ kind: 'error', text: '編號無效，已中止登入，未變更本機資料' })
            setBusy(false)
            return
          }
          preferredId = picked.spreadsheetId
        } else if (candidates.length === 1) {
          preferredId = candidates[0].spreadsheetId
        }
      }
      const sheet = await enqueueSync(() =>
        findOrCreateSyncPennySpreadsheet(
          session.accessToken,
          'SyncPenny 帳本',
          preferredId,
          config.sheetName || 'Transactions',
          config.accountsSheetName || 'Accounts',
          config.categoriesSheetName || 'Categories',
          config.recurringSheetName || 'Recurring',
          config.summarySheetName || 'Summary',
        ),
      )

      updateConfig({
        spreadsheetId: sheet.spreadsheetId,
        spreadsheetTitle: sheet.spreadsheetTitle,
        sheetName: sheet.sheetName,
        accountsSheetName: sheet.accountsSheetName,
        categoriesSheetName: sheet.categoriesSheetName,
        recurringSheetName: sheet.recurringSheetName,
        summarySheetName: sheet.summarySheetName,
      })

      if (sheet.created) {
        const freshAccounts = sheet.accounts ?? createDefaultAccounts()
        const freshCategories = sheet.categories ?? createDefaultCategories()
        updateTransactions([])
        updateAccounts(freshAccounts)
        updateCategories(freshCategories)
        updateRecurringRules([])
        setAccountId(freshAccounts[0]?.id || '')
        setToAccountId(freshAccounts[0]?.id || '')
        setCategory(firstSelectableCategoryName(freshCategories, 'expense'))
        showNotice({
          kind: 'success',
          text: `已登入 Google 並自動建立專屬試算表「${sheet.spreadsheetTitle}」，設定完成！`,
        })
      } else {
        const [remoteTx, remoteAccounts, remoteCategories, remoteRecurring] = await Promise.all([
          fetchTransactionsFromSheet(
            session.accessToken,
            sheet.spreadsheetId,
            sheet.sheetName,
          ),
          fetchAccountsFromSheet(
            session.accessToken,
            sheet.spreadsheetId,
            sheet.accountsSheetName,
          ),
          fetchCategoriesFromSheet(
            session.accessToken,
            sheet.spreadsheetId,
            sheet.categoriesSheetName,
          ),
          fetchRecurringFromSheet(
            session.accessToken,
            sheet.spreadsheetId,
            sheet.recurringSheetName,
          ),
        ])
        if (remoteAccounts.length > 0 && !masterDirtyRef.current.accounts) {
          updateAccounts(remoteAccounts)
        } else if (remoteAccounts.length === 0 && !isStorageCorrupted()) {
          await enqueueSync(() =>
            syncAccountsToSheet(
              session.accessToken,
              sheet.spreadsheetId,
              sheet.accountsSheetName,
              accountsRef.current,
            ),
          )
        }
        if (remoteCategories.length > 0 && !masterDirtyRef.current.categories) {
          updateCategories(remoteCategories)
        } else if (remoteCategories.length === 0 && !isStorageCorrupted()) {
          await enqueueSync(() =>
            syncCategoriesToSheet(
              session.accessToken,
              sheet.spreadsheetId,
              sheet.categoriesSheetName,
              categoriesRef.current,
            ),
          )
        }
        const effectiveAccounts = remoteAccounts.length > 0 ? remoteAccounts : accounts
        const effectiveRules = migrateRecurringAccountRefs(effectiveAccounts, remoteRecurring.length > 0 ? remoteRecurring : recurringRules)
        if (remoteRecurring.length > 0 && !masterDirtyRef.current.recurring) {
          updateRecurringRules(effectiveRules)
        } else if (recurringRules.length > 0 && remoteRecurring.length === 0 && !isStorageCorrupted()) {
          await enqueueSync(() =>
            syncRecurringToSheet(
              session.accessToken,
              sheet.spreadsheetId,
              sheet.recurringSheetName,
              recurringRef.current,
            ),
          )
        }

        const merged = migrateTransactionAccountRefs(
          effectiveAccounts,
          mergeRemoteTransactions(remoteTx, transactionsRef.current),
        )
        updateTransactions(merged)

        const recResult = await processDueRecurringRules(
          effectiveRules,
          merged,
          session,
          sheet.spreadsheetId,
          sheet.sheetName,
          sheet.recurringSheetName,
        )
        showNotice({
          kind: 'success',
          text:
            `已登入 Google 並自動連結試算表「${sheet.spreadsheetTitle}」，設定完成！` +
            (recResult.postedCount > 0
              ? ` 已自動補登 ${recResult.postedCount} 筆固定收支。`
              : ''),
        })
      }
    } catch (err) {
      showNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Google 授權或設定失敗',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleGoogleSignOut = () => {
    if (authSession?.accessToken) {
      revokeGoogleAccessToken(authSession.accessToken)
    }
    clearAuthSession()
    setGoogleAuthHistory(false)
    setAuthSession(null)
    showNotice({ kind: 'info', text: '已清除本次登入工作階段' })
  }

  const handleClearLocalCache = () => {
    if (totalPendingCount > 0) {
      const ok = window.confirm(
        `尚有 ${totalPendingCount} 項待同步（交易 ${pendingTransactions.length} 筆` +
          (pendingMasterCount > 0 ? `、主檔 ${pendingMasterCount} 類` : '') +
          '），清除後將遺失且無法回復。建議先同步再清除，仍要清除嗎？',
      )
      if (!ok) return
    }
    if (authSession?.accessToken) {
      revokeGoogleAccessToken(authSession.accessToken)
    }
    clearAllLocalData()
    const freshAccounts = createDefaultAccounts()
    const freshCategories = createDefaultCategories()
    setAuthSession(null)
    updateTransactions([])
    updateAccounts(freshAccounts)
    updateCategories(freshCategories)
    updateRecurringRules([])
    updateCloudInvoices([])
    resetMasterDirty()
    setScriptAdminSet(null)
    setScriptKeySet(null)
    const freshConfig = loadSyncConfig()
    configRef.current = freshConfig
    setConfig(freshConfig)
    setAccountId(freshAccounts[0]?.id || '')
    setToAccountId(freshAccounts[0]?.id || '')
    setCategory(firstSelectableCategoryName(freshCategories, 'expense'))
    showNotice({
      kind: 'info',
      text: '已清除本機快取並重設為初始狀態，請重新點擊 Google 登入以建立或連結帳本。',
    })
  }

  const syncPendingToGoogle = async (targetList?: Transaction[]) => {
    return enqueueSync(async () => {
      const list = targetList ?? transactionsRef.current
      const stateOf = (t: Transaction) =>
        t.syncState ?? (t.synced ? 'synced' : 'pendingCreate')
      const pending = list.filter((t) => stateOf(t) !== 'synced')
      if (pending.length === 0) return
      if (getCorruptedStorageKeys().length > 0) {
        showNotice({ kind: 'error', text: '本機資料損壞，已停止同步，請先從 Google Sheet 重新讀取' })
        return
      }
      if (!configRef.current.spreadsheetId.trim()) {
        showNotice({ kind: 'error', text: '尚未設定目標 Google Sheet，請先到「設定」完成連線' })
        return
      }
      const activeSession = await ensureGoogleAuthSession()
      if (!activeSession) {
        showNotice({ kind: 'error', text: 'Google 授權已過期或尚未登入，請到「設定」重新授權後再同步' })
        return
      }
      const sheetId = configRef.current.spreadsheetId.trim()
      const sheetName = configRef.current.sheetName.trim() || 'Transactions'
      setBusy(true)
      try {
        const creates = pending.filter((t) => stateOf(t) === 'pendingCreate')
        const updates = pending.filter((t) => stateOf(t) === 'pendingUpdate')
        const deletes = pending.filter((t) => stateOf(t) === 'pendingDelete')
        if (creates.length > 0) {
          await appendTransactionsToSheet(activeSession.accessToken, sheetId, sheetName, creates)
        }
        for (const tx of updates) {
          const ok = await updateTransactionInSheet(activeSession.accessToken, sheetId, sheetName, tx)
          if (!ok) {
            await appendTransactionsToSheet(activeSession.accessToken, sheetId, sheetName, [tx])
          }
        }
        if (deletes.length > 0) {
          await deleteTransactionsFromSheet(
            activeSession.accessToken,
            sheetId,
            sheetName,
            deletes.map((t) => t.id),
          )
        }
        // 只標記內容與送出快照相同者；push 期間被編輯的保留 pending 下次再送
        const sentById = new Map(pending.map((p) => [p.id, JSON.stringify(p)]))
        const updated = transactionsRef.current
          .filter(
            (t) =>
              !(
                sentById.has(t.id) &&
                stateOf(t) === 'pendingDelete' &&
                JSON.stringify(t) === sentById.get(t.id)
              ),
          )
          .map((item) =>
            sentById.has(item.id) && JSON.stringify(item) === sentById.get(item.id)
              ? { ...item, synced: true, syncState: 'synced' as const }
              : item,
          )
        updateTransactions(updated)
        showNotice({ kind: 'success', text: `已成功同步 ${pending.length} 筆紀錄至 Google Sheet！` })
      } catch (err) {
        showNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '同步失敗，資料仍安全保存在本地',
        })
      } finally {
        setBusy(false)
      }
    })
  }

  const archivedWarnedSignatureRef = useRef('')
  /** 啟動 pull 後檢查封存帳戶即時餘額，非零警告（同一狀態只警告一次） */
  const warnArchivedNonZero = (accs: Account[], txs: Transaction[]) => {
    const agg = computeAggregates(
      accs,
      [],
      txs.filter((t) => t.syncState !== 'pendingDelete'),
    )
    const problems = archivedNonZeroProblems(accs, agg)
    const signature = problems.join('|')
    if (problems.length > 0 && signature !== archivedWarnedSignatureRef.current) {
      archivedWarnedSignatureRef.current = signature
      showNotice({
        kind: 'error',
        text: `警告：封存帳戶餘額未歸零（不計入淨資產）：${problems.join('；')}`,
      })
    }
  }

  const pullFromSheet = async (silent = false) => {
    if (pullInFlightRef.current) return
    pullInFlightRef.current = true
    try {
      return await enqueueSync(() => pullFromSheetInner(silent))
    } finally {
      pullInFlightRef.current = false
    }
  }

  const pullFromSheetInner = async (silent = false) => {
    if (!config.spreadsheetId.trim()) {
      if (!silent) {
        showNotice({ kind: 'error', text: '請先登入 Google 並設定試算表' })
      }
      return
    }
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      if (!silent) {
        showNotice({ kind: 'error', text: 'Google 授權已過期或尚未登入，請到「設定」重新授權' })
      }
      return
    }
    setBusy(true)
    if (!silent) setNotice(null)
    try {
      // 單一 batchGet 讀回全部分頁（分頁確保有 session 快取）；失敗整體拋錯不 merge
      const pulled = await fetchAllSheetData(activeSession.accessToken, config.spreadsheetId.trim(), {
        sheetName: config.sheetName.trim() || 'Transactions',
        accountsSheetName: config.accountsSheetName.trim() || 'Accounts',
        categoriesSheetName: config.categoriesSheetName.trim() || 'Categories',
        recurringSheetName: config.recurringSheetName?.trim() || 'Recurring',
        summarySheetName: config.summarySheetName?.trim() || 'Summary',
        cloudInvoicesSheetName: config.cloudInvoicesSheetName?.trim() || 'CloudInvoices',
      })
      const remoteTx = pulled.transactions
      const remoteAccounts = pulled.accounts
      const remoteCategories = pulled.categories
      const remoteRecurring = pulled.recurring
      const remoteCloudInvoices = pulled.cloudInvoices
      // batchGet 成功即代表 AppConfig 讀取成功；失敗時上方已拋錯，不會把本機舊值 patch 回去
      const appConfigReadOk = true
      const remoteAppConfigValues = pulled.appConfig
      // 發票 Web App URL 與金鑰設定狀態以試算表 AppConfig 為準自動讀回；試算表沒有而本機有時補寫上去
      const remoteInvoiceUrl = remoteAppConfigValues.invoiceScriptUrl?.trim() || ''
      const remoteKeySetAtRaw = remoteAppConfigValues.invoiceKeySetAt?.trim() || ''
      const remoteKeySetAt = remoteKeySetAtRaw.endsWith('Z')
        ? formatTaipeiDateTime(new Date(remoteKeySetAtRaw))
        : remoteKeySetAtRaw
      const appConfigPatch: Record<string, string> = {}
      if (remoteInvoiceUrl && remoteInvoiceUrl !== configRef.current.invoiceScriptUrl) {
        if (!isValidScriptUrl(remoteInvoiceUrl)) {
          showNotice({ kind: 'error', text: '試算表中的 Web App URL 格式異常，已拒絕自動套用' })
        } else if (
          !configRef.current.invoiceScriptUrl ||
          window.confirm('試算表中的 Web App URL 與本機不同，確定要套用試算表的 URL 嗎？')
        ) {
          updateConfig({ invoiceScriptUrl: remoteInvoiceUrl })
        }
      } else if (!remoteInvoiceUrl && configRef.current.invoiceScriptUrl?.trim()) {
        appConfigPatch.invoiceScriptUrl = configRef.current.invoiceScriptUrl.trim()
      }
      if (remoteKeySetAt && remoteKeySetAt !== configRef.current.invoiceKeySetAt) {
        updateConfig({ invoiceKeySetAt: remoteKeySetAt })
      } else if (!remoteKeySetAt && configRef.current.invoiceKeySetAt) {
        appConfigPatch.invoiceKeySetAt = configRef.current.invoiceKeySetAt
      }
      if (remoteKeySetAt && remoteKeySetAt !== remoteKeySetAtRaw) {
        appConfigPatch.invoiceKeySetAt = remoteKeySetAt
      }
      const remoteAdminSetAt = remoteAppConfigValues.invoiceAdminSetAt?.trim() || ''
      if (remoteAdminSetAt && remoteAdminSetAt !== configRef.current.invoiceAdminSetAt) {
        updateConfig({ invoiceAdminSetAt: remoteAdminSetAt })
      } else if (!remoteAdminSetAt && configRef.current.invoiceAdminSetAt) {
        appConfigPatch.invoiceAdminSetAt = configRef.current.invoiceAdminSetAt
      }
      // 家庭通知設定以試算表 AppConfig 復原（清快取後免重設）；本機有而試算表沒有時補寫
      const remoteFamilySheetId = remoteAppConfigValues.familySpreadsheetId?.trim() || ''
      if (remoteFamilySheetId && remoteFamilySheetId !== configRef.current.familySpreadsheetId) {
        if (!configRef.current.familySpreadsheetId) {
          updateConfig({
            familySpreadsheetId: remoteFamilySheetId,
            familyEnabled: remoteAppConfigValues.familyEnabled === 'TRUE',
            familyMemberId: remoteAppConfigValues.familyMemberId?.trim() || '',
            familyPickerApiKey:
              remoteAppConfigValues.familyPickerApiKey?.trim() ||
              configRef.current.familyPickerApiKey,
          })
        }
      } else if (!remoteFamilySheetId && configRef.current.familySpreadsheetId) {
        appConfigPatch.familySpreadsheetId = configRef.current.familySpreadsheetId
        appConfigPatch.familyEnabled = configRef.current.familyEnabled ? 'TRUE' : 'FALSE'
        if (configRef.current.familyMemberId) {
          appConfigPatch.familyMemberId = configRef.current.familyMemberId
        }
        if (configRef.current.familyPickerApiKey) {
          appConfigPatch.familyPickerApiKey = configRef.current.familyPickerApiKey
        }
      }
      if (appConfigReadOk && Object.keys(appConfigPatch).length > 0 && !isStorageCorrupted()) {
        // 不標 nested：排在 pull 之後執行，不與 pull 後半段併發（void 不 await，無死結）
        void enqueueSync(() =>
          syncAppConfigToSheet(
            activeSession.accessToken,
            config.spreadsheetId.trim(),
            appConfigPatch,
          ),
        ).catch(() => {})
      }
      updateCloudInvoices(remoteCloudInvoices)

      // 主檔本機有待辦時不被遠端覆蓋
      if (remoteAccounts.length > 0 && !masterDirtyRef.current.accounts) {
        updateAccounts(remoteAccounts)
      }
      if (remoteCategories.length > 0 && !masterDirtyRef.current.categories) {
        updateCategories(remoteCategories)
      }
      const effectiveAccounts =
        remoteAccounts.length > 0 && !masterDirtyRef.current.accounts
          ? remoteAccounts
          : accountsRef.current
      const effectiveRules = migrateRecurringAccountRefs(
        effectiveAccounts,
        remoteRecurring.length > 0 && !masterDirtyRef.current.recurring
          ? remoteRecurring
          : recurringRef.current,
      )
      if (remoteRecurring.length > 0 && !masterDirtyRef.current.recurring) {
        updateRecurringRules(effectiveRules)
      }

      const merged = migrateTransactionAccountRefs(
        effectiveAccounts,
        mergeRemoteTransactions(remoteTx, transactionsRef.current),
      )
      updateTransactions(merged)

      const recResult = await processDueRecurringRules(
        effectiveRules,
        merged,
        activeSession,
        config.spreadsheetId.trim(),
        config.sheetName.trim() || 'Transactions',
        config.recurringSheetName?.trim() || 'Recurring',
        true, // 已在 pull 的佇列任務內，巢狀直接執行避免死結
      )

      // pull 復原成功：解除本機損壞凍結
      if (isStorageCorrupted()) {
        clearCorruptedStorageKeys()
        showNotice({ kind: 'success', text: '已從 Google Sheet 重新讀取，本機資料已復原' })
      }
      warnArchivedNonZero(effectiveAccounts, recResult.updatedTransactions)
      if (!silent) {
        showNotice({
          kind: 'success',
          text:
            `已從 Google Sheet 讀取 ${remoteTx.length} 筆紀錄` +
            (recResult.postedCount > 0
              ? `，並自動補登 ${recResult.postedCount} 筆固定收支`
              : ''),
        })
      } else if (recResult.postedCount > 0) {
        showNotice({
          kind: 'success',
          text: `已自動補登 ${recResult.postedCount} 筆固定收支並同步至 Google Sheet`,
        })
      }
    } catch (err) {
      showNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '讀取試算表失敗',
      })
    } finally {
      setBusy(false)
    }
  }

  const triggerInvoiceSync = async (force = false) => {
    const url = configRef.current.invoiceScriptUrl?.trim()
    const token = configRef.current.invoiceTriggerToken?.trim()
    if (!url || !token || invoiceSyncInFlightRef.current) return
    if (!force && configRef.current.invoiceLastSyncAt) {
      const last = new Date(configRef.current.invoiceLastSyncAt).getTime()
      if (Number.isFinite(last) && Date.now() - last < 60 * 60 * 1000) return
    }
    if (isStorageCorrupted()) return
    invoiceSyncInFlightRef.current = true
    setInvoiceSyncing(true)
    // 手動立即同步跳 toast；自動背景同步只記錄到設定頁提示紀錄
    const notify = force ? showNotice : logNotice
    if (force) showNotice({ kind: 'info', text: '雲端發票同步中…' })
    try {
      const res = await enqueueSync(() =>
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ token, action: 'sync' }),
          redirect: 'follow',
        }),
      )
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        added?: number
        truncated?: boolean
        error?: string
      } | null
      if (!data?.ok) {
        notify({ kind: 'error', text: `雲端發票同步失敗：${data?.error || 'Apps Script 無回應'}` })
        return
      }
      const keyStatusWasUnset = !configRef.current.invoiceKeySetAt
      updateConfig({
        // 撈取不完整時不更新上次同步時間，讓下次開啟 App 立即續撈（不受 1 小時節流擋下）
        ...(data.truncated ? {} : { invoiceLastSyncAt: new Date().toISOString() }),
        invoiceKeySetAt: configRef.current.invoiceKeySetAt || formatTaipeiDateTime(new Date()),
      })
      if (keyStatusWasUnset) {
        void writeAppConfigToSheet(
          { invoiceKeySetAt: configRef.current.invoiceKeySetAt },
          true,
        )
      }
      if (data.truncated) {
        notify({
          kind: 'error',
          text: `雲端發票撈取不完整（本次新增 ${data.added ?? 0} 筆），下次同步續撈`,
        })
      } else if ((data.added ?? 0) > 0) {
        notify({ kind: 'success', text: `雲端發票同步完成，新增 ${data.added} 筆未入帳發票` })
      } else {
        // 沒有新發票也要記錄：手動同步跳 toast，自動背景同步只記 log
        notify({ kind: 'info', text: '雲端發票同步完成，沒有新發票' })
      }
      await pullFromSheet(true)
    } catch (err) {
      notify({
        kind: 'error',
        text: err instanceof Error ? `雲端發票同步失敗：${err.message}` : '雲端發票同步失敗',
      })
    } finally {
      invoiceSyncInFlightRef.current = false
      setInvoiceSyncing(false)
    }
  }



  // ── 家庭通知設定 ──────────────────────────────────────────
  const familyPickerApiKey = () =>
    (import.meta.env.VITE_GOOGLE_API_KEY as string | undefined)?.trim() ||
    config.familyPickerApiKey?.trim() ||
    ''

  /** 同步家庭通知：讀成員與通知、500 天清理、processing 卡死退回 pending。背景不跳 toast。 */
  const triggerFamilySync = async (force = false, silent = false) => {
    const cfg = configRef.current
    if (!cfg.familyEnabled || !cfg.familySpreadsheetId.trim()) return
    if (familySyncInFlightRef.current) return
    if (!force && cfg.familyLastSyncAt) {
      const last = new Date(cfg.familyLastSyncAt).getTime()
      if (Number.isFinite(last) && Date.now() - last < 60 * 60 * 1000) return
    }
    if (isStorageCorrupted()) return
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      if (force) showNotice({ kind: 'error', text: 'Google 授權已過期，請先重新授權' })
      return
    }
    familySyncInFlightRef.current = true
    setFamilySyncing(true)
    const notify = force && !silent ? showNotice : logNotice
    if (force && !silent) showNotice({ kind: 'info', text: '家庭通知同步中…' })
    try {
      const result = await enqueueSync(async () => {
        const sheetId = configRef.current.familySpreadsheetId.trim()
        // 權限檢查：只有被共享編輯權限的家人才能使用；權限被收回即停用同步並提示
        const access = await checkSpreadsheetEditAccess(activeSession.accessToken, sheetId)
        if (!access.canEdit) {
          throw new Error('你對家庭共享試算表沒有編輯權限，請請建立者分享編輯權限給你')
        }
        const { members, requests } = await fetchFamilyData(activeSession.accessToken, sheetId)
        // 身份綁定：以個人帳本試算表 ID 認定本人，一個帳號一位成員、不可選擇冒充
        const myLedgerId = configRef.current.spreadsheetId.trim()
        let bound = members.find((m) => myLedgerId && m.ledgerSpreadsheetId === myLedgerId)
        if (!bound && configRef.current.familyMemberId) {
          const legacy = members.find(
            (m) => m.memberId === configRef.current.familyMemberId && !m.ledgerSpreadsheetId,
          )
          if (legacy && myLedgerId) {
            bound = { ...legacy, ledgerSpreadsheetId: myLedgerId }
            await updateFamilyMember(activeSession.accessToken, sheetId, bound)
            const idx = members.findIndex((m) => m.memberId === bound!.memberId)
            if (idx >= 0) members[idx] = bound
          }
        }
        if (bound && bound.memberId !== configRef.current.familyMemberId) {
          updateConfig({ familyMemberId: bound.memberId })
          void writeAppConfigToSheet({ familyMemberId: bound.memberId }, true)
        }
        const plan = planFamilySync(requests, new Date())
        if (plan.deleteIds.length > 0) {
          await deleteFamilyRequests(activeSession.accessToken, sheetId, plan.deleteIds)
        }
        for (const resetId of plan.resetIds) {
          const req = plan.kept.find((r) => r.requestId === resetId)
          if (req) {
            await updateFamilyRequest(activeSession.accessToken, sheetId, {
              ...req,
              updatedAt: formatTaipeiDateTime(new Date()),
            })
          }
        }
        return { members, requests: plan.kept }
      })
      const myId = configRef.current.familyMemberId
      const prevPendingIds = new Set(
        familyRef.current.requests
          .filter((r) => r.recipientId === myId && r.status === 'pending')
          .map((r) => r.requestId),
      )
      const newPending = result.requests.filter(
        (r) => r.recipientId === myId && r.status === 'pending' && !prevPendingIds.has(r.requestId),
      ).length
      updateFamilyCache(result.members, result.requests)
      updateConfig({ familyLastSyncAt: new Date().toISOString() })
      if (newPending > 0) {
        notify({ kind: 'success', text: `家庭通知同步完成，新增 ${newPending} 筆待處理通知` })
      } else {
        notify({ kind: 'info', text: '家庭通知同步完成，沒有新通知' })
      }
    } catch (err) {
      notify({
        kind: 'error',
        text: err instanceof Error ? `家庭通知同步失敗：${err.message}` : '家庭通知同步失敗',
      })
    } finally {
      familySyncInFlightRef.current = false
      setFamilySyncing(false)
    }
  }

  /** 建立家庭共享試算表（建立者），建立後需在 Google 試算表分享編輯權限給家人 */
  const handleCreateFamilySheet = async () => {
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      showNotice({ kind: 'error', text: 'Google 授權已過期，請先重新授權' })
      return
    }
    setBusy(true)
    try {
      const created = await enqueueSync(() => createFamilySpreadsheet(activeSession.accessToken))
      updateConfig({
        familyEnabled: true,
        familySpreadsheetId: created.spreadsheetId,
        familySpreadsheetTitle: created.spreadsheetTitle,
        familyMemberId: '',
        familyLastSyncAt: '',
      })
      updateFamilyCache([], [])
      showNotice({
        kind: 'success',
        text: '家庭共享試算表已建立。請開啟試算表分享「編輯者」權限給家人，再回來加入成員',
      })
      void writeAppConfigToSheet(
        { familySpreadsheetId: created.spreadsheetId, familyEnabled: 'TRUE' },
        true,
      )
    } catch (err) {
      showNotice({ kind: 'error', text: err instanceof Error ? err.message : '建立失敗' })
    } finally {
      setBusy(false)
    }
  }

  /** 透過 Google Picker 挑選已被分享編輯權限的家庭共享表；無編輯權限擋下 */
  const handlePickFamilySheet = async () => {
    const apiKey = familyApiKeyInput.trim() || familyPickerApiKey()
    if (!apiKey) {
      showNotice({
        kind: 'error',
        text: '尚未設定 Google Picker API key，請先輸入後儲存，或請建立者提供',
      })
      return
    }
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      showNotice({ kind: 'error', text: 'Google 授權已過期，請先重新授權' })
      return
    }
    try {
      const picked = await pickFamilySpreadsheet({
        accessToken: activeSession.accessToken,
        apiKey,
        appId: appIdFromClientId(configRef.current.clientId),
      })
      if (!picked) return
      setBusy(true)
      const access = await enqueueSync(() =>
        checkSpreadsheetEditAccess(activeSession.accessToken, picked.spreadsheetId),
      )
      if (!access.canEdit) {
        showNotice({
          kind: 'error',
          text: '你對這份試算表只有檢視權限，家庭通知需要編輯權限，請請建立者改分享為編輯者',
        })
        return
      }
      updateConfig({
        familyEnabled: true,
        familySpreadsheetId: picked.spreadsheetId,
        familySpreadsheetTitle: access.title || picked.spreadsheetTitle,
        familyMemberId: '',
        familyLastSyncAt: '',
        familyPickerApiKey: apiKey,
      })
      updateFamilyCache([], [])
      showNotice({ kind: 'success', text: '已連結家庭共享試算表，請輸入暱稱加入成員' })
      void writeAppConfigToSheet(
        {
          familySpreadsheetId: picked.spreadsheetId,
          familyEnabled: 'TRUE',
          familyPickerApiKey: apiKey,
        },
        true,
      )
      void triggerFamilySync(true)
    } catch (err) {
      showNotice({ kind: 'error', text: err instanceof Error ? err.message : '選擇試算表失敗' })
    } finally {
      setBusy(false)
    }
  }

  /** 加入成員：暱稱不可重複（即時重讀成員表檢查） */
  const handleJoinFamilyMember = async () => {
    const nickname = familyNicknameInput.trim()
    if (!nickname) {
      showNotice({ kind: 'error', text: '請輸入暱稱' })
      return
    }
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession || !configRef.current.familySpreadsheetId.trim()) {
      showNotice({ kind: 'error', text: 'Google 授權已過期或尚未連結家庭共享試算表' })
      return
    }
    setBusy(true)
    try {
      const member = await enqueueSync(async () => {
        const sheetId = configRef.current.familySpreadsheetId.trim()
        const access = await checkSpreadsheetEditAccess(activeSession.accessToken, sheetId)
        if (!access.canEdit) throw new Error('你對家庭共享試算表沒有編輯權限，無法加入')
        const { members, requests } = await fetchFamilyData(activeSession.accessToken, sheetId)
        const myLedgerId = configRef.current.spreadsheetId.trim()
        if (!myLedgerId) throw new Error('尚未連結個人帳本，無法綁定成員身份')
        if (members.some((m) => m.ledgerSpreadsheetId === myLedgerId)) {
          throw new Error('這個帳號已經是家庭成員，一個帳號只能有一個暱稱；要改名請用修改暱稱')
        }
        if (isNicknameTaken(members, nickname)) {
          throw new Error('此暱稱已被使用，請換一個')
        }
        const joined: FamilyMember = {
          memberId: `MEM-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
          displayName: nickname,
          joinedAt: formatTaipeiDateTime(new Date()),
          isActive: true,
          ledgerSpreadsheetId: myLedgerId,
        }
        await appendFamilyMember(activeSession.accessToken, sheetId, joined)
        updateFamilyCache([...members, joined], requests)
        return joined
      })
      updateConfig({ familyMemberId: member.memberId })
      setFamilyNicknameInput('')
      showNotice({ kind: 'success', text: `已加入家庭成員：${member.displayName}` })
      void writeAppConfigToSheet({ familyMemberId: member.memberId }, true)
    } catch (err) {
      showNotice({ kind: 'error', text: err instanceof Error ? err.message : '加入失敗' })
    } finally {
      setBusy(false)
    }
  }

  /** 修改我的暱稱：身份以帳本綁定認定，只能改本人暱稱、不可重複 */
  const handleRenameFamilyMember = async () => {
    const nickname = familyNicknameInput.trim()
    if (!nickname) {
      showNotice({ kind: 'error', text: '請輸入新暱稱' })
      return
    }
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession || !configRef.current.familySpreadsheetId.trim()) {
      showNotice({ kind: 'error', text: 'Google 授權已過期或尚未連結家庭共享試算表' })
      return
    }
    setBusy(true)
    try {
      const renamed = await enqueueSync(async () => {
        const sheetId = configRef.current.familySpreadsheetId.trim()
        const access = await checkSpreadsheetEditAccess(activeSession.accessToken, sheetId)
        if (!access.canEdit) throw new Error('你對家庭共享試算表沒有編輯權限，無法修改')
        const { members, requests } = await fetchFamilyData(activeSession.accessToken, sheetId)
        const myLedgerId = configRef.current.spreadsheetId.trim()
        const me =
          members.find((m) => myLedgerId && m.ledgerSpreadsheetId === myLedgerId) ||
          members.find((m) => m.memberId === configRef.current.familyMemberId)
        if (!me) throw new Error('找不到你的成員身分，請先加入家庭成員')
        if (isNicknameTaken(members, nickname, me.memberId)) {
          throw new Error('此暱稱已被使用，請換一個')
        }
        const next: FamilyMember = {
          ...me,
          displayName: nickname,
          ledgerSpreadsheetId: me.ledgerSpreadsheetId || myLedgerId,
        }
        const ok = await updateFamilyMember(activeSession.accessToken, sheetId, next)
        if (!ok) throw new Error('修改失敗：共享表中找不到你的成員列，請重新同步')
        updateFamilyCache(
          members.map((m) => (m.memberId === next.memberId ? next : m)),
          requests,
        )
        return next
      })
      updateConfig({ familyMemberId: renamed.memberId })
      setFamilyNicknameInput('')
      showNotice({ kind: 'success', text: `暱稱已修改為：${renamed.displayName}` })
    } catch (err) {
      showNotice({ kind: 'error', text: err instanceof Error ? err.message : '修改暱稱失敗' })
    } finally {
      setBusy(false)
    }
  }

  const openFamilySend = (prefill?: {
    type: 'expense' | 'income'
    amount: number
    date: string
    note: string
    sourceTxId?: string
  }) => {
    const others = familyRef.current.members.filter(
      (m) => m.isActive && m.memberId !== configRef.current.familyMemberId,
    )
    setFamilySendRecipientId(others.length === 1 ? others[0].memberId : '')
    setFamilySendType(prefill?.type ?? 'expense')
    setFamilySendAmount(prefill ? String(prefill.amount) : '')
    setFamilySendDate(prefill?.date || getTodayDateString())
    setFamilySendNote(prefill?.note ?? '')
    setFamilySendSourceTxId(prefill?.sourceTxId ?? '')
    setShowFamilySendModal(true)
  }

  /** 發出家庭通知 */
  const handleSendFamilyRequest = async (e: React.FormEvent) => {
    e.preventDefault()
    const cfg = configRef.current
    const me = familyRef.current.members.find((m) => m.memberId === cfg.familyMemberId)
    const recipient = familyRef.current.members.find((m) => m.memberId === familySendRecipientId)
    const parsedAmount = round2(Number(familySendAmount))
    if (!me) {
      showNotice({ kind: 'error', text: '請先在家庭通知設定輸入暱稱加入成員' })
      return
    }
    if (!recipient || !recipient.isActive) {
      showNotice({ kind: 'error', text: '請選擇接收人' })
      return
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      showNotice({ kind: 'error', text: '請輸入大於 0 的金額' })
      return
    }
    if (!familySendDate) {
      showNotice({ kind: 'error', text: '請選擇日期' })
      return
    }
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      showNotice({ kind: 'error', text: 'Google 授權已過期，請先重新授權' })
      return
    }
    setBusy(true)
    try {
      const now = formatTaipeiDateTime(new Date())
      const req: FamilyRequest = {
        requestId: `REQ-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
        senderId: me.memberId,
        senderName: me.displayName,
        recipientId: recipient.memberId,
        recipientName: recipient.displayName,
        date: familySendDate,
        type: familySendType,
        amount: parsedAmount,
        currency: 'TWD',
        note: familySendNote.trim(),
        status: 'pending',
        createdAt: now,
        handledAt: '',
        acceptedTxId: '',
        updatedAt: now,
        sourceTxId: familySendSourceTxId,
      }
      await enqueueSync(async () => {
        const sheetId = cfg.familySpreadsheetId.trim()
        const access = await checkSpreadsheetEditAccess(activeSession.accessToken, sheetId)
        if (!access.canEdit) throw new Error('你對家庭共享試算表沒有編輯權限，無法發出通知')
        if (req.sourceTxId) {
          const { requests: latest } = await fetchFamilyData(activeSession.accessToken, sheetId)
          const dup = latest.some(
            (r) =>
              r.sourceTxId === req.sourceTxId &&
              r.senderId === me.memberId &&
              (r.status === 'pending' || r.status === 'processing' || r.status === 'accepted'),
          )
          if (dup) throw new Error('這筆紀錄已經發出過通知，不得重複發送')
        }
        await appendFamilyRequest(activeSession.accessToken, sheetId, req)
      })
      updateFamilyCache(familyRef.current.members, [req, ...familyRef.current.requests])
      setShowFamilySendModal(false)
      setFamilySendAmount('')
      setFamilySendNote('')
      showNotice({ kind: 'success', text: `已通知 ${recipient.displayName} 記帳` })
    } catch (err) {
      showNotice({ kind: 'error', text: err instanceof Error ? err.message : '發出通知失敗' })
    } finally {
      setBusy(false)
    }
  }

  /** 刪除我發出且已被拒絕的通知（從共享表移除該列） */
  const handleDeleteRejectedFamilyRequest = async (req: FamilyRequest) => {
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      showNotice({ kind: 'error', text: 'Google 授權已過期，請先重新授權' })
      return
    }
    setBusy(true)
    try {
      await enqueueSync(async () => {
        const sheetId = configRef.current.familySpreadsheetId.trim()
        const latest = await fetchFamilyRequest(activeSession.accessToken, sheetId, req.requestId)
        if (!latest) return
        if (latest.status !== 'rejected' || latest.senderId !== configRef.current.familyMemberId) {
          throw new Error('這筆通知狀態已變更，無法刪除，請重新同步')
        }
        await deleteFamilyRequests(activeSession.accessToken, sheetId, [req.requestId])
      })
      updateFamilyCache(
        familyRef.current.members,
        familyRef.current.requests.filter((r) => r.requestId !== req.requestId),
      )
      setEditingTx(null)
      showNotice({ kind: 'success', text: '已刪除被拒絕的通知' })
    } catch (err) {
      showNotice({ kind: 'error', text: err instanceof Error ? err.message : '刪除失敗' })
    } finally {
      setBusy(false)
    }
  }

  /** 拒絕給我的通知：即時重讀，只有 pending/processing 可拒絕 */
  const handleRejectFamilyRequest = async (req: FamilyRequest) => {
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      showNotice({ kind: 'error', text: 'Google 授權已過期，請先重新授權' })
      return
    }
    setBusy(true)
    try {
      const updated = await enqueueSync(async () => {
        const sheetId = configRef.current.familySpreadsheetId.trim()
        const latest = await fetchFamilyRequest(activeSession.accessToken, sheetId, req.requestId)
        if (!latest) throw new Error('找不到這筆通知，可能已被清理')
        if (latest.status === 'cancelled') throw new Error('發出人已取消這筆通知')
        if (latest.status === 'accepted') throw new Error('這筆通知已入帳')
        const next: FamilyRequest = {
          ...latest,
          status: 'rejected',
          handledAt: formatTaipeiDateTime(new Date()),
          updatedAt: formatTaipeiDateTime(new Date()),
        }
        const ok = await updateFamilyRequest(activeSession.accessToken, sheetId, next)
        if (!ok) throw new Error('拒絕失敗：共享表中找不到該列，請重新同步')
        return next
      })
      updateFamilyCache(
        familyRef.current.members,
        familyRef.current.requests.map((r) => (r.requestId === updated.requestId ? updated : r)),
      )
      setEditingTx(null)
      showNotice({ kind: 'success', text: '已拒絕這筆家庭通知' })
    } catch (err) {
      showNotice({ kind: 'error', text: err instanceof Error ? err.message : '拒絕失敗' })
    } finally {
      setBusy(false)
    }
  }

  /** 強制更新：解除 Service Worker、清快取後重新載入（本機資料不動）。
   *  只 update+清快取會與新版安裝競態，舊 SW 仍可能供應舊版；
   *  unregister 後重新載入必定抓最新版，SW 會在載入時重新註冊。 */
  const handleForceRefresh = async () => {
    showNotice({ kind: 'info', text: '檢查更新中…' })
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations()
        await Promise.all(regs.map((reg) => reg.unregister()))
      }
      if ('caches' in window) {
        const keys = await caches.keys()
        await Promise.all(keys.map((k) => caches.delete(k)))
      }
    } catch {
      // 失敗仍重新載入
    }
    const url = new URL(window.location.href)
    url.searchParams.set('v', String(Date.now()))
    window.location.replace(url.toString())
  }

  const writeAppConfigToSheet = async (
    entries: Record<string, string>,
    silent = false,
  ): Promise<boolean> => {
    if (!configRef.current.spreadsheetId.trim()) return false
    if (isStorageCorrupted()) return false
    try {
      const activeSession = await ensureGoogleAuthSession()
      if (!activeSession) return false
      await enqueueSync(() =>
        syncAppConfigToSheet(activeSession.accessToken, configRef.current.spreadsheetId.trim(), entries),
      )
      return true
    } catch (err) {
      if (!silent) {
        showNotice({
          kind: 'error',
          text: `已存本機，但寫入試算表失敗：${err instanceof Error ? err.message : '未知錯誤'}`,
        })
      }
      return false
    }
  }

  const postToScript = async (payload: Record<string, unknown>, urlOverride?: string) => {
    const url = urlOverride?.trim() || invoiceScriptUrlInput.trim() || configRef.current.invoiceScriptUrl?.trim()
    if (!url || !isValidScriptUrl(url)) throw new Error('Web App URL 未設定或格式不正確')
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
    })
    const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
    if (!data?.ok) throw new Error(data?.error || 'Apps Script 無回應')
    return data
  }

  /** 雲端發票整合儲存：有輸入的欄位才處理；產生的密鑰寫入 Apps Script，手動輸入的同步密鑰只存本機 */
  useEffect(() => {
    if (scriptAdminSet === false && syncTokenGenerated) {
      setSyncTokenGenerated(false)
      setInvoiceTokenInput('')
    }
  }, [scriptAdminSet, syncTokenGenerated])

  const queryInvoiceScriptStatus = async () => {
    if (!configRef.current.invoiceScriptUrl || !configRef.current.invoiceTriggerToken) return
    setInvoiceStatusLoading(true)
    try {
      const data = (await postToScript({
        token: configRef.current.invoiceTriggerToken,
        action: 'status',
      })) as { adminSet?: boolean; keySet?: boolean }
      if (typeof data.adminSet === 'boolean') setScriptAdminSet(data.adminSet)
      if (typeof data.keySet === 'boolean') setScriptKeySet(data.keySet)
    } catch {
      // 舊版 Code.gs 無 status action 或連線失敗時，維持以本機紀錄判斷
    } finally {
      setInvoiceStatusLoading(false)
    }
  }

  // 發票儲存已完成步驟（部分成功重試跳過已完成的管理密鑰寫入；
  // firstActivationPending 讓首次啟用在管理密鑰寫入後、自動置換完成前，
  // 重試仍沿用首次流程，不被原管理密鑰欄位卡死）
  const invoiceSaveProgressRef = useRef<{ adminWrittenValue: string; firstActivationPending: boolean }>({
    adminWrittenValue: '',
    firstActivationPending: false,
  })
  const handleSaveInvoiceSettings = async () => {
    const nextUrl = invoiceScriptUrlInput.trim()
    const syncInput = invoiceTokenInput.trim()
    const adminInput = adminTokenInput.trim()
    const keyInput = invoiceKeyInput.trim()
    let firstActivation =
      scriptAdminSet === false || invoiceSaveProgressRef.current.firstActivationPending
    // 換新 Web App URL（例如替家人測試新腳本）時，本機舊設定會誤判已啟用；
    // 以新 URL＋輸入的初始密鑰即時查 status，adminSet=false 即首次啟用。
    if (!firstActivation && nextUrl && syncInput && adminTokenGenerated) {
      try {
        const status = (await postToScript(
          { token: syncInput, action: 'status' },
          nextUrl,
        )) as { adminSet?: boolean }
        if (status.adminSet === false) firstActivation = true
      } catch {
        // 查不到就維持原判斷，後續儲存會給出 unauthorized 等具體錯誤
      }
    }
    if (firstActivation && adminTokenGenerated) {
      invoiceSaveProgressRef.current.firstActivationPending = true
    }
    if (nextUrl && !isValidScriptUrl(nextUrl)) {
      showNotice({ kind: 'error', text: 'Web App URL 格式不正確（應為 script.google.com/macros/s/.../exec）' })
      return
    }
    if (keyInput && !keyInput.startsWith('inv_')) {
      showNotice({ kind: 'error', text: '發票金鑰格式不正確（應為 inv_ 開頭）' })
      return
    }
    if (!nextUrl && !syncInput && !adminTokenGenerated && !keyInput) {
      showNotice({ kind: 'info', text: '沒有需要儲存的變更' })
      return
    }
    setBusy(true)
    const done: string[] = []
    const planned: string[] = []
    if (nextUrl) planned.push('Web App URL')
    if (adminTokenGenerated) planned.push('管理密鑰')
    if (firstActivation && adminTokenGenerated) planned.push('同步密鑰（自動置換初始密鑰）')
    else if (syncInput) planned.push('同步密鑰')
    if (keyInput) planned.push('發票金鑰')
    try {
      // 1) 產生的管理密鑰寫入 Apps Script（首次以手打初始同步密鑰授權；
      //    重試跳過已完成步驟；或以新管理密鑰授權寫同值做冪等）
      if (adminTokenGenerated) {
        if (invoiceSaveProgressRef.current.adminWrittenValue !== adminInput) {
          const initialToken = firstActivation
            ? syncInput || configRef.current.invoiceTriggerToken
            : configRef.current.invoiceTriggerToken
          try {
            await postToScript({
              token: initialToken,
              adminToken: originalAdminTokenInput.trim(),
              action: 'setAdminToken',
              newToken: adminInput,
            })
          } catch (err) {
            // 可能上一輪已寫入成功但回應遺失：以新管理密鑰授權寫同值確認
            await postToScript({
              adminToken: adminInput,
              action: 'setAdminToken',
              newToken: adminInput,
            }).catch(() => {
              throw err
            })
          }
          invoiceSaveProgressRef.current.adminWrittenValue = adminInput
        }
        const adminSetAt = formatTaipeiDateTime(new Date())
        updateConfig({ invoiceAdminSetAt: adminSetAt })
        setScriptAdminSet(true)
        void writeAppConfigToSheet({ invoiceAdminSetAt: adminSetAt }, true)
        done.push('管理密鑰')
      }
      const effectiveAdmin = adminInput || originalAdminTokenInput.trim()
      // 2) 同步密鑰：首次啟用自動產生新密鑰置換初始密鑰；一般產生需管理密鑰授權；
      //    手動輸入只存本機（Script 操作成功後才提交）
      let syncTokenToCommit = ''
      if (firstActivation && adminTokenGenerated) {
        const autoToken = generateSecret()
        await postToScript({ adminToken: adminInput, action: 'setSyncToken', newToken: autoToken })
        syncTokenToCommit = autoToken
        done.push('同步密鑰（自動置換初始密鑰）')
      } else if (syncInput && syncTokenGenerated) {
        if (!effectiveAdmin) throw new Error('換同步密鑰需輸入或產生管理密鑰')
        await postToScript({ adminToken: effectiveAdmin, action: 'setSyncToken', newToken: syncInput })
        syncTokenToCommit = syncInput
        done.push('同步密鑰')
      } else if (syncInput) {
        syncTokenToCommit = syncInput
      }
      // 3) 發票金鑰
      if (keyInput) {
        if (!effectiveAdmin) throw new Error('換發票金鑰需輸入或產生管理密鑰')
        await postToScript({ adminToken: effectiveAdmin, action: 'setKey', key: keyInput })
        const keySetAt = formatTaipeiDateTime(new Date())
        updateConfig({ invoiceKeySetAt: keySetAt })
        setScriptKeySet(true)
        void writeAppConfigToSheet({ invoiceKeySetAt: keySetAt }, true)
        done.push('發票金鑰')
      }
      // 4) Script 操作全成功後才提交本機 URL / 手動同步密鑰
      if (nextUrl) {
        updateConfig({ invoiceScriptUrl: nextUrl })
        await writeAppConfigToSheet({ invoiceScriptUrl: nextUrl })
        done.push('Web App URL')
      }
      if (syncTokenToCommit) {
        updateConfig({ invoiceTriggerToken: syncTokenToCommit })
        if (!done.some((d) => d.startsWith('同步密鑰'))) done.push('同步密鑰')
      }
      invoiceSaveProgressRef.current.adminWrittenValue = ''
      invoiceSaveProgressRef.current.firstActivationPending = false
      setInvoiceScriptUrlInput('')
      setInvoiceTokenInput('')
      setAdminTokenInput('')
      setInvoiceKeyInput('')
      setSyncTokenGenerated(false)
      setAdminTokenGenerated(false)
      setOriginalAdminTokenInput('')
      void queryInvoiceScriptStatus()
      showNotice({ kind: 'success', text: `已儲存：${done.join('、')}` })
    } catch (err) {
      const remaining = planned.filter((item) => !done.includes(item))
      showNotice({
        kind: 'error',
        text:
          `儲存未完成：${err instanceof Error ? err.message : '儲存失敗'}` +
          (done.length > 0 ? `。已完成：${done.join('、')}` : '') +
          (remaining.length > 0 ? `。未完成：${remaining.join('、')}，修正後再按儲存即可續跑` : ''),
      })
      void queryInvoiceScriptStatus()
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (startupRecurringDoneRef.current) return
    if (isSheetConfigured) {
      if (!authSession || authSession.expiresAt <= Date.now()) return
      startupRecurringDoneRef.current = true
      const timer = window.setTimeout(() => {
        void pullFromSheet(true).then(async () => { await triggerInvoiceSync(false); await triggerFamilySync(false) })
      }, 0)
      return () => window.clearTimeout(timer)
    }
    startupRecurringDoneRef.current = true
    const timer = window.setTimeout(() => {
      void processDueRecurringRules(recurringRules, transactions, null, '', '', '').then((res) => {
        if (res.postedCount > 0) {
          showNotice({
            kind: 'success',
            text: `已自動補登 ${res.postedCount} 筆固定收支（尚待連線同步）`,
          })
        }
      })
    }, 0)
    return () => window.clearTimeout(timer)
  })

  // 跨日補查：App 跨午夜未重啟（背景喚回/長時間開啟）時，日期一變就重跑排程檢查
  useEffect(() => {
    const checkDateChanged = () => {
      const today = getTodayDateString()
      if (today === lastRecurringCheckDateRef.current) return
      lastRecurringCheckDateRef.current = today
      if (isSheetConfigured && authSession && authSession.expiresAt > Date.now()) {
        void pullFromSheet(true)
      } else if (!isSheetConfigured) {
        void processDueRecurringRules(
          recurringRef.current,
          transactionsRef.current,
          null,
          '',
          '',
          '',
        )
      }
      // 已連結但授權過期：等重新授權後的 pull 觸發補登，不在此硬跑
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') checkDateChanged()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', checkDateChanged)
    const timer = window.setInterval(checkDateChanged, 60_000)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', checkDateChanged)
      window.clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSheetConfigured, authSession])

  // 打開明細頁或設定頁時抓家人通知（1 小時節流、背景不跳 toast）；手動同步按鈕才強制
  useEffect(() => {
    if (tab === 'settings' || tab === 'list') void triggerFamilySync(false, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab])

  /** 排程主檔 push：經佇列、佇列內讀最新值、成功清 dirty 到送出版本；損壞時凍結 */
  const pushRecurringIfConnected = async (): Promise<boolean> => {
    const version = markMasterDirty('recurring')
    if (isStorageCorrupted()) return false
    if (!configRef.current.spreadsheetId.trim()) return false
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) return false
    try {
      await enqueueSync(() =>
        syncRecurringToSheet(
          activeSession.accessToken,
          configRef.current.spreadsheetId.trim(),
          configRef.current.recurringSheetName?.trim() || 'Recurring',
          recurringRef.current,
        ),
      )
      clearMasterDirtyUpTo('recurring', version)
      return true
    } catch {
      return false
    }
  }

  const handleSaveRecurringRule = async (e: React.FormEvent) => {
    e.preventDefault()
    const parsedAmount = round2(Number(recAmount))
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      showNotice({ kind: 'error', text: '請輸入大於 0 的固定金額' })
      return
    }
    const trimmedDay = recDayOfMonth.trim()
    let parsedDay: number | null = null
    if (trimmedDay !== '') {
      const dayNum = Math.floor(Number(trimmedDay))
      if (!Number.isFinite(dayNum) || dayNum < 1 || dayNum > 31) {
        showNotice({ kind: 'error', text: '每月入帳日需為 1 到 31 之間的整數，或留空僅手動觸發' })
        return
      }
      parsedDay = dayNum
    }
    const sourceAccId = recAccountId || defaultPhysicalAccountId(accounts)
    if (!sourceAccId) {
      showNotice({ kind: 'error', text: '請選擇帳戶' })
      return
    }
    if (recTxType === 'transfer') {
      if (!recToAccountId) {
        showNotice({ kind: 'error', text: '請選擇轉入帳戶' })
        return
      }
      if (sourceAccId === recToAccountId && recVirtualAccountId === recToVirtualAccountId) {
        showNotice({ kind: 'error', text: '轉出與轉入的實體+虛擬帳戶不能完全相同' })
        return
      }
      if (isForeignToForeignTransfer(accounts, sourceAccId, recToAccountId)) {
        showNotice({ kind: 'error', text: '外幣帳戶之間不得直接互轉，請先轉回台幣帳戶再轉入其他幣別' })
        return
      }
    }
    if (
      !validateVirtualPair(sourceAccId, recVirtualAccountId) ||
      (recTxType === 'transfer' && !validateVirtualPair(recToAccountId, recToVirtualAccountId))
    ) {
      showNotice({ kind: 'error', text: '虛擬帳戶正負項與實體帳戶不符，請重新選擇' })
      return
    }
    let parsedRecFee = 0
    if (recTxType === 'transfer' && recFeeInput.trim()) {
      parsedRecFee = round2(Number(recFeeInput))
      if (!Number.isFinite(parsedRecFee) || parsedRecFee < 0) {
        showNotice({ kind: 'error', text: '手續費必須為大於或等於 0 的數字' })
        return
      }
    }
    let parsedRecRate = 1
    if (recTxType === 'transfer') {
      parsedRecRate = isSameCurrencyTransfer(sourceAccId, recToAccountId)
        ? 1
        : Number(recExchangeRate)
      if (!Number.isFinite(parsedRecRate) || parsedRecRate <= 0) {
        showNotice({ kind: 'error', text: '匯率必須為大於 0 的數字' })
        return
      }
      const recToAmount = Math.round(parsedAmount * parsedRecRate * 100) / 100
      if (!Number.isFinite(recToAmount) || recToAmount <= 0) {
        showNotice({ kind: 'error', text: '轉入金額換算結果必須大於 0，請調整金額或匯率' })
        return
      }
    }
    const chosenCatItem =
      recTxType === 'transfer'
        ? null
        : selectableCategories(categoriesList, recTxType).find((c) => c.name === recCategory)
    if (recTxType !== 'transfer' && !chosenCatItem) {
      showNotice({
        kind: 'error',
        text: '請選擇子分類（母分類不能被選擇，請先在母分類底下建立子分類）',
      })
      return
    }
    const chosenCat = recTxType === 'transfer' ? '轉帳' : chosenCatItem!.name

    const isEditing = Boolean(editingRecurringId)
    const nextRules: RecurringRule[] = isEditing
      ? recurringRules.map((r) =>
          r.id === editingRecurringId
            ? {
                ...r,
                txType: recTxType,
                category: chosenCat,
                amount: parsedAmount,
                accountId: sourceAccId,
                virtualAccountId: recVirtualAccountId,
                toAccountId: recTxType === 'transfer' ? recToAccountId : '',
                toVirtualAccountId: recTxType === 'transfer' ? recToVirtualAccountId : '',
                dayOfMonth: parsedDay,
                note: recNote.trim(),
                exchangeRate: recTxType === 'transfer' ? parsedRecRate : undefined,
                fee: recTxType === 'transfer' && parsedRecFee > 0 ? parsedRecFee : undefined,
              }
            : r,
        )
      : [
          ...recurringRules,
          {
            id: generateRecurringId(),
            txType: recTxType,
            category: chosenCat,
            amount: parsedAmount,
            accountId: sourceAccId,
            virtualAccountId: recVirtualAccountId,
            toAccountId: recTxType === 'transfer' ? recToAccountId : '',
            toVirtualAccountId: recTxType === 'transfer' ? recToVirtualAccountId : '',
            dayOfMonth: parsedDay,
            note: recNote.trim(),
            lastPostedMonth: (() => {
              const [yy, mm] = getTodayDateString().slice(0, 7).split('-').map(Number)
              const prev = mm === 1 ? `${yy - 1}-12` : `${yy}-${String(mm - 1).padStart(2, '0')}`
              return prev
            })(),
            isActive: true,
            exchangeRate: recTxType === 'transfer' ? parsedRecRate : undefined,
            fee: recTxType === 'transfer' && parsedRecFee > 0 ? parsedRecFee : undefined,
          },
        ]

    updateRecurringRules(nextRules)
    setEditingRecurringId(null)
    setRecAmount('')
    setRecDayOfMonth('')
    setRecNote('')
    setShowAddRecurringForm(false)

    const activeSession = config.spreadsheetId.trim() ? await ensureGoogleAuthSession() : null
    if (config.spreadsheetId.trim() && activeSession) {
      const pushed = await pushRecurringIfConnected()
      if (!pushed && !isStorageCorrupted()) {
        showNotice({ kind: 'error', text: '固定收支規則同步失敗，已暫存於本機' })
        return
      }
    } else {
      markMasterDirty('recurring')
    }

    const recResult = await processDueRecurringRules(
      nextRules,
      transactions,
      activeSession,
      config.spreadsheetId.trim(),
      config.sheetName.trim() || 'Transactions',
      config.recurringSheetName?.trim() || 'Recurring',
    )
    showNotice({
      kind: 'success',
      text: isEditing
        ? recResult.postedCount > 0
          ? '已更新固定收支規則，並立即自動補登本月紀錄！'
          : '已更新固定收支規則！'
        : recResult.postedCount > 0
          ? '已新增固定收支規則，並立即自動補登本月紀錄！'
          : '已新增固定收支規則！',
    })
  }

  const handleTriggerRecurringRule = async (rule: RecurringRule) => {
    if (triggerInFlightRef.current.has(rule.id)) return
    triggerInFlightRef.current.add(rule.id)
    try {
      await handleTriggerRecurringRuleInner(rule)
    } finally {
      triggerInFlightRef.current.delete(rule.id)
    }
  }

  const handleTriggerRecurringRuleInner = async (rule: RecurringRule) => {
    if (rule.amount <= 0 || !rule.accountId) {
      showNotice({ kind: 'error', text: '此規則金額或帳戶無效，請先編輯修正' })
      return
    }
    if (rule.txType === 'transfer' && (!rule.toAccountId || (rule.toAccountId === rule.accountId && (rule.toVirtualAccountId || '') === (rule.virtualAccountId || '')))) {
      showNotice({ kind: 'error', text: '此轉帳規則的轉入帳戶無效，請先編輯修正' })
      return
    }

    const todayStr = getTodayDateString()
    const currentMonth = todayStr.slice(0, 7)
    const nowIso = formatTaipeiDateTime(new Date())
    const txKind: TxIdKind =
      rule.txType === 'income' ? 'INC' : rule.txType === 'transfer' ? 'TRF' : 'EXP'
    const ruleRate =
      rule.txType === 'transfer' && rule.exchangeRate && rule.exchangeRate > 0
        ? rule.exchangeRate
        : 1
    const newTx: Transaction = {
      id: generateTransactionId(todayStr, txKind),
      date: todayStr,
      type: rule.txType,
      category: rule.txType === 'transfer' ? '轉帳' : rule.category,
      amount: rule.amount,
      accountId: rule.accountId,
      virtualAccountId: rule.virtualAccountId || '',
      toAccountId: rule.txType === 'transfer' ? rule.toAccountId || '' : '',
      toVirtualAccountId: rule.txType === 'transfer' ? rule.toVirtualAccountId || '' : '',
      note: rule.note ? `[固定] ${rule.note}` : '[固定收支]',
      createdAt: nowIso,
      relatedId: rule.id,
      synced: false,
      currency: accounts.find((a) => a.id === rule.accountId)?.currency || 'TWD',
      toCurrency:
        rule.txType === 'transfer'
          ? accounts.find((a) => a.id === rule.toAccountId)?.currency || ''
          : '',
      exchangeRate: rule.txType === 'transfer' ? ruleRate : undefined,
      toAmount:
        rule.txType === 'transfer' ? Math.round(rule.amount * ruleRate * 100) / 100 : undefined,
      syncState: 'pendingCreate',
    }
    const createdItems: Transaction[] = [newTx]
    if (rule.txType === 'transfer' && rule.fee && rule.fee > 0) {
      createdItems.push({
        id: feeTxId(newTx.id),
        date: todayStr,
        type: 'expense',
        category: '手續費',
        amount: round2(rule.fee),
        accountId: rule.accountId,
        virtualAccountId: rule.virtualAccountId || '',
        toAccountId: '',
        toVirtualAccountId: '',
        note: `轉帳至 ${accounts.find((a) => a.id === rule.toAccountId)?.name || rule.toAccountId} 手續費`,
        createdAt: nowIso,
        relatedId: newTx.id,
        synced: false,
        syncState: 'pendingCreate',
        currency: accounts.find((a) => a.id === rule.accountId)?.currency || 'TWD',
      })
    }

    // 手動觸發不覆寫排程水位（有排程日期的規則已隱藏立即記帳按鈕）
    void currentMonth
    let nextTxs = [...createdItems, ...transactionsRef.current]
    updateTransactions(nextTxs)

    let syncedToCloud = false
    if (config.spreadsheetId.trim() && !isStorageCorrupted()) {
      const activeSession = await ensureGoogleAuthSession()
      if (activeSession) {
        try {
          await enqueueSync(async () => {
            await appendTransactionsToSheet(
              activeSession.accessToken,
              config.spreadsheetId.trim(),
              config.sheetName.trim() || 'Transactions',
              createdItems,
            )
            const createdIds = new Set(createdItems.map((t) => t.id))
            nextTxs = transactionsRef.current.map((t) =>
              createdIds.has(t.id) ? { ...t, synced: true, syncState: 'synced' as const } : t,
            )
            updateTransactions(nextTxs)
          })
          syncedToCloud = true
        } catch {
          // 已保存於本地待同步
        }
      }
    }

    const title = rule.txType === 'transfer' ? '轉帳' : rule.category
    showNotice({
      kind: 'success',
      text:
        `已依今日 (${todayStr}) 登錄「${title}」$${rule.amount.toLocaleString()}` +
        (syncedToCloud ? '並同步至 Google Sheet！' : '（已暫存於本機）'),
    })
  }

  const handleToggleRecurringRule = async (ruleId: string) => {
    const target = recurringRules.find((r) => r.id === ruleId)
    const nextRules = recurringRules.map((r) =>
      r.id === ruleId ? { ...r, isActive: !r.isActive } : r,
    )
    updateRecurringRules(nextRules)
    const title = target ? (target.txType === 'transfer' ? '轉帳' : target.category) : ''
    const actionLabel = target?.isActive ? '已暫停' : '已啟用'
    if (config.spreadsheetId.trim()) {
      const pushed = await pushRecurringIfConnected()
      if (!pushed && !isStorageCorrupted() && (await ensureGoogleAuthSession())) {
        showNotice({ kind: 'error', text: '同步固定收支狀態失敗' })
        return
      }
    } else {
      markMasterDirty('recurring')
    }
    showNotice({ kind: 'success', text: `${actionLabel}「${title}」排程` })
  }

  const openEditRecurringRule = (rule: RecurringRule) => {
    setEditingRecurringId(rule.id)
    setRecTxType(rule.txType)
    setRecCategory(rule.category)
    setRecAmount(String(rule.amount))
    setRecAccountId(rule.accountId)
    setRecVirtualAccountId(rule.virtualAccountId || '')
    setRecToAccountId(rule.toAccountId || activeAccounts[0]?.id || '')
    setRecToVirtualAccountId(rule.toVirtualAccountId || '')
    setRecExchangeRate(
      String(rule.exchangeRate && rule.exchangeRate > 0 ? rule.exchangeRate : 1),
    )
    setRecDayOfMonth(rule.dayOfMonth ? String(rule.dayOfMonth) : '')
    setRecFeeInput(rule.fee && rule.fee > 0 ? String(rule.fee) : '')
    setRecNote(rule.note || '')
    setShowAddRecurringForm(true)
  }

  const handleDeleteRecurringRule = async (ruleId: string) => {
    const nextRules = recurringRules.filter((r) => r.id !== ruleId)
    updateRecurringRules(nextRules)
    if (config.spreadsheetId.trim()) {
      const pushed = await pushRecurringIfConnected()
      if (!pushed && !isStorageCorrupted() && (await ensureGoogleAuthSession())) {
        showNotice({ kind: 'error', text: '刪除同步失敗' })
      }
    } else {
      markMasterDirty('recurring')
    }
    resetRecurringForm()
    setShowAddRecurringForm(false)
    showNotice({ kind: 'info', text: '已刪除固定收支規則' })
  }

  // 刪除交易：手續費鎖定不可直接刪（經主轉帳編輯改 0 或刪整筆）；孤兒手續費可刪
  const handleDeleteTransaction = (tx: Transaction) => {
    const all = transactionsRef.current
    if (isFeeTx(tx, all)) {
      showNotice({ kind: 'info', text: '手續費紀錄已鎖定，請從主轉帳紀錄編輯（改 0 刪除手續費）' })
      const main = all.find((t) => t.id === tx.relatedId)
      if (main) openEditTransactionModal(main)
      return
    }
    const related = all.filter((t) => t.id !== tx.id && findFeeTx(all, tx.id)?.id === t.id)
    const idsToDelete = [tx.id, ...related.map((t) => t.id)]
    askConfirm(
      '刪除這筆交易？',
      `將刪除 ${tx.date}「${tx.category}」${formatMoney(tx.amount, txCurrency(tx, accountsById))}${
        related.length > 0 ? `，並連同關聯的 ${related.length} 筆手續費紀錄` : ''
      }。刪除後無法復原，確定要刪除嗎？`,
      '確定刪除',
      async () => {
        const nextList = all.map((t) =>
          idsToDelete.includes(t.id)
            ? { ...t, synced: false, syncState: 'pendingDelete' as const }
            : t,
        )
        updateTransactions(nextList)
        setEditingTx(null)
        if (configRef.current.spreadsheetId.trim()) {
          await syncPendingToGoogle(nextList)
        } else {
          updateTransactions(nextList.filter((t) => !idsToDelete.includes(t.id)))
          showNotice({ kind: 'info', text: '已刪除本機交易明細' })
        }
      },
    )
  }

  const jumpListToToday = () => {
    const today = getTodayDateString()
    setListMonth(today.slice(0, 7))
    setListFilterDate(today)
    setListDateMode('wheel')
    setListRangeStart('')
    setListRangeEnd('')
    setScrollToTodayTick((n) => n + 1)
  }

  const handleSelectTab = (nextTab: Tab) => {
    setTab(nextTab)
    if (nextTab === 'list') {
      // 每次重新進入明細頁面，自動跳到今天（項目 10）
      jumpListToToday()
    }
    if (isSheetConfigured && !authGateDismissed) {
      if (nextTab === 'list') {
        void pullFromSheet(true)
      } else if (!isAuthValid) {
        void ensureGoogleAuthSession()
      }
    }
  }

  const handleAddTransaction = async (e: React.FormEvent) => {
    e.preventDefault()
    const parsedAmount = round2(Number(amountInput))
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      showNotice({ kind: 'error', text: '請輸入大於 0 的金額' })
      return
    }

    const sourceAccountId = accountId || defaultPhysicalAccountId(accounts)
    const sourceAccount = accounts.find((a) => a.id === sourceAccountId)
    const sourceCurrency = sourceAccount?.currency || 'TWD'
    let parsedFee = 0
    let parsedRate = 1
    if (txType === 'transfer') {
      if (!toAccountId) {
        showNotice({ kind: 'error', text: '請選擇轉入帳戶' })
        return
      }
      if (sourceAccountId === toAccountId && virtualAccountId === toVirtualAccountId) {
        showNotice({ kind: 'error', text: '轉出與轉入的實體+虛擬帳戶不能完全相同' })
        return
      }
      if (isForeignToForeignTransfer(accounts, sourceAccountId, toAccountId)) {
        showNotice({ kind: 'error', text: '外幣帳戶之間不得直接互轉，請先轉回台幣帳戶再轉入其他幣別' })
        return
      }
      if (feeInput.trim()) {
        parsedFee = round2(Number(feeInput))
        if (!Number.isFinite(parsedFee) || parsedFee < 0) {
          showNotice({ kind: 'error', text: '手續費必須為大於或等於 0 的數字' })
          return
        }
      }
      parsedRate = isSameCurrencyTransfer(sourceAccountId, toAccountId)
        ? 1
        : Number(exchangeRateInput)
      if (!Number.isFinite(parsedRate) || parsedRate <= 0) {
        showNotice({ kind: 'error', text: '匯率必須為大於 0 的數字（預設 1）' })
        return
      }
      const addToAmount = Math.round(parsedAmount * parsedRate * 100) / 100
      if (!Number.isFinite(addToAmount) || addToAmount <= 0) {
        showNotice({ kind: 'error', text: '轉入金額換算結果必須大於 0，請調整金額或匯率' })
        return
      }
    }

    if (
      !validateVirtualPair(sourceAccountId, virtualAccountId) ||
      (txType === 'transfer' && !validateVirtualPair(toAccountId, toVirtualAccountId))
    ) {
      showNotice({ kind: 'error', text: '虛擬帳戶正負項與實體帳戶不符，請重新選擇' })
      return
    }
    const selectedCategory =
      txType === 'transfer'
        ? '轉帳'
        : activeCategories.find((c) => c.name === category)?.name
    if (!selectedCategory) {
      showNotice({
        kind: 'error',
        text:
          activeCategories.length === 0
            ? '目前沒有可用的子分類，請先到「分類」頁在母分類底下建立子分類'
            : '請選擇子分類（母分類不能被選擇）',
      })
      return
    }

    const nowIso = formatTaipeiDateTime(new Date())
    const txKind: TxIdKind =
      txType === 'income' ? 'INC' : txType === 'transfer' ? 'TRF' : 'EXP'
    const mainTxId = generateTransactionId(date, txKind)
    const toAccount = txType === 'transfer' ? accounts.find((a) => a.id === toAccountId) : undefined
    const newTx: Transaction = {
      id: mainTxId,
      date,
      type: txType,
      category: selectedCategory,
      amount: parsedAmount,
      accountId: sourceAccountId,
      virtualAccountId,
      toAccountId: txType === 'transfer' ? toAccountId : '',
      toVirtualAccountId: txType === 'transfer' ? toVirtualAccountId : '',
      note: note.trim(),
      createdAt: nowIso,
      relatedId: '',
      synced: false,
      syncState: 'pendingCreate',
      currency: sourceCurrency,
      toCurrency: txType === 'transfer' ? toAccount?.currency || '' : '',
      exchangeRate: txType === 'transfer' ? parsedRate : undefined,
      toAmount:
        txType === 'transfer' ? Math.round(parsedAmount * parsedRate * 100) / 100 : undefined,
    }

    const createdItems: Transaction[] = [newTx]
    if (txType === 'transfer' && parsedFee > 0) {
      const toAccName = accountNameMap.get(toAccountId) || toAccountId
      const feeNote = note.trim()
        ? `轉帳至 ${toAccName} 手續費 · ${note.trim()}`
        : `轉帳至 ${toAccName} 手續費`
      createdItems.push({
        id: feeTxId(mainTxId),
        date,
        type: 'expense',
        category: '手續費',
        amount: parsedFee,
        accountId: sourceAccountId,
        virtualAccountId,
        toAccountId: '',
        toVirtualAccountId: '',
        note: feeNote,
        createdAt: nowIso,
        relatedId: mainTxId,
        synced: false,
        syncState: 'pendingCreate',
        currency: sourceCurrency,
      })
    }

    const nextList = [...createdItems, ...transactions]
    updateTransactions(nextList)
    setAmountInput('')
    setFeeInput('')
    setExchangeRateInput('1')
    setNote('')
    setShowAddTxModal(false)

    if (isSheetConfigured) {
      await syncPendingToGoogle(nextList)
    } else {
      showNotice({
        kind: 'info',
        text: '已先儲存於本地！完成 Google Sheet 連線後可一鍵同步。',
      })
    }
  }

  // 複製某筆交易到新增記帳表單，方便快速記帳（項目 12）；日期預設今天
  const handleCopyTransaction = (tx: Transaction) => {
    setEditingTx(null)
    setTxType(tx.type)
    setAmountInput(String(tx.amount))
    if (tx.type !== 'transfer') setCategory(tx.category)
    setAccountId(tx.accountId)
    setVirtualAccountId(clearMismatchedVirtual(tx.accountId, tx.virtualAccountId || ''))
    if (tx.type === 'transfer') {
      setToAccountId(tx.toAccountId || '')
      setToVirtualAccountId(clearMismatchedVirtual(tx.toAccountId || '', tx.toVirtualAccountId || ''))
      setExchangeRateInput(
        isSameCurrencyTransfer(tx.accountId, tx.toAccountId || '')
          ? '1'
          : String(tx.exchangeRate && tx.exchangeRate > 0 ? tx.exchangeRate : 1),
      )
      const feeTx = findFeeTx(transactionsRef.current, tx.id)
      setFeeInput(feeTx ? String(feeTx.amount) : '')
    }
    if (tx.type !== 'transfer') setFeeInput('')
    setNote(tx.note || '')
    setDate(getTodayDateString())
    setShowAddTxModal(true)
    showNotice({ kind: 'info', text: '已複製該筆紀錄到記帳表單，確認後按確定即可' })
  }

  const pushAccountsIfConnected = async (_nextAccounts: Account[], successText: string) => {
    const version = markMasterDirty('accounts')
    if (isStorageCorrupted()) {
      showNotice({ kind: 'error', text: '本機資料損壞，已凍結同步，請先從 Google Sheet 重新讀取' })
      return
    }
    if (!config.spreadsheetId.trim()) {
      showNotice({ kind: 'info', text: `${successText}（尚未連線 Google，已先存於本機）` })
      return
    }
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      showNotice({ kind: 'info', text: `${successText}（Google 授權已過期，已先存於本機）` })
      return
    }
    setBusy(true)
    try {
      await enqueueSync(() =>
        syncAccountsToSheet(
          activeSession.accessToken,
          config.spreadsheetId.trim(),
          config.accountsSheetName.trim() || 'Accounts',
          accountsRef.current,
        ),
      )
      clearMasterDirtyUpTo('accounts', version)
      showNotice({ kind: 'success', text: `${successText}，已同步至 Google Sheet` })
    } catch (err) {
      showNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '帳戶同步失敗，已先存於本機',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedName = accName.trim()
    if (!trimmedName) {
      showNotice({ kind: 'error', text: `請輸入${accKind === 'physical' ? '實體' : '虛擬'}帳戶名稱` })
      return
    }
    const duplicated = accounts.some(
      (a) =>
        a.kind === accKind &&
        a.type === accType &&
        a.name.trim().toLowerCase() === trimmedName.toLowerCase(),
    )
    if (duplicated) {
      showNotice({
        kind: 'error',
        text: `已有相同名稱的${accKind === 'physical' ? '實體' : '虛擬'}帳戶，不能重複建立`,
      })
      return
    }
    if (accKind === 'physical' && accInitialBalance.trim() === '') {
      showNotice({ kind: 'error', text: '起始金額不能空白（沒有起始金額請填 0）' })
      return
    }
    const parsedInitial = round2(Number(accInitialBalance))
    const newAcc: Account = {
      id: generateAccountId(),
      name: trimmedName,
      kind: accKind,
      legacyParentId: '',
      type: accType,
      initialBalance:
        accKind === 'virtual' ? 0 : Number.isFinite(parsedInitial) ? parsedInitial : 0,
      // 虛擬帳戶無幣別，記帳時繼承該筆交易的實體帳戶幣別
      currency: accKind === 'virtual' ? '' : accCurrency || 'TWD',
      isArchived: false,
      note: accNote.trim(),
    }
    const nextAccounts = [...accounts, newAcc]
    updateAccounts(nextAccounts)
    resetAddAccountForm()
    setAccType('asset')
    setShowAddAccountModal(false)
    await pushAccountsIfConnected(
      nextAccounts,
      `已新增${accKind === 'virtual' ? '虛擬' : '實體'}帳戶「${trimmedName}」`,
    )
  }

  const openEditTransactionModal = (tx: Transaction) => {
    if (isFeeTx(tx, transactionsRef.current)) {
      const main = transactionsRef.current.find((t) => t.id === tx.relatedId)
      if (main) {
        openEditTransactionModal(main)
        return
      }
    }
    const feeTx = (() => {
      const found = findFeeTx(transactionsRef.current, tx.id)
      return found && found.syncState !== 'pendingDelete' ? found : undefined
    })()
    setEditTxFee(feeTx ? String(feeTx.amount) : '')
    setEditingTx(tx)
    setEditTxDate(tx.date)
    setEditTxAmount(String(tx.amount))
    setEditTxCategory(tx.category)
    setEditTxAccountId(tx.accountId)
    setEditTxVirtualAccountId(tx.virtualAccountId || '')
    setEditTxToAccountId(tx.toAccountId || '')
    setEditTxToVirtualAccountId(tx.toVirtualAccountId || '')
    setEditTxNote(tx.note || '')
    setEditTxExchangeRate(String(tx.exchangeRate && tx.exchangeRate > 0 ? tx.exchangeRate : 1))
  }

  const handleSaveEditedTransaction = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingTx) return
    const parsedAmount = round2(Number(editTxAmount))
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      showNotice({ kind: 'error', text: '請輸入大於 0 的金額' })
      return
    }
    let parsedEditRate = 1
    if (editingTx.type === 'transfer') {
      if (!editTxToAccountId) {
        showNotice({ kind: 'error', text: '請選擇轉入帳戶' })
        return
      }
      if (editTxAccountId === editTxToAccountId && editTxVirtualAccountId === editTxToVirtualAccountId) {
        showNotice({ kind: 'error', text: '轉出帳戶與轉入帳戶不能相同' })
        return
      }
      if (isForeignToForeignTransfer(accounts, editTxAccountId, editTxToAccountId)) {
        showNotice({ kind: 'error', text: '外幣帳戶之間不得直接互轉，請先轉回台幣帳戶再轉入其他幣別' })
        return
      }
      parsedEditRate = isSameCurrencyTransfer(editTxAccountId, editTxToAccountId)
        ? 1
        : Number(editTxExchangeRate)
      if (!Number.isFinite(parsedEditRate) || parsedEditRate <= 0) {
        showNotice({ kind: 'error', text: '匯率必須為大於 0 的數字（預設 1）' })
        return
      }
      const editToAmount = Math.round(parsedAmount * parsedEditRate * 100) / 100
      if (!Number.isFinite(editToAmount) || editToAmount <= 0) {
        showNotice({ kind: 'error', text: '轉入金額換算結果必須大於 0，請調整金額或匯率' })
        return
      }
    }
    if (editingTx.type !== 'transfer') {
      const chosen = categoriesList.find(
        (c) => c.txType === editingTx.type && c.name === editTxCategory.trim(),
      )
      // 母分類不可選；但舊紀錄原本就是母分類時允許保留不變
      if (chosen && !chosen.parentId && editTxCategory.trim() !== editingTx.category) {
        showNotice({ kind: 'error', text: '母分類不能被選擇，請選擇子分類' })
        return
      }
    }

    if (
      !validateVirtualPair(editTxAccountId, editTxVirtualAccountId) ||
      (editingTx.type === 'transfer' &&
        !validateVirtualPair(editTxToAccountId, editTxToVirtualAccountId))
    ) {
      showNotice({ kind: 'error', text: '虛擬帳戶正負項與實體帳戶不符，請重新選擇' })
      return
    }
    let parsedEditFee = 0
    if (editingTx.type === 'transfer' && editTxFee.trim()) {
      parsedEditFee = round2(Number(editTxFee))
      if (!Number.isFinite(parsedEditFee) || parsedEditFee < 0) {
        showNotice({ kind: 'error', text: '手續費必須為大於或等於 0 的數字（0 = 刪除手續費）' })
        return
      }
    }
    const editSourceAcc = accounts.find((a) => a.id === editTxAccountId)
    const editToAcc =
      editingTx.type === 'transfer'
        ? accounts.find((a) => a.id === editTxToAccountId)
        : undefined
    const updatedTx: Transaction = {
      ...editingTx,
      date: editTxDate,
      amount: parsedAmount,
      category: editingTx.type === 'transfer' ? '轉帳' : editTxCategory.trim() || editingTx.category,
      accountId: editTxAccountId,
      virtualAccountId: editTxVirtualAccountId,
      toAccountId: editingTx.type === 'transfer' ? editTxToAccountId : '',
      toVirtualAccountId: editingTx.type === 'transfer' ? editTxToVirtualAccountId : '',
      note: editTxNote.trim(),
      currency: editSourceAcc?.currency || editingTx.currency || 'TWD',
      toCurrency: editingTx.type === 'transfer' ? editToAcc?.currency || '' : '',
      exchangeRate: editingTx.type === 'transfer' ? parsedEditRate : undefined,
      toAmount:
        editingTx.type === 'transfer'
          ? Math.round(parsedAmount * parsedEditRate * 100) / 100
          : undefined,
    }


    if (editingTx.id.startsWith('FAMILYREQ::')) {
      const requestId = editingTx.id.slice('FAMILYREQ::'.length)
      const req = familyRef.current.requests.find((r) => r.requestId === requestId)
      if (!req) {
        showNotice({ kind: 'error', text: '找不到對應的家庭通知紀錄' })
        return
      }
      const activeSession = await ensureGoogleAuthSession()
      if (!activeSession || !config.spreadsheetId.trim() || !config.familySpreadsheetId.trim()) {
        showNotice({ kind: 'error', text: 'Google 授權已過期或尚未連結試算表，家庭通知尚未入帳' })
        return
      }
      if (isStorageCorrupted()) {
        showNotice({ kind: 'error', text: '本機資料損壞，已凍結同步，請先從 Google Sheet 重新讀取' })
        return
      }
      setBusy(true)
      try {
        await enqueueSync(async () => {
          const familySheetId = configRef.current.familySpreadsheetId.trim()
          // 入帳前即時重讀狀態，防發出人同時取消
          const latest = await fetchFamilyRequest(activeSession.accessToken, familySheetId, requestId)
          if (!latest) throw new Error('找不到這筆通知，可能已被清理')
          if (latest.senderId === configRef.current.familyMemberId) {
            throw new Error(
              latest.status === 'rejected'
                ? '這筆通知已拒絕，確認後可刪除'
                : '這是你發出的通知，發出後不可撤回或修改',
            )
          }
          if (latest.status === 'cancelled') throw new Error('發出人已取消這筆通知，無法入帳')
          if (latest.status === 'rejected') throw new Error('這筆通知已拒絕，發出方確認後可刪除')
          if (latest.status === 'accepted') throw new Error('這筆通知已入帳')
          const baseReq: FamilyRequest = {
            ...latest,
            // 接收方改日期入帳只影響自己帳本，共享表保留發出方原始日期
            date: latest.date,
            type: updatedTx.type === 'income' ? 'income' : 'expense',
            amount: updatedTx.amount,
            note: updatedTx.note,
            updatedAt: formatTaipeiDateTime(new Date()),
          }
          if (updatedTx.category === FAMILY_CATEGORY) {
            const nextReq: FamilyRequest = { ...baseReq, status: 'pending' }
            const ok = await updateFamilyRequest(activeSession.accessToken, familySheetId, nextReq)
            if (!ok) throw new Error('家庭通知更新失敗：共享表中找不到該列，請重新同步')
            updateFamilyCache(
              familyRef.current.members,
              familyRef.current.requests.map((r) => (r.requestId === requestId ? nextReq : r)),
            )
            setEditingTx(null)
            showNotice({ kind: 'success', text: '已更新家庭通知（分類仍為家人通知，尚未入帳）' })
            return
          }
          // 先寫 processing 鎖定，發出人此時取消會被擋下
          const processingReq: FamilyRequest = { ...baseReq, status: 'processing' }
          const locked = await updateFamilyRequest(activeSession.accessToken, familySheetId, processingReq)
          if (!locked) throw new Error('家庭通知鎖定失敗：共享表中找不到該列，請重新同步')
          const existingTx = transactionsRef.current.find(
            (tx) => tx.relatedId === requestId && tx.syncState !== 'pendingDelete',
          )
          const postedTx: Transaction = existingTx ?? {
            ...updatedTx,
            id: `TX-REQ-${requestId}`,
            relatedId: requestId,
            createdAt: formatTaipeiDateTime(new Date()),
            synced: false,
            syncState: 'pendingCreate' as const,
          }
          if (!existingTx) {
            await appendTransactionsToSheet(
              activeSession.accessToken,
              config.spreadsheetId.trim(),
              config.sheetName.trim() || 'Transactions',
              [postedTx],
            )
          }
          const acceptedReq: FamilyRequest = {
            ...processingReq,
            status: 'accepted',
            handledAt: formatTaipeiDateTime(new Date()),
            acceptedTxId: postedTx.id,
            updatedAt: formatTaipeiDateTime(new Date()),
          }
          const flipped = await updateFamilyRequest(activeSession.accessToken, familySheetId, acceptedReq)
          if (!flipped) throw new Error('交易已入帳，但家庭通知狀態更新失敗，請重新同步確認')
          if (!existingTx) {
            updateTransactions([
              { ...postedTx, synced: true, syncState: 'synced' as const },
              ...transactionsRef.current,
            ])
          }
          updateFamilyCache(
            familyRef.current.members,
            familyRef.current.requests.map((r) => (r.requestId === requestId ? acceptedReq : r)),
          )
          setEditingTx(null)
          showNotice({ kind: 'success', text: '家庭通知已入帳至交易表' })
        })
      } catch (err) {
        showNotice({ kind: 'error', text: err instanceof Error ? err.message : '家庭通知入帳失敗' })
      } finally {
        setBusy(false)
      }
      return
    }

    if (editingTx.id.startsWith('CLOUDINV::')) {
      const invoiceNumber = editingTx.id.slice('CLOUDINV::'.length)
      const inv = cloudInvoices.find((i) => i.invoiceNumber === invoiceNumber)
      if (!inv) {
        showNotice({ kind: 'error', text: '找不到對應的雲端發票紀錄' })
        return
      }
      const activeSession = await ensureGoogleAuthSession()
      if (!activeSession || !config.spreadsheetId.trim()) {
        showNotice({ kind: 'error', text: 'Google 授權已過期或尚未連結試算表，雲端發票尚未入帳' })
        return
      }
      if (isStorageCorrupted()) {
        showNotice({ kind: 'error', text: '本機資料損壞，已凍結同步，請先從 Google Sheet 重新讀取' })
        return
      }
      setBusy(true)
      try {
        await enqueueSync(async () => {
        if (updatedTx.category === '載具匯入') {
          const nextInv: CloudInvoice = {
            ...inv,
            date: updatedTx.date,
            amount: updatedTx.amount,
            accountId: updatedTx.accountId,
            virtualAccountId: updatedTx.virtualAccountId || '',
            note: updatedTx.note,
          }
          const updated = await updateCloudInvoiceInSheet(
            activeSession.accessToken,
            config.spreadsheetId.trim(),
            config.cloudInvoicesSheetName?.trim() || 'CloudInvoices',
            nextInv,
          )
          if (!updated) {
            throw new Error('雲端發票更新失敗：試算表中找不到該發票列，請重新同步確認')
          }
          updateCloudInvoices(cloudInvoices.map((i) => (i.invoiceNumber === invoiceNumber ? nextInv : i)))
          setEditingTx(null)
          showNotice({ kind: 'success', text: '已更新雲端發票（分類仍為載具匯入，尚未入帳）' })
        } else {
          // 冪等：決定性 ID + 入帳前查既有交易，重試不重複入帳
          const existingTx = transactionsRef.current.find(
            (t) => t.relatedId === invoiceNumber && t.syncState !== 'pendingDelete',
          )
          const postedTx: Transaction = existingTx ?? {
            ...updatedTx,
            id: `TX-INV-${invoiceNumber}`,
            relatedId: invoiceNumber,
            createdAt: formatTaipeiDateTime(new Date()),
            synced: false,
            syncState: 'pendingCreate' as const,
          }
          if (!existingTx) {
            await appendTransactionsToSheet(
              activeSession.accessToken,
              config.spreadsheetId.trim(),
              config.sheetName.trim() || 'Transactions',
              [postedTx],
            )
          }
          const nextInv: CloudInvoice = {
            ...inv,
            date: updatedTx.date,
            amount: updatedTx.amount,
            accountId: updatedTx.accountId,
            virtualAccountId: updatedTx.virtualAccountId || '',
            note: updatedTx.note,
            posted: true,
            postedTxId: postedTx.id,
          }
          const flipped = await updateCloudInvoiceInSheet(
            activeSession.accessToken,
            config.spreadsheetId.trim(),
            config.cloudInvoicesSheetName?.trim() || 'CloudInvoices',
            nextInv,
          )
          if (!flipped) {
            throw new Error('交易已入帳，但發票狀態更新失敗，請重新同步確認')
          }
          if (!existingTx) {
            updateTransactions([
              { ...postedTx, synced: true, syncState: 'synced' as const },
              ...transactionsRef.current,
            ])
          }
          updateCloudInvoices(cloudInvoices.map((i) => (i.invoiceNumber === invoiceNumber ? nextInv : i)))
          setEditingTx(null)
          showNotice({ kind: 'success', text: '雲端發票已入帳至交易表' })
        }
        })
      } catch (err) {
        showNotice({ kind: 'error', text: err instanceof Error ? err.message : '雲端發票入帳失敗' })
      } finally {
        setBusy(false)
      }
      return
    }

    // 手續費連動：改金額更新、改 0 刪除、原本沒有填了新增；日期/帳戶/虛擬跟主轉帳
    const buildNextList = (): Transaction[] => {
      const baseState =
        updatedTx.syncState ?? (updatedTx.synced ? 'synced' : 'pendingCreate')
      const nextMain: Transaction = {
        ...updatedTx,
        synced: false,
        syncState: baseState === 'pendingCreate' ? 'pendingCreate' : 'pendingUpdate',
      }
      let list = transactionsRef.current.map((t) => (t.id === nextMain.id ? nextMain : t))
      if (editingTx.type === 'transfer') {
        const existingFee = (() => {
          const found = findFeeTx(list, editingTx.id)
          return found && found.syncState !== 'pendingDelete' ? found : undefined
        })()
        if (parsedEditFee > 0 && existingFee) {
          list = list.map((t) =>
            t.id === existingFee.id
              ? {
                  ...t,
                  date: nextMain.date,
                  amount: parsedEditFee,
                  accountId: nextMain.accountId,
                  virtualAccountId: nextMain.virtualAccountId,
                  currency: nextMain.currency,
                  synced: false,
                  syncState:
                    (t.syncState ?? (t.synced ? 'synced' : 'pendingCreate')) === 'pendingCreate'
                      ? ('pendingCreate' as const)
                      : ('pendingUpdate' as const),
                }
              : t,
          )
        } else if (parsedEditFee > 0 && !existingFee) {
          list = [
            {
              id: feeTxId(nextMain.id),
              date: nextMain.date,
              type: 'expense' as const,
              category: '手續費',
              amount: parsedEditFee,
              accountId: nextMain.accountId,
              virtualAccountId: nextMain.virtualAccountId,
              toAccountId: '',
              toVirtualAccountId: '',
              note: `轉帳至 ${accountsById.get(nextMain.toAccountId || '')?.name || nextMain.toAccountId} 手續費`,
              createdAt: formatTaipeiDateTime(new Date()),
              relatedId: nextMain.id,
              synced: false,
              syncState: 'pendingCreate' as const,
              currency: nextMain.currency,
            },
            ...list,
          ]
        } else if (parsedEditFee === 0 && existingFee) {
          list = list.map((t) =>
            t.id === existingFee.id
              ? { ...t, synced: false, syncState: 'pendingDelete' as const }
              : t,
          )
        }
      }
      return list
    }

    const nextList = buildNextList()
    updateTransactions(nextList)
    setEditingTx(null)
    if (configRef.current.spreadsheetId.trim()) {
      await syncPendingToGoogle(nextList)
    } else {
      showNotice({ kind: 'success', text: '已更新本機交易紀錄' })
    }
  }

  const handleToggleArchiveAccount = async (acc: Account) => {
    if (!acc.isArchived) {
      // 封存前檢查：實體實際餘額歸零、各虛擬標籤各幣別歸零、無啟用中排程引用；
      // 虛擬帳戶各幣別歸零。未歸零擋下並列原因（封存後不計入淨資產）
      const problems = archiveProblems(acc, aggregates, recurringRules)
      if (problems.length > 0) {
        showNotice({
          kind: 'error',
          text: `無法封存「${acc.name}」：${problems.join('；')}`,
        })
        return
      }
    }
    const nextAccounts = accounts.map((item) =>
      item.id === acc.id ? { ...item, isArchived: !item.isArchived } : item,
    )
    updateAccounts(nextAccounts)
    await pushAccountsIfConnected(
      nextAccounts,
      acc.isArchived ? `已啟用帳戶「${acc.name}」` : `已封存帳戶「${acc.name}」`,
    )
  }

  const sortAccountsForDisplay = (list: Account[]) =>
    [...list].sort(
      (a, b) =>
        (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER),
    )

  const reorderAccountsLocal = (acc: Account, targetIdx: number) => {
    const group = sortAccountsForDisplay(
      accounts.filter((a) => a.kind === acc.kind && a.type === acc.type),
    )
    const idx = group.findIndex((a) => a.id === acc.id)
    if (idx < 0 || targetIdx === idx || targetIdx < 0 || targetIdx >= group.length) return
    const reordered = [...group]
    const [moved] = reordered.splice(idx, 1)
    reordered.splice(targetIdx, 0, moved)
    const orderById = new Map(reordered.map((a, i) => [a.id, i]))
    updateAccounts(
      accounts.map((a) => (orderById.has(a.id) ? { ...a, sortOrder: orderById.get(a.id) } : a)),
    )
  }

  const reorderCategoriesLocal = (cat: CategoryItem, targetIdx: number) => {
    const siblings = categoriesList
      .filter((c) => c.txType === cat.txType && (c.parentId || '') === (cat.parentId || ''))
      .sort((a, b) => a.sortOrder - b.sortOrder)
    const idx = siblings.findIndex((c) => c.id === cat.id)
    if (idx < 0 || targetIdx === idx || targetIdx < 0 || targetIdx >= siblings.length) return
    const reordered = [...siblings]
    const [moved] = reordered.splice(idx, 1)
    reordered.splice(targetIdx, 0, moved)
    const orderById = new Map(reordered.map((c, i) => [c.id, i + 1]))
    updateCategories(
      categoriesList.map((c) =>
        orderById.has(c.id) ? { ...c, sortOrder: orderById.get(c.id)! } : c,
      ),
    )
  }

  const dragHandleProps = (kind: 'account' | 'category', item: Account | CategoryItem) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      e.stopPropagation()
      e.preventDefault()
      const row = (e.currentTarget as HTMLElement).closest(
        '.account-group, .cat-row, .tx-item',
      ) as HTMLElement | null
      dragRef.current = {
        kind,
        id: item.id,
        startY: e.clientY,
        rowHeight: row?.offsetHeight || 48,
        moved: false,
      }
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const drag = dragRef.current
      if (!drag || drag.id !== item.id) return
      const steps = Math.round((e.clientY - drag.startY) / drag.rowHeight)
      if (steps === 0) return
      if (kind === 'account') {
        const acc = item as Account
        const group = sortAccountsForDisplay(
          accounts.filter((a) => a.kind === acc.kind && a.type === acc.type),
        )
        const idx = group.findIndex((a) => a.id === acc.id)
        const target = Math.max(0, Math.min(group.length - 1, idx + steps))
        if (target !== idx) {
          reorderAccountsLocal(acc, target)
          drag.startY += (target - idx) * drag.rowHeight
          drag.moved = true
        }
      } else {
        const cat = item as CategoryItem
        const siblings = categoriesList
          .filter((c) => c.txType === cat.txType && (c.parentId || '') === (cat.parentId || ''))
          .sort((a, b) => a.sortOrder - b.sortOrder)
        const idx = siblings.findIndex((c) => c.id === cat.id)
        const target = Math.max(0, Math.min(siblings.length - 1, idx + steps))
        if (target !== idx) {
          reorderCategoriesLocal(cat, target)
          drag.startY += (target - idx) * drag.rowHeight
          drag.moved = true
        }
      }
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      e.stopPropagation()
      const drag = dragRef.current
      dragRef.current = null
      if (!drag?.moved) return
      if (kind === 'account') {
        void pushAccountsIfConnected(loadAccounts(), `已調整帳戶「${(item as Account).name}」順序`)
      } else {
        void pushCategoriesIfConnected(loadCategories(), `已調整分類「${(item as CategoryItem).name}」順序`)
      }
    },
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
  })

  const renderOrderButtons = (acc: Account) =>
    accOrderMode ? (
      <span
        className="drag-handle"
        title="按住拖拉排序"
        aria-label={`拖拉排序 ${acc.name}`}
        {...dragHandleProps('account', acc)}
      >
        ≡
      </span>
    ) : null

  const renderCategoryOrderButtons = (cat: CategoryItem) =>
    catOrderMode ? (
      <span
        className="drag-handle"
        style={{ marginLeft: 'auto' }}
        title="按住拖拉排序"
        aria-label={`拖拉排序 ${cat.name}`}
        {...dragHandleProps('category', cat)}
      >
        ≡
      </span>
    ) : null

  const handleSaveRenameAccount = async (target: Account) => {
    const trimmed = editingAccName.trim()
    const trimmedNote = editingAccNote.trim()
    if (!trimmed) {
      showNotice({ kind: 'error', text: '帳戶名稱不能為空' })
      return
    }
    if (target.kind === 'physical' && editingAccInitial.trim() === '') {
      showNotice({ kind: 'error', text: '起始金額不能空白（沒有起始金額請填 0）' })
      return
    }
    const nextInitial =
      target.kind === 'physical' ? round2(Number(editingAccInitial)) : target.initialBalance
    if (target.kind === 'physical' && !Number.isFinite(nextInitial)) {
      showNotice({ kind: 'error', text: '起始金額必須是數字' })
      return
    }
    if (
      trimmed === target.name &&
      trimmedNote === (target.note || '') &&
      nextInitial === target.initialBalance
    ) {
      setEditingAccId(null)
      return
    }
    const duplicated = accounts.some(
      (a) =>
        a.id !== target.id &&
        a.kind === target.kind && a.type === target.type &&
        a.name.trim().toLowerCase() === trimmed.toLowerCase(),
    )
    if (duplicated) {
      showNotice({
        kind: 'error',
        text: `已有相同名稱的${target.kind === 'virtual' ? '虛擬' : '實體'}帳戶`,
      })
      return
    }

    const nextAccounts = accounts.map((a) =>
      a.id === target.id ? { ...a, name: trimmed, note: trimmedNote, initialBalance: nextInitial } : a,
    )
    updateAccounts(nextAccounts)
    setEditingAccId(null)
    await pushAccountsIfConnected(
      nextAccounts,
      trimmed !== target.name
        ? `已將帳戶「${target.name}」更名為「${trimmed}」`
        : `已更新帳戶「${trimmed}」備註`,
    )
  }

  const pushCategoriesIfConnected = async (_nextCategories: CategoryItem[], successText: string) => {
    const version = markMasterDirty('categories')
    if (isStorageCorrupted()) {
      showNotice({ kind: 'error', text: '本機資料損壞，已凍結同步，請先從 Google Sheet 重新讀取' })
      return
    }
    if (!config.spreadsheetId.trim()) {
      showNotice({ kind: 'info', text: `${successText}（尚未連線 Google，已先存於本機）` })
      return
    }
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      showNotice({ kind: 'info', text: `${successText}（Google 授權已過期，已先存於本機）` })
      return
    }
    setBusy(true)
    try {
      await enqueueSync(() =>
        syncCategoriesToSheet(
          activeSession.accessToken,
          config.spreadsheetId.trim(),
          config.categoriesSheetName.trim() || 'Categories',
          categoriesRef.current,
        ),
      )
      clearMasterDirtyUpTo('categories', version)
      showNotice({ kind: 'success', text: `${successText}，已同步至 Google Sheet` })
    } catch (err) {
      showNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '分類同步失敗，已先存於本機',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = newCatName.trim()
    if (!trimmed) {
      showNotice({ kind: 'error', text: '請輸入分類名稱' })
      return
    }
    if (trimmed === '手續費') {
      showNotice({ kind: 'error', text: '「手續費」為系統分類，不能建立同名分類' })
      return
    }
    // 母分類禁止重複（項目 4）；交易存分類名稱，子分類名稱在同類型內也不可重複
    const duplicated = categoriesList.some(
      (c) =>
        c.txType === catManageType &&
        c.name.trim().toLowerCase() === trimmed.toLowerCase(),
    )
    if (duplicated) {
      showNotice({
        kind: 'error',
        text: newCatParentId
          ? `「${TX_TYPE_LABELS[catManageType]}」已有相同名稱的分類`
          : `已有相同名稱的母分類，母分類不能重複建立`,
      })
      return
    }

    const maxOrder = categoriesList
      .filter((c) => c.txType === catManageType)
      .reduce((max, c) => Math.max(max, c.sortOrder), 0)

    const parentCat = newCatParentId
      ? parentCategoriesForManage.find((p) => p.id === newCatParentId)
      : undefined

    const resolvedType = parentCat ? parentCat.txType : catManageType
    const newCat: CategoryItem = {
      id: generateCategoryId(resolvedType),
      name: trimmed,
      parentId: parentCat ? parentCat.id : '',
      txType: resolvedType,
      isArchived: false,
      sortOrder: maxOrder + 1,
    }
    const nextCategories = [...categoriesList, newCat]
    updateCategories(nextCategories)
    setNewCatName('')
    setNewCatParentId('')
    setShowAddCategoryModal(false)
    if (txType === catManageType && parentCat && !category) {
      setCategory(trimmed)
    }
    await pushCategoriesIfConnected(nextCategories, `已新增分類「${trimmed}」`)
  }

  const handleSaveRenameCategory = async (target: CategoryItem) => {
    const trimmed = editingCatName.trim()
    if (!trimmed) {
      showNotice({ kind: 'error', text: '分類名稱不能為空' })
      return
    }
    if (trimmed === target.name) {
      setEditingCatId(null)
      return
    }
    if (trimmed === '手續費') {
      showNotice({ kind: 'error', text: '「手續費」為系統分類，不能改名為手續費' })
      return
    }
    const duplicated = categoriesList.some(
      (c) => c.id !== target.id && c.txType === target.txType && c.name === trimmed,
    )
    if (duplicated) {
      showNotice({ kind: 'error', text: `「${TX_TYPE_LABELS[target.txType]}」已有相同名稱的分類` })
      return
    }

    const nextCategories = categoriesList.map((c) =>
      c.id === target.id ? { ...c, name: trimmed } : c,
    )
    updateCategories(nextCategories)

    // 本機交易更名並標 pendingUpdate（遠端 bulk 更名成功後清除；失敗可由待同步重試）
    let localUpdatedCount = 0
    // 更名前已同步、且更名後內容快照未再變動者，bulk 成功後才可清 pendingUpdate；
    // 原本就 pendingUpdate（另有修改待同步）者保留標記，待刪除者完全不碰（避免復活）
    const clearableSnapshots = new Map<string, string>()
    const nextTransactions = transactionsRef.current.map((tx) => {
      if (tx.type === target.txType && tx.category === target.name) {
        const state = tx.syncState ?? (tx.synced ? 'synced' : 'pendingCreate')
        if (state === 'pendingDelete') return tx
        localUpdatedCount += 1
        const renamed = {
          ...tx,
          category: trimmed,
          synced: false,
          syncState: state === 'pendingCreate' ? ('pendingCreate' as const) : ('pendingUpdate' as const),
        }
        if (state === 'synced') clearableSnapshots.set(tx.id, JSON.stringify(renamed))
        return renamed
      }
      return tx
    })
    if (localUpdatedCount > 0) {
      updateTransactions(nextTransactions)
    }
    // 排程規則分類同步更名
    const nextRules = recurringRef.current.map((r) =>
      r.txType === target.txType && r.category === target.name ? { ...r, category: trimmed } : r,
    )
    const rulesChanged = nextRules.some((r, i) => r !== recurringRef.current[i])
    if (rulesChanged) updateRecurringRules(nextRules)

    if (txType === target.txType && category === target.name) {
      setCategory(trimmed)
    }
    setEditingCatId(null)

    const catVersion = markMasterDirty('categories')
    const recVersion = rulesChanged ? markMasterDirty('recurring') : 0
    const activeSession = config.spreadsheetId.trim() ? await ensureGoogleAuthSession() : null
    if (!activeSession || !config.spreadsheetId.trim() || isStorageCorrupted()) {
      showNotice({
        kind: 'info',
        text: `已將「${target.name}」更名為「${trimmed}」（本機更新 ${localUpdatedCount} 筆紀錄，待連線同步）`,
      })
      return
    }

    setBusy(true)
    try {
      const remoteUpdatedCount = await enqueueSync(async () => {
        await syncCategoriesToSheet(
          activeSession.accessToken,
          config.spreadsheetId.trim(),
          config.categoriesSheetName.trim() || 'Categories',
          categoriesRef.current,
        )
        const count = await renameCategoryInTransactionsSheet(
          activeSession.accessToken,
          config.spreadsheetId.trim(),
          config.sheetName.trim() || 'Transactions',
          target.txType,
          target.name,
          trimmed,
        )
        if (rulesChanged) {
          await syncRecurringToSheet(
            activeSession.accessToken,
            config.spreadsheetId.trim(),
            config.recurringSheetName?.trim() || 'Recurring',
            recurringRef.current,
          )
        }
        return count
      })
      clearMasterDirtyUpTo('categories', catVersion)
      if (recVersion > 0) clearMasterDirtyUpTo('recurring', recVersion)
      // bulk 更名成功：只清「更名前已同步且內容未再變動」者的 pendingUpdate
      updateTransactions(
        transactionsRef.current.map((t) =>
          clearableSnapshots.get(t.id) === JSON.stringify(t)
            ? { ...t, synced: true, syncState: 'synced' as const }
            : t,
        ),
      )
      showNotice({
        kind: 'success',
        text: `已將「${target.name}」更名為「${trimmed}」，並同步更新試算表內 ${remoteUpdatedCount} 筆既有紀錄`,
      })
    } catch (err) {
      showNotice({
        kind: 'error',
        text: `${err instanceof Error ? err.message : '分類更名同步失敗'}（本機已更名並標待同步，可稍後重試同步）`,
      })
    } finally {
      setBusy(false)
    }
  }

  const handleToggleArchiveCategory = async (cat: CategoryItem) => {
    const nextCategories = categoriesList.map((item) =>
      item.id === cat.id ? { ...item, isArchived: !item.isArchived } : item,
    )
    updateCategories(nextCategories)

    if (!cat.isArchived && txType === cat.txType && category === cat.name) {
      setCategory(firstSelectableCategoryName(nextCategories, cat.txType))
    }

    await pushCategoriesIfConnected(
      nextCategories,
      cat.isArchived
        ? `已啟用分類「${cat.name}」`
        : `已封存分類「${cat.name}」（既有紀錄完整保留）`,
    )
  }

  return (
    <div className="app-shell">
      {showAuthGate && (
        <div className="auth-gate" role="dialog" aria-modal="true" aria-label="取得 Google 授權">
          <div className="auth-gate-card">
            <span className="brand-dot auth-gate-dot" aria-hidden="true" />
            <h2 className="auth-gate-title">連線 Google</h2>
            <p className="auth-gate-text">
              授權已過期，點擊下方按鈕重新取得 Google 授權後即可同步帳本。
            </p>
            {authGateError && <p className="auth-gate-error">{authGateError}</p>}
            <button
              type="button"
              className="btn btn-primary auth-gate-btn"
              disabled={authGateBusy}
              onClick={() => void handleAuthGateClick()}
            >
              {authGateBusy ? '連線中…' : '取得 Google 授權'}
            </button>
            <button
              type="button"
              className="link-btn auth-gate-offline"
              onClick={() => setAuthGateDismissed(true)}
            >
              先離線使用
            </button>
          </div>
        </div>
      )}
      <header className="topbar">
        <div className="brand">
          <h1 className="brand-title">
            <span className="brand-dot" aria-hidden="true" />
            SyncPenny
          </h1>
          <span className="brand-sub">
            {tab === 'list'
              ? `交易明細 (${transactions.length})`
              : tab === 'accounts'
                ? `${ACCOUNT_TYPE_LABELS[accViewType]}帳戶 (${accounts.filter((acc) => acc.type === accViewType).length})`
                : tab === 'categories'
                  ? `${TX_TYPE_LABELS[catManageType]}分類 (${managedCategories.length})`
                  : tab === 'analysis'
                    ? '圖表分析'
                    : 'Google 帳戶設定'}
          </span>
        </div>
        <button
          type="button"
          className={`status-pill ${isAuthValid && isSheetConfigured ? 'connected' : 'disconnected'}`}
          title={isAuthValid && isSheetConfigured ? 'Google 已連線' : '點擊連線 Google'}
          onClick={() => {
            if (isAuthValid && isSheetConfigured) return
            setAuthGateDismissed(false)
            void (async () => {
              const session = await ensureGoogleAuthSession()
              if (session) void pullFromSheet(true)
            })()
          }}
        >
          {isAuthValid && isSheetConfigured
            ? 'Google 已連線'
            : totalPendingCount > 0
              ? `待同步 ${totalPendingCount} 項`
              : '未連線 Google'}
        </button>
      </header>

      {notice && (
        <div className={`banner notice-toast ${notice.kind}`} role="status">
          <span>{notice.text}</span>
          <button
            type="button"
            className="icon-btn"
            title="關閉"
            aria-label="關閉提示"
            onClick={() => setNotice(null)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {!isSheetConfigured && tab !== 'settings' && (
        <div className="banner info">
          <span>尚未連結 Google Sheet，目前紀錄會先暫存於本機。</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setTab('settings')}>
            前往設定
          </button>
        </div>
      )}

      {tab === 'list' && (
        <section className="card">
          <div className="cw-month-bar">
            <div className="cw-month-nav">
              <button
                type="button"
                className="btn btn-outline btn-sm month-arrow-btn"
                aria-label="上個月"
                onClick={() => shiftListMonth(-1)}
              >
                ‹
              </button>
              <span className="cw-month-label">
                {listMonth.slice(0, 4)}年 {Number(listMonth.slice(5, 7))}月
              </span>
              <button
                type="button"
                className="btn btn-outline btn-sm month-arrow-btn"
                aria-label="下個月"
                onClick={() => shiftListMonth(1)}
              >
                ›
              </button>
            </div>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={jumpListToToday}
              >
                今天
              </button>
              <button
                type="button"
                className={`icon-btn ${listDateMode === 'range' ? 'active' : ''}`}
                title="區間設定"
                aria-label="區間設定"
                onClick={() =>
                  setListDateMode((prev) => (prev === 'range' ? 'wheel' : 'range'))
                }
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="5" width="18" height="16" rx="2" />
                  <path d="M8 3v4M16 3v4M3 10h18" />
                  <path d="M7 15.5h10M9 13.5l-2 2 2 2M15 13.5l2 2-2 2" />
                </svg>
              </button>
              <button
                type="button"
                className={`icon-btn ${(listDateMode === 'range' ? !listRangeStart && !listRangeEnd : listFilterDate === '') ? 'active' : ''}`}
                title="顯示全部明細"
                aria-label="顯示全部明細"
                onClick={() => {
                  setListFilterDate('')
                  setListRangeStart('')
                  setListRangeEnd('')
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
                </svg>
              </button>
              {(pendingTransactions.length > 0 || (isAuthValid && isSheetConfigured)) && (
                <button
                  type="button"
                  className={`icon-btn sync-pending-btn ${pendingTransactions.length > 0 ? 'has-pending' : ''}`}
                  title={
                    pendingTransactions.length > 0
                      ? `同步待同步紀錄（${pendingTransactions.length} 筆）`
                      : '重新同步'
                  }
                  aria-label={
                    pendingTransactions.length > 0
                      ? `同步待同步紀錄（${pendingTransactions.length} 筆）`
                      : '重新同步'
                  }
                  disabled={busy}
                  onClick={() => {
                    // 明細頁同步 icon：手動觸發，帳本同步後強制抓家人通知（不受節流）
                    void (async () => {
                      if (pendingTransactions.length > 0) await syncPendingToGoogle()
                      else await pullFromSheet(false)
                      // 明細同步一併檢查固定排程到期補登（pull 路徑已含，此為待同步路徑補齊）
                      const recRes = await processDueRecurringRules(
                        recurringRef.current,
                        transactionsRef.current,
                        authSession,
                        configRef.current.spreadsheetId.trim(),
                        configRef.current.sheetName.trim() || 'Transactions',
                        configRef.current.recurringSheetName?.trim() || 'Recurring',
                      )
                      if (recRes.postedCount > 0) {
                        showNotice({
                          kind: 'success',
                          text: `已自動補登 ${recRes.postedCount} 筆固定收支。`,
                        })
                      }
                      await triggerFamilySync(true)
                    })()
                  }}
                >
                  {pendingTransactions.length > 0 && (
                    <span className="sync-pending-count">{pendingTransactions.length}</span>
                  )}
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                    <path d="M3 3v5h5" />
                    <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                    <path d="M16 16h5v5" />
                  </svg>
                </button>
              )}
            </div>
          </div>

          {listDateMode === 'wheel' ? (
            <div className="cw-date-strip" role="tablist" aria-label="CWMoney 日期捲軸">
              {monthDays.map((d) => {
                const isActive = listFilterDate === d.dateStr
                const isTodayCell = d.dateStr === todayLabelDate
                return (
                  <button
                    key={d.dateStr}
                    ref={isTodayCell ? todayDayBtnRef : undefined}
                    type="button"
                    className={`cw-day-cell ${isActive ? 'active' : ''} ${d.hasTx ? 'has-tx' : 'no-tx'} ${d.hasUnpostedInvoice ? 'has-unposted-invoice' : ''} ${d.hasFamilyNotice ? 'has-family-notice' : ''}`}
                    onClick={() => setListFilterDate(isActive ? '' : d.dateStr)}
                  >
                    <span className="cw-day-week">{d.weekday}</span>
                    <span className="cw-day-num">{d.dayNum}</span>
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="date-range-row">
              <input
                type="date"
                className="range-input range-input-tall"
                aria-label="區間起始日期"
                value={listRangeStart}
                max={listRangeEnd || undefined}
                onChange={(e) => setListRangeStart(e.target.value)}
              />
              <span className="date-range-sep">~</span>
              <input
                type="date"
                className="range-input range-input-tall"
                aria-label="區間結束日期"
                value={listRangeEnd}
                min={listRangeStart || undefined}
                onChange={(e) => setListRangeEnd(e.target.value)}
              />
              {(listRangeStart || listRangeEnd) && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => {
                    setListRangeStart('')
                    setListRangeEnd('')
                  }}
                >
                  清除
                </button>
              )}
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr 1fr',
              gap: '8px',
            }}
          >
            <select
              aria-label="依實體帳戶篩選"
              className="select"
              style={{ height: '38px', fontSize: '0.82rem', minWidth: 0 }}
              value={listFilterPhysicalAccountId}
              onChange={(e) => setListFilterPhysicalAccountId(e.target.value)}
            >
              <option value="">全實體帳戶</option>
              {physicalAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </select>
            <select
              aria-label="依虛擬帳戶篩選"
              className="select"
              style={{ height: '38px', fontSize: '0.82rem', minWidth: 0 }}
              value={listFilterVirtualAccountId}
              onChange={(e) => setListFilterVirtualAccountId(e.target.value)}
            >
              <option value="">全虛擬帳戶</option>
              {virtualAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </select>
            <select
              aria-label="依分類篩選"
              className="select"
              style={{ height: '38px', fontSize: '0.82rem', minWidth: 0 }}
              value={listFilterCategory}
              onChange={(e) => setListFilterCategory(e.target.value)}
            >
              <option value="">全部分類</option>
              {listFilterCategoryOptions.map((catName) => (
                <option key={catName} value={catName}>
                  {catName}
                </option>
              ))}
            </select>
          </div>

          {groupedTransactions.length === 0 ? (
            <p className="helper">
              {listFilterPhysicalAccountId ||
              listFilterVirtualAccountId ||
              listFilterCategory ||
              (listDateMode === 'range'
                ? listRangeStart || listRangeEnd
                : listFilterDate)
                ? '目前篩選條件下沒有交易紀錄'
                : '目前還沒有記帳資料，快去記下第一筆吧！'}
            </p>
          ) : (
            <div className="tx-list">
              {visibleGroupedTransactions.map((group) => (
                <div key={group.dateKey} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div className="date-group-header">
                    <span>{group.label}</span>
                    {group.dailyExpenseByCurrency.size > 0 && (
                      <span>
                        支出{' '}
                        {Array.from(group.dailyExpenseByCurrency.entries())
                          .map(([cur, amt]) => `-${formatMoney(amt, cur)}`)
                          .join(' · ')}
                      </span>
                    )}
                  </div>
                  {group.items.map((tx) => {
                    const accountLabel = txAccountLabel(tx)

                    return (
                      <div
                        key={tx.id}
                        className="tx-item tx-item-clickable"
                        onClick={() => openEditTransactionModal(tx)}
                      >
                        <div className="tx-card-body">
                          <div className="tx-card-head">
                            <div className="tx-title">
                              <span>{tx.category}</span>
                              {tx.type !== 'transfer' && (
                                <span className="tx-account-tag">({accountLabel})</span>
                              )}
                              {tx.id.startsWith('CLOUDINV::') ? (
                                <span className="badge pending">雲端發票未入帳</span>
                              ) : tx.id.startsWith('FAMILYREQ::') ? (
                                <span className="badge family">
                                  {(() => {
                                    const r = familyRequests.find((x) => x.requestId === tx.relatedId)
                                    if (!r) return '家人通知未入帳'
                                    if (r.senderId === config.familyMemberId) {
                                      return {
                                        pending: '家人通知待處理',
                                        processing: '家人通知入帳中',
                                        accepted: '家人通知已入帳',
                                        rejected: '家人通知已拒絕',
                                        cancelled: '家人通知已取消',
                                      }[r.status]
                                    }
                                    return '家人通知未入帳'
                                  })()}
                                </span>
                              ) : (
                                !tx.synced && <span className="badge pending">待同步</span>
                              )}
                            </div>
                            <span className={`tx-amount ${tx.type}`}>
                              {tx.type === 'expense' ? '-' : tx.type === 'income' ? '+' : '⇄ '}
                              {formatMoney(tx.amount, txCurrency(tx, accountsById))}
                            </span>
                          </div>
                          {tx.type === 'transfer' && (
                            <>
                              <div className="tx-meta">({accountLabel})</div>
                              <div className="tx-meta">
                                轉入
                                {(tx.toCurrency ||
                                  accountsById.get(tx.toAccountId || '')?.currency) === 'TWD'
                                  ? '台幣'
                                  : tx.toCurrency ||
                                    accountsById.get(tx.toAccountId || '')?.currency ||
                                    ''}
                                {formatMoney(
                                  txToAmount(tx),
                                  tx.toCurrency ||
                                    accountsById.get(tx.toAccountId || '')?.currency,
                                )}{' '}
                                (1:{tx.exchangeRate && tx.exchangeRate > 0 ? tx.exchangeRate : 1})
                              </div>
                            </>
                          )}
                          {tx.id.startsWith('FAMILYREQ::') && (
                            <div className="tx-meta">
                              {(() => {
                                const r = familyRequests.find((x) => x.requestId === tx.relatedId)
                                if (!r) return ''
                                return r.senderId === config.familyMemberId
                                  ? `通知 ${r.recipientName}`
                                  : `${r.senderName} 通知`
                              })()}
                            </div>
                          )}
                          {tx.note && <div className="tx-meta tx-note-full">{tx.note}</div>}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))}
              {groupedTotalCount > listVisibleCount && (
                <div ref={listSentinelRef} className="helper" style={{ textAlign: 'center', padding: '12px' }}>
                  載入更多…
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {tab === 'accounts' && (
        <>
          <div className="hero-carousel" aria-label="各幣別淨資產，左右滑動切換">
            {aggregates.byCurrency.length === 0 ? (
              <section className="hero-card hero-card-compact hero-slide">
                <div className="hero-label">淨資產 $0</div>
              </section>
            ) : (
              aggregates.byCurrency.map((c) => (
                <section key={c.currency} className="hero-card hero-card-compact hero-slide">
                  <div className="hero-split">
                    <div className="hero-split-main">
                      <div className="hero-label">
                        淨資產（{c.currency}
                        {CURRENCY_COUNTRY_LABELS[c.currency]
                          ? ` · ${CURRENCY_COUNTRY_LABELS[c.currency]}`
                          : ''}
                        ）
                      </div>
                      <div className="hero-amount">{formatMoney(c.netWorth, c.currency)}</div>
                    </div>
                    <div className="hero-split-side">
                      <div className="hero-stat-row">
                        <span className="hero-stat-label">資產</span>
                        <span className="hero-stat-val income">
                          {formatMoney(c.assets, c.currency)}
                        </span>
                      </div>
                      <div className="hero-stat-row">
                        <span className="hero-stat-label">負債</span>
                        <span className="hero-stat-val expense">
                          {formatMoney(c.liabilities, c.currency)}
                        </span>
                      </div>
                    </div>
                  </div>
                </section>
              ))
            )}
          </div>
          {aggregates.byCurrency.length > 1 && (
            <div className="hero-dots" aria-hidden="true">
              {aggregates.byCurrency.map((c) => (
                <span key={c.currency} className="hero-dot" title={c.currency} />
              ))}
            </div>
          )}

          <section className={`card${accOrderMode ? ' acc-order-mode' : ''}`}>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <div className="segmented segmented-4 segmented-buttons" style={{ flex: 1 }}>
                {(
                  [
                    ['physical', 'asset', '實體資產'],
                    ['virtual', 'asset', '虛擬資產'],
                    ['physical', 'liability', '實體負債'],
                    ['virtual', 'liability', '虛擬負債'],
                  ] as const
                ).map(([kind, type, label]) => (
                  <button
                    key={label}
                    type="button"
                    className={
                      accViewKind === kind && accViewType === type
                        ? type === 'asset'
                          ? 'active income'
                          : 'active expense'
                        : ''
                    }
                    onClick={() => {
                      setAccViewKind(kind)
                      setAccViewType(type)
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={`icon-btn${accOrderMode ? ' icon-btn-primary' : ''}`}
                title={accOrderMode ? '完成排序' : '自訂帳戶順序'}
                aria-label={accOrderMode ? '完成排序' : '自訂帳戶順序'}
                onClick={() => setAccOrderMode((v) => !v)}
              >
                <SettingsIcon />
              </button>
              <button
                type="button"
                className="icon-btn icon-btn-primary"
                title="新增帳戶"
                aria-label="新增帳戶"
                onClick={() => {
                  resetAddAccountForm()
                  setAccType(accViewType)
                  setAccKind(accViewKind)
                  setShowAddAccountModal(true)
                }}
              >
                <PlusIcon />
              </button>
            </div>

            {accViewKind === 'virtual' ? null : accounts.filter((acc) => acc.kind === 'physical' && acc.type === accViewType).length === 0 ? (
              <p className="helper">
                目前還沒有{ACCOUNT_TYPE_LABELS[accViewType]}實體帳戶，點擊右上方 + 建立。
              </p>
            ) : (
            <div className="tx-list">
              {sortAccountsForDisplay(
                accounts.filter((acc) => acc.kind === 'physical' && acc.type === accViewType),
              ).map((physical) => {
                  const pairs = aggregates.pairTotals
                    .filter((pair) => pair.physicalId === physical.id && pair.virtualId)
                    .sort((x, y) => {
                      const orderOf = (virtualId: string) => {
                        const acc = accountsById.get(virtualId)
                        if (acc?.sortOrder !== undefined) return acc.sortOrder
                        const idx = virtualAccounts.findIndex((a) => a.id === virtualId)
                        return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER
                      }
                      return orderOf(x.virtualId) - orderOf(y.virtualId)
                    })
                  const physicalTotal = accountBalances.get(physical.id) ?? physical.initialBalance
                  const recon = aggregates.reconciliation.get(physical.id)
                  const actualBalance = recon?.actual ?? physicalTotal
                  const allocatedBalance = recon?.allocatedTotal ?? physicalTotal
                  const reconDiff = Math.round((actualBalance - allocatedBalance) * 100) / 100
                  const openDetail = (id: string) => {
                    setEditingAccId(null)
                    setAccDetailRangeStart(getCurrentMonthRange().start)
                    setAccDetailRangeEnd(getCurrentMonthRange().end)
                    setDetailAccountId(id)
                  }
                  return (
                    <div key={physical.id} className="account-group physical-card">
                      <div className="account-group-main account-main-grid" onClick={() => openDetail(physical.id)}>
                        <div className="account-main-row1">
                          <span className="account-main-name">
                            {renderOrderButtons(physical)}
                            {physical.name}
                            {physical.isArchived && <span className="badge pending">已封存</span>}
                            {reconDiff !== 0 && (
                              <span
                                className="badge pending"
                                title={`實際餘額與分帳餘額差 ${formatMoney(signedBalance(physical, reconDiff), physical.currency)}`}
                                aria-label="對帳不一致"
                                style={{ display: 'inline-flex', alignItems: 'center', padding: '2px 6px' }}
                              >
                                <WarningIcon />
                              </span>
                            )}
                          </span>
                          <span
                            className={`account-main-balance ${signedBalance(physical, actualBalance) < 0 ? 'expense' : 'income'}`}
                            title="實際餘額"
                          >
                            {formatMoney(signedBalance(physical, actualBalance), physical.currency)}
                          </span>
                        </div>
                        <div className="account-main-row2">
                          <span className="account-main-badge-cell">
                            <span className="badge badge-outline">{physical.currency}</span>
                          </span>
                          <span className="account-main-sub" title="分帳餘額（分帳＋虛擬）">
                            ({formatMoney(signedBalance(physical, recon?.split ?? 0), physical.currency)} + {formatMoney(signedBalance(physical, recon?.virtualTotal ?? 0), physical.currency)} = {formatMoney(signedBalance(physical, allocatedBalance), physical.currency)})
                          </span>
                        </div>
                      </div>
                      {(pairs.length > 0 || physical.note) && (
                        <div className="virtual-capsules">
                          {pairs.map((pair) => (
                            <button
                              key={`${pair.virtualId}::${pair.currency}`}
                              type="button"
                              className="virtual-capsule"
                              onClick={() => openDetail(pair.virtualId)}
                            >
                              <span className="virtual-capsule-name">
                                {accountsById.get(pair.virtualId)?.name || pair.virtualId}
                              </span>
                              <span className="virtual-capsule-amount">
                                {formatMoney(signedBalance(physical, pair.balance), pair.currency)}
                              </span>
                            </button>
                          ))}
                          {physical.note && (
                            <span className="virtual-capsule note-capsule">
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: '0 0 auto', marginTop: '2px' }}>
                                <path d="M12 20h9" />
                                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                              </svg>
                              <span className="note-capsule-text">{physical.note}</span>
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
            </div>
            )}
          </section>

          {accViewKind === 'virtual' && (
          <section className={`card${accOrderMode ? ' acc-order-mode' : ''}`}>
            {(() => {
              const virtuals = sortAccountsForDisplay(accounts.filter((a) => a.kind === 'virtual' && a.type === accViewType))
              if (virtuals.length === 0)
                return <p className="helper">尚無{ACCOUNT_TYPE_LABELS[accViewType]}虛擬帳戶。</p>
              const openDetail = (id: string) => {
                setEditingAccId(null)
                setAccDetailRangeStart(getCurrentMonthRange().start)
                setAccDetailRangeEnd(getCurrentMonthRange().end)
                setDetailAccountId(id)
              }
              return (
                <div className="tx-list">
                  {virtuals.map((virtual) => {
                    const pairs = aggregates.pairTotals.filter(
                      (pair) => pair.virtualId === virtual.id,
                    )
                    const currencies = Array.from(new Set(pairs.map((pair) => pair.currency)))
                    return (
                      <div key={virtual.id} className="account-group physical-card">
                        <div className="account-group-main" onClick={() => openDetail(virtual.id)}>
                          <div className="tx-left" style={{ flex: 1 }}>
                            <div className="tx-title">
                              {renderOrderButtons(virtual)}
                              <span>{virtual.name}</span>
                              {virtual.isArchived && <span className="badge pending">已封存</span>}
                            </div>
                            {virtual.note && <div className="tx-meta">{virtual.note}</div>}
                          </div>
                          <span style={{ textAlign: 'right' }}>
                            {currencies.length === 0 ? (
                              <span className="tx-amount income">{formatMoney(0, 'TWD')}</span>
                            ) : (
                              currencies.map((currency) => {
                                const total = signedBalance(
                                  virtual,
                                  pairs
                                    .filter((pair) => pair.currency === currency)
                                    .reduce((sum, pair) => sum + pair.balance, 0),
                                )
                                return (
                                  <span
                                    key={currency}
                                    className={`tx-amount ${total < 0 ? 'expense' : 'income'}`}
                                    style={{ display: 'block' }}
                                  >
                                    {formatMoney(total, currency)}
                                  </span>
                                )
                              })
                            )}
                          </span>
                        </div>
                        {pairs.length > 0 && (
                          <div className="account-group-children">
                            {pairs.map((pair) => (
                              <div
                                key={`${pair.physicalId}::${pair.currency}`}
                                className="account-sub-row"
                                onClick={() => openDetail(virtual.id)}
                              >
                                <div className="tx-left" style={{ flex: 1 }}>
                                  <div className="tx-title">
                                    <span>{accountsById.get(pair.physicalId)?.name || pair.physicalId}</span>
                                  </div>
                                </div>
                                <span className={`tx-amount ${signedBalance(virtual, pair.balance) < 0 ? 'expense' : 'income'}`}>
                                  {formatMoney(signedBalance(virtual, pair.balance), pair.currency)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )
            })()}
          </section>
          )}
        </>
      )}

      {tab === 'categories' && (
        <section className="card">
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <div className="segmented segmented-2 segmented-buttons" style={{ flex: 1 }}>
              <button
                type="button"
                className={catManageType === 'expense' ? 'active expense' : ''}
                onClick={() => {
                  setCatManageType('expense')
                  setNewCatParentId('')
                  setEditingCatId(null)
                  setCatTabParentId('')
                }}
              >
                支出
              </button>
              <button
                type="button"
                className={catManageType === 'income' ? 'active income' : ''}
                onClick={() => {
                  setCatManageType('income')
                  setNewCatParentId('')
                  setEditingCatId(null)
                  setCatTabParentId('')
                }}
              >
                收入
              </button>
            </div>
            <button
              type="button"
              className={`icon-btn${catOrderMode ? ' icon-btn-primary' : ''}`}
              title={catOrderMode ? '完成排序' : '自訂分類順序'}
              aria-label={catOrderMode ? '完成排序' : '自訂分類順序'}
              onClick={() => setCatOrderMode((v) => !v)}
            >
              <SettingsIcon />
            </button>
          </div>
          {(() => {
            const groups = groupCategoriesByParent(categoriesList, catManageType, true)
            const motherGroups = groups.filter((g) => g.parent)
            const orphanGroup = groups.find((g) => !g.parent)
            const activeGroup =
              catTabParentId === '__orphan__' && orphanGroup
                ? orphanGroup
                : motherGroups.find((g) => g.parent!.id === catTabParentId) ||
                  motherGroups[0] ||
                  orphanGroup
            const activeParent = activeGroup?.parent
            const openCategoryDetail = (catId: string) => {
              setEditingCatId(null)
              setCatDetailRangeStart(getCurrentMonthRange().start)
              setCatDetailRangeEnd(getCurrentMonthRange().end)
              setDetailCategoryId(catId)
            }
            return (
              <div className="cat-split">
                <div className="cat-column">
                  <div className="cat-column-header">
                    <span>分類</span>
                    <button
                      type="button"
                      className="icon-btn icon-btn-primary"
                      title="新增分類"
                      aria-label="新增分類"
                      onClick={() => {
                        resetAddCategoryForm('')
                        setShowAddCategoryModal(true)
                      }}
                    >
                      <PlusIcon />
                    </button>
                  </div>
                  <div className="cat-column-list">
                    {motherGroups.map((g) => (
                      <button
                        key={g.parent!.id}
                        type="button"
                        className={`cat-row ${activeParent?.id === g.parent!.id ? 'active' : ''} ${g.parent!.isArchived ? 'archived' : ''}`}
                        title={
                          activeParent?.id === g.parent!.id
                            ? '再點一次開啟明細'
                            : '點擊查看細項，再點一次開啟明細'
                        }
                        onClick={() => {
                          if (activeParent?.id === g.parent!.id) {
                            openCategoryDetail(g.parent!.id)
                          } else {
                            setCatTabParentId(g.parent!.id)
                          }
                        }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: '4px', width: '100%' }}>
                          <span>
                            {g.parent!.name}
                            {g.parent!.isArchived ? ' (封存)' : ''}
                          </span>
                          {renderCategoryOrderButtons(g.parent!)}
                        </span>
                      </button>
                    ))}
                    {orphanGroup && (
                      <button
                        type="button"
                        className={`cat-row ${!activeParent ? 'active' : ''}`}
                        onClick={() => setCatTabParentId('__orphan__')}
                      >
                        未分組
                      </button>
                    )}
                    {motherGroups.length === 0 && !orphanGroup && (
                      <p className="helper">尚無分類，點表頭 + 新增。</p>
                    )}
                  </div>
                </div>
                <div className="cat-column">
                  <div className="cat-column-header">
                    <span>細項</span>
                    <button
                      type="button"
                      className="icon-btn icon-btn-primary"
                      title="新增細項"
                      aria-label="新增細項"
                      disabled={!activeParent}
                      onClick={() => {
                        if (!activeParent) return
                        resetAddCategoryForm(activeParent.id)
                        setShowAddCategoryModal(true)
                      }}
                    >
                      <PlusIcon />
                    </button>
                  </div>
                  <div className="cat-column-list">
                    {!activeGroup || activeGroup.children.length === 0 ? (
                      <p className="helper">尚無細項，點表頭 + 新增。</p>
                    ) : (
                      activeGroup.children.map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          className={`cat-row ${cat.isArchived ? 'archived' : ''}`}
                          onClick={() => openCategoryDetail(cat.id)}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: '4px', width: '100%' }}>
                            <span>
                              {cat.name}
                              {cat.isArchived ? ' (封存)' : ''}
                            </span>
                            {renderCategoryOrderButtons(cat)}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )
          })()}
        </section>
      )}

      {showAddAccountModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
        >
          <form className="sheet-modal" onSubmit={handleAddAccount}>
            <div className="sheet-header">
              <h2 className="card-title">{accKind === 'physical' ? '新增實體帳戶' : '新增虛擬帳戶'}</h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() =>
                  confirmDiscardAndClose('新增帳戶', () => {
                    resetAddAccountForm()
                    setShowAddAccountModal(false)
                  }, addAccountFormValue() !== addAccountSnapshotRef.current)
                }
              >
                ✕
              </button>
            </div>
            <div className="segmented segmented-2">
              <button
                type="button"
                className={accKind === 'physical' ? 'active income' : ''}
                onClick={() => setAccKind('physical')}
              >
                實體帳戶
              </button>
              <button
                type="button"
                className={accKind === 'virtual' ? 'active transfer' : ''}
                onClick={() => setAccKind('virtual')}
              >
                虛擬帳戶
              </button>
            </div>
            <div className="segmented segmented-2">
              <button
                type="button"
                className={accType === 'asset' ? 'active income' : ''}
                onClick={() => setAccType('asset')}
              >
                資產
              </button>
              <button
                type="button"
                className={accType === 'liability' ? 'active expense' : ''}
                onClick={() => setAccType('liability')}
              >
                負債
              </button>
            </div>
            {accKind === 'virtual' && (
              <p className="helper">
                虛擬帳戶與實體帳戶無從屬關係，記帳時以標籤方式配對統計；虛擬帳戶分資產/負債，不能橫跨正負項，記帳時只會列出與實體帳戶同正負項的虛擬帳戶。起始金額固定為零，幣別繼承該筆交易的實體帳戶。
              </p>
            )}
            <div className="field">
              <label htmlFor="acc-name">{accKind === 'physical' ? '實體帳戶' : '虛擬帳戶'}</label>
              <input
                id="acc-name"
                className="input"
                type="text"
                placeholder={accKind === 'physical' ? '例如：台新 Richart' : '例如：緊急預備'}
                value={accName}
                onChange={(e) => setAccName(e.target.value)}
                required
              />
            </div>
            {accKind === 'physical' && (
              <>
                <div className="field">
                  <label htmlFor="acc-currency">幣別</label>
                  <select
                    id="acc-currency"
                    className="select"
                    value={accCurrency}
                    onChange={(e) => setAccCurrency(e.target.value)}
                  >
                    {CURRENCY_OPTIONS.map((cur) => (
                      <option key={cur} value={cur}>
                        {cur}（{CURRENCY_COUNTRY_LABELS[cur] || cur}）
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="acc-balance">起始金額</label>
                  <input
                    id="acc-balance"
                    className="input"
                    type="number"
                    step="any"
                    value={accInitialBalance}
                    onChange={(e) => setAccInitialBalance(e.target.value)}
                  />
                </div>
              </>
            )}
            <div className="field">
              <label htmlFor="acc-note">備註（選填）</label>
              <textarea
                id="acc-note"
                className="input note-textarea"
                rows={5}
                placeholder="例如：卡號末四碼"
                value={accNote}
                onChange={(e) => setAccNote(e.target.value)}
              ></textarea>
            </div>
            <div className="row-2">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() =>
                  confirmDiscardAndClose('新增帳戶', () => {
                    resetAddAccountForm()
                    setShowAddAccountModal(false)
                  }, addAccountFormValue() !== addAccountSnapshotRef.current)
                }
              >
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                新增帳戶
              </button>
            </div>
          </form>
        </div>
      )}

      {showAddCategoryModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
        >
          <form className="sheet-modal" onSubmit={handleAddCategory}>
            <div className="sheet-header">
              <h2 className="card-title">{newCatParentId ? '新增子分類' : '新增母分類'}</h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() =>
                  confirmDiscardAndClose('新增分類', () => {
                    resetAddCategoryForm('')
                    setShowAddCategoryModal(false)
                  }, addCategoryFormValue() !== addCategorySnapshotRef.current)
                }
              >
                ✕
              </button>
            </div>
            <div className="segmented segmented-2">
              <button
                type="button"
                className={catManageType === 'expense' ? 'active expense' : ''}
                onClick={() => {
                  setCatManageType('expense')
                  setNewCatParentId('')
                }}
              >
                支出
              </button>
              <button
                type="button"
                className={catManageType === 'income' ? 'active income' : ''}
                onClick={() => {
                  setCatManageType('income')
                  setNewCatParentId('')
                }}
              >
                收入
              </button>
            </div>
            <div className="field">
              <label htmlFor="cat-parent">上層母分類（不選則建立母分類，母分類不可被選擇記帳）</label>
              <select
                id="cat-parent"
                className="select"
                value={newCatParentId}
                onChange={(e) => setNewCatParentId(e.target.value)}
              >
                <option value="">無（建立為母分類）</option>
                {parentCategoriesForManage.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="cat-name-input">分類名稱</label>
              <input
                id="cat-name-input"
                className="input"
                type="text"
                maxLength={24}
                placeholder={`輸入新的${TX_TYPE_LABELS[catManageType]}${newCatParentId ? '子分類' : '分類'}名稱`}
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                required
              />
            </div>
            <div className="row-2">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() =>
                  confirmDiscardAndClose('新增分類', () => {
                    resetAddCategoryForm('')
                    setShowAddCategoryModal(false)
                  }, addCategoryFormValue() !== addCategorySnapshotRef.current)
                }
              >
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                新增分類
              </button>
            </div>
          </form>
        </div>
      )}

      {selectedAccountDetails && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
        >
          <div className="sheet-modal detail-sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">
                  {accountNameMap.get(selectedAccountDetails.account.id) || selectedAccountDetails.account.name}{selectedAccountDetails.account.kind === 'physical' ? ` ${selectedAccountDetails.account.currency}` : ''} ({selectedAccountDetails.items.length})
                </h2>
              <div className="sheet-header-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title="編輯帳戶名稱與備註"
                  aria-label="編輯帳戶名稱與備註"
                  disabled={busy}
                  onClick={() => {
                    setEditingAccId(selectedAccountDetails.account.id)
                    setEditingAccName(selectedAccountDetails.account.name)
                    setEditingAccNote(selectedAccountDetails.account.note || '')
                    setEditingAccInitial(String(selectedAccountDetails.account.initialBalance ?? 0))
                  }}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title={selectedAccountDetails.account.isArchived ? '啟用帳戶' : '封存帳戶'}
                  aria-label={selectedAccountDetails.account.isArchived ? '啟用帳戶' : '封存帳戶'}
                  disabled={busy}
                  onClick={() =>
                    askConfirm(
                      selectedAccountDetails.account.isArchived ? '啟用帳戶？' : '封存帳戶？',
                      selectedAccountDetails.account.isArchived
                        ? `確定要啟用帳戶「${selectedAccountDetails.account.name}」嗎？`
                        : `確定要封存帳戶「${selectedAccountDetails.account.name}」嗎？封存後記帳選單將不再顯示此帳戶，既有紀錄保留。`,
                      selectedAccountDetails.account.isArchived ? '確定啟用' : '確定封存',
                      () => void handleToggleArchiveAccount(selectedAccountDetails.account),
                    )
                  }
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="2" y="4" width="20" height="5" rx="2" />
                    <path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9" />
                    <path d="M10 13h4" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="sheet-close-btn"
                  aria-label="關閉"
                  onClick={() => {
                    setDetailAccountId('')
                    setEditingAccId(null)
                  }}
                >
                  ✕
                </button>
              </div>
            </div>

            {editingAccId === selectedAccountDetails.account.id && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div className="field">
                  <label htmlFor="edit-acc-name">帳戶名稱</label>
                  <input
                    id="edit-acc-name"
                    className="input"
                    type="text"
                    maxLength={32}
                    value={editingAccName}
                    onChange={(e) => setEditingAccName(e.target.value)}
                  />
                </div>
                {selectedAccountDetails.account.kind === 'physical' && (
                  <div className="field">
                    <label htmlFor="edit-acc-initial">起始金額</label>
                    <input
                      id="edit-acc-initial"
                      className="input"
                      type="number"
                      inputMode="decimal"
                      step="any"
                      value={editingAccInitial}
                      onChange={(e) => setEditingAccInitial(e.target.value)}
                    />
                  </div>
                )}
                <div className="field">
                  <label htmlFor="edit-acc-note">備註</label>
                  <textarea
                    id="edit-acc-note"
                    className="input note-textarea"
                    rows={5}
                    placeholder="例如：卡號末四碼"
                    value={editingAccNote}
                    onChange={(e) => setEditingAccNote(e.target.value)}
                  ></textarea>
                </div>
                <p className="helper">
                  {selectedAccountDetails.account.kind === 'virtual'
                    ? '虛擬帳戶 · 與實體帳戶無從屬關係，依交易標籤統計 · 幣別繼承各筆交易的實體帳戶 · 起始金額固定為零'
                    : `實體帳戶 · 幣別：${selectedAccountDetails.account.currency || 'TWD'} · 起始金額可於上方欄位修改，修改後餘額與分帳同步重算`}
                </p>
                <div className="row-2">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() =>
                      confirmDiscardAndClose('編輯帳戶', () => setEditingAccId(null), editingAccName !== selectedAccountDetails.account.name || editingAccNote !== (selectedAccountDetails.account.note || '') || (selectedAccountDetails.account.kind === 'physical' && Number(editingAccInitial) !== selectedAccountDetails.account.initialBalance))
                    }
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => handleSaveRenameAccount(selectedAccountDetails.account)}
                  >
                    儲存
                  </button>
                </div>
              </div>
            )}

            <div className="date-range-row">
              <input
                type="date"
                className="range-input"
                aria-label="區間起始日期"
                value={accDetailRangeStart}
                max={accDetailRangeEnd || undefined}
                onChange={(e) => setAccDetailRangeStart(e.target.value)}
              />
              <span className="date-range-sep">~</span>
              <input
                type="date"
                className="range-input"
                aria-label="區間結束日期"
                value={accDetailRangeEnd}
                min={accDetailRangeStart || undefined}
                onChange={(e) => setAccDetailRangeEnd(e.target.value)}
              />
            </div>

            <div className="detail-subtitle detail-subtitle-compact">
              {selectedAccountDetails.account.kind === 'physical'
                ? (() => {
                    const acc = selectedAccountDetails.account
                    const recon = aggregates.reconciliation.get(acc.id)
                    const actual = recon?.actual ?? accountBalances.get(acc.id) ?? 0
                    const allocated = recon?.allocatedTotal ?? actual
                    return (
                      <>
                        <span className="subtitle-badge">實際 <strong>{formatMoney(signedBalance(acc, actual), acc.currency)}</strong></span>
                        <span className="subtitle-badge">分帳 <strong>{formatMoney(signedBalance(acc, allocated), acc.currency)}</strong> = {formatMoney(signedBalance(acc, recon?.split ?? 0), acc.currency)} + {formatMoney(signedBalance(acc, recon?.virtualTotal ?? 0), acc.currency)}</span>
                        {acc.currency !== 'TWD' && (
                          <span className="subtitle-badge">
                            成本{' '}
                            <strong>
                              {formatMoney(
                                transactions.reduce((sum, tx) => {
                                  if (tx.type !== 'transfer') return sum
                                  if (tx.toAccountId === acc.id && (tx.currency || 'TWD') === 'TWD')
                                    return sum + tx.amount
                                  if (
                                    tx.accountId === acc.id &&
                                    accountsById.get(tx.toAccountId || '')?.currency === 'TWD'
                                  )
                                    return sum - tx.amount * (tx.exchangeRate && tx.exchangeRate > 0 ? tx.exchangeRate : 1)
                                  return sum
                                }, 0),
                                'TWD',
                              )}
                            </strong>
                          </span>
                        )}
                      </>
                    )
                  })()
                : (() => {
                    const acc = selectedAccountDetails.account
                    const byCurrency = new Map<string, number>()
                    for (const pair of aggregates.pairTotals) {
                      if (pair.virtualId !== acc.id) continue
                      byCurrency.set(pair.currency, (byCurrency.get(pair.currency) ?? 0) + pair.balance)
                    }
                    const entries = Array.from(byCurrency.entries())
                      .filter(([, bal]) => Math.abs(bal) > 0.005)
                      .sort(([a], [b]) => (a === 'TWD' ? -1 : b === 'TWD' ? 1 : a.localeCompare(b)))
                    if (entries.length === 0) {
                      return (
                        <span className="subtitle-badge">
                          餘額 <strong>{formatMoney(0, 'TWD')}</strong>
                        </span>
                      )
                    }
                    return (
                      <>
                        {entries.map(([cur, bal]) => (
                          <span key={cur} className="subtitle-badge">
                            餘額 {cur}{' '}
                            <strong>{formatMoney(signedBalance(acc, bal), cur)}</strong>
                          </span>
                        ))}
                      </>
                    )
                  })()}
              {selectedAccountDetails.account.note && (
                <>
                  <span className="subtitle-badge">備註：{selectedAccountDetails.account.note}</span>
                </>
              )}
            </div>
            <div style={{ textAlign: 'right', fontSize: '0.85rem', color: '#94a3b8', margin: '0 0 0.5px', lineHeight: 1.2 }}>
              小計:{' '}
              {selectedAccountDetails.periodNetByCurrency.size === 0
                ? formatMoney(0, selectedAccountDetails.account.currency || 'TWD')
                : Array.from(selectedAccountDetails.periodNetByCurrency.entries())
                    .sort(([a], [b]) => (a === 'TWD' ? -1 : b === 'TWD' ? 1 : a.localeCompare(b)))
                    .map(([cur, net]) => `${cur} ${formatMoney(net, cur)}`)
                    .join(' · ')}
            </div>
            <div className="detail-tx-scroll">
              {selectedAccountDetails.items.length === 0 ? (
                <p className="helper">此區間沒有交易紀錄。</p>
              ) : (
                <div className="tx-list">
                  {selectedAccountDetails.items.map((tx) => {
                    const detailAcc = selectedAccountDetails.account
                    const inDetailScope = (physicalId: string, virtualId?: string) =>
                      detailAcc.kind === 'virtual' ? virtualId === detailAcc.id : physicalId === detailAcc.id
                    const isIncomingTransfer =
                      tx.type === 'transfer' &&
                      Boolean(
                        tx.toAccountId &&
                          inDetailScope(tx.toAccountId, tx.toVirtualAccountId),
                      ) &&
                      !inDetailScope(tx.accountId, tx.virtualAccountId)
                    // 同一實體帳戶內分帳到虛擬帳戶／虛擬帳戶回到實體：+藍色
                    const isInternalPhysicalTransfer =
                      tx.type === 'transfer' &&
                      detailAcc.kind === 'physical' &&
                      tx.accountId === detailAcc.id &&
                      tx.toAccountId === detailAcc.id
                    const amountSign =
                      tx.type === 'income' || isIncomingTransfer || isInternalPhysicalTransfer
                        ? '+'
                        : '-'
                    const amountClass = isInternalPhysicalTransfer
                      ? 'transfer'
                      : tx.type === 'income' || isIncomingTransfer
                        ? 'income'
                        : 'expense'
                    const accountLabel = txAccountLabel(tx)

                    return (
                      <div
                        key={tx.id}
                        className="tx-item tx-item-clickable"
                        onClick={() => openEditTransactionModal(tx)}
                      >
                        <div className="tx-left">
                          <div className="tx-title">
                            <span>{tx.category}</span>
                            <span className="tx-account-tag">({accountLabel})</span>
                            {!tx.synced && <span className="badge pending">待同步</span>}
                          </div>
                          {tx.note && <div className="tx-meta">{tx.note}</div>}
                          {tx.type === 'transfer' && (
                            <div className="tx-meta">
                              匯率 1 {txCurrency(tx, accountsById)} ={' '}
                              {tx.exchangeRate && tx.exchangeRate > 0 ? tx.exchangeRate : 1}{' '}
                              {tx.toCurrency ||
                                accountsById.get(tx.toAccountId || '')?.currency ||
                                ''}
                            </div>
                          )}
                        </div>
                        <div className="tx-right">
                          <span className={`tx-amount ${amountClass}`}>
                            {amountSign}
                            {isIncomingTransfer
                              ? formatMoney(
                                  txToAmount(tx),
                                  tx.toCurrency ||
                                    accountsById.get(tx.toAccountId || '')?.currency,
                                )
                              : formatMoney(tx.amount, txCurrency(tx, accountsById))}
                          </span>
                          <span className="tx-date-sub">{tx.date}</span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {selectedCategoryDetails && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
        >
          <div className="sheet-modal detail-sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span
                  style={{ display: 'inline-flex' }}
                  title={
                    selectedCategoryDetails.category.parentId
                      ? `主分類：${categoriesList.find((c) => c.id === selectedCategoryDetails.category.parentId)?.name || ''}`
                      : '主分類'
                  }
                >
                  {selectedCategoryDetails.category.parentId ? <TagIcon /> : <FolderIcon />}
                </span>
                {selectedCategoryDetails.category.name} ({selectedCategoryDetails.items.length})
              </h2>
              <div className="sheet-header-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title="修改分類名稱"
                  aria-label="修改分類名稱"
                  disabled={busy}
                  onClick={() => {
                    setEditingCatId(selectedCategoryDetails.category.id)
                    setEditingCatName(selectedCategoryDetails.category.name)
                  }}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title={selectedCategoryDetails.category.isArchived ? '啟用分類' : '封存分類'}
                  aria-label={selectedCategoryDetails.category.isArchived ? '啟用分類' : '封存分類'}
                  disabled={busy}
                  onClick={() =>
                    askConfirm(
                      selectedCategoryDetails.category.isArchived ? '啟用分類？' : '封存分類？',
                      selectedCategoryDetails.category.isArchived
                        ? `確定要啟用分類「${selectedCategoryDetails.category.name}」嗎？`
                        : `確定要封存分類「${selectedCategoryDetails.category.name}」嗎？封存後記帳選單將不再顯示此分類，既有紀錄保留。`,
                      selectedCategoryDetails.category.isArchived ? '確定啟用' : '確定封存',
                      () => void handleToggleArchiveCategory(selectedCategoryDetails.category),
                    )
                  }
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="2" y="4" width="20" height="5" rx="2" />
                    <path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9" />
                    <path d="M10 13h4" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="sheet-close-btn"
                  aria-label="關閉"
                  onClick={() => {
                    setDetailCategoryId('')
                    setEditingCatId(null)
                  }}
                >
                  ✕
                </button>
              </div>
            </div>

            {editingCatId === selectedCategoryDetails.category.id && (
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <input
                  className="input"
                  type="text"
                  maxLength={24}
                  value={editingCatName}
                  onChange={(e) => setEditingCatName(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => handleSaveRenameCategory(selectedCategoryDetails.category)}
                >
                  儲存
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() =>
                    confirmDiscardAndClose('編輯分類', () => setEditingCatId(null), editingCatName !== selectedCategoryDetails.category.name)
                  }
                >
                  取消
                </button>
              </div>
            )}

            <div className="date-range-row">
              <input
                type="date"
                className="range-input"
                aria-label="區間起始日期"
                value={catDetailRangeStart}
                max={catDetailRangeEnd || undefined}
                onChange={(e) => setCatDetailRangeStart(e.target.value)}
              />
              <span className="date-range-sep">~</span>
              <input
                type="date"
                className="range-input"
                aria-label="區間結束日期"
                value={catDetailRangeEnd}
                min={catDetailRangeStart || undefined}
                onChange={(e) => setCatDetailRangeEnd(e.target.value)}
              />
            </div>

            <div className="detail-subtitle" style={{ justifyContent: 'flex-end' }}>
              <span>小計:</span>
              {selectedCategoryDetails.totalsByCurrency.size === 0 ? (
                <span className="subtitle-badge"><strong>$0</strong></span>
              ) : (
                Array.from(selectedCategoryDetails.totalsByCurrency.entries())
                  .sort(([a], [b]) => (a === 'TWD' ? -1 : b === 'TWD' ? 1 : a.localeCompare(b)))
                  .map(([cur, amt]) => (
                    <span key={cur} className="subtitle-badge">
                      {cur} <strong>{formatMoney(amt, cur)}</strong>
                    </span>
                  ))
              )}
            </div>
            <div className="detail-tx-scroll">
              {selectedCategoryDetails.items.length === 0 ? (
                <p className="helper">此區間沒有交易紀錄。</p>
              ) : (
                Array.from(
                  selectedCategoryDetails.items.reduce((groups, tx) => {
                    const cur = txCurrency(tx, accountsById)
                    const list = groups.get(cur) || []
                    list.push(tx)
                    groups.set(cur, list)
                    return groups
                  }, new Map<string, typeof selectedCategoryDetails.items>()),
                )
                  .sort(([a], [b]) => (a === 'TWD' ? -1 : b === 'TWD' ? 1 : a.localeCompare(b)))
                  .map(([currency, groupItems]) => (
                    <div key={currency} style={{ marginBottom: '12px' }}>
                      {selectedCategoryDetails.totalsByCurrency.size > 1 && (
                        <p className="helper" style={{ fontWeight: 600 }}>
                          小計:{' '}
                          {formatMoney(
                            selectedCategoryDetails.totalsByCurrency.get(currency) || 0,
                            currency,
                          )}{' '}
                          ({currency})
                        </p>
                      )}
                      <div className="tx-list">
                        {groupItems.map((tx) => {
                          const accountLabel = txAccountLabel(tx)
                          return (
                            <div
                              key={tx.id}
                              className="tx-item tx-item-clickable"
                              onClick={() => openEditTransactionModal(tx)}
                            >
                              <div className="tx-left">
                                <div className="tx-title">
                                  <span>{tx.category}</span>
                                  <span className="tx-account-tag">({accountLabel})</span>
                                  {!tx.synced && <span className="badge pending">待同步</span>}
                                </div>
                                {tx.note && <div className="tx-meta">{tx.note}</div>}
                              </div>
                              <div className="tx-right">
                                <span className={`tx-amount ${tx.type}`}>
                                  {tx.type === 'expense' ? '-' : tx.type === 'income' ? '+' : '⇄ '}
                                  {formatMoney(tx.amount, txCurrency(tx, accountsById))}
                                </span>
                                <span className="tx-date-sub">{tx.date}</span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  ))
              )}
            </div>
          </div>
        </div>
      )}

      {editingTx && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
        >
          <form className="sheet-modal" onSubmit={handleSaveEditedTransaction}>
            <div className="sheet-header">
              <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                編輯{TX_TYPE_LABELS[editingTx.type]}紀錄
                {config.familyEnabled && config.familyMemberId && editingTx.type !== 'transfer' && !editingTx.id.startsWith('FAMILYREQ::') && (
                  <button
                    type="button"
                    className="icon-btn"
                    title={
                      familyRequests.some(
                        (r) =>
                          r.sourceTxId === editingTx.id &&
                          r.senderId === config.familyMemberId &&
                          (r.status === 'pending' ||
                            r.status === 'processing' ||
                            r.status === 'accepted'),
                      )
                        ? '這筆紀錄已發出通知，不得重複發送'
                        : '通知家人記帳（帶入此筆內容）'
                    }
                    aria-label="通知家人記帳（帶入此筆內容）"
                    disabled={
                      busy ||
                      familyRequests.some(
                        (r) =>
                          r.sourceTxId === editingTx.id &&
                          r.senderId === config.familyMemberId &&
                          (r.status === 'pending' ||
                            r.status === 'processing' ||
                            r.status === 'accepted'),
                      )
                    }
                    onClick={() =>
                      openFamilySend({
                        type: editingTx.type === 'income' ? 'income' : 'expense',
                        amount: Number(editTxAmount) || editingTx.amount,
                        date: editTxDate || editingTx.date,
                        note: editTxNote.trim() || editingTx.note,
                        sourceTxId: editingTx.id,
                      })
                    }
                  >
                    <BellPlusIcon size={18} />
                  </button>
                )}
              </h2>
              <div className="sheet-header-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title="複製此筆快速記帳"
                  aria-label="複製此筆快速記帳"
                  disabled={busy}
                  onClick={() => handleCopyTransaction(editingTx)}
                  style={editingTx.id.startsWith('CLOUDINV::') || editingTx.id.startsWith('FAMILYREQ::') ? { display: 'none' } : undefined}
                >
                  <CopyIcon />
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn-danger"
                  title="刪除此筆"
                  aria-label="刪除此筆"
                  disabled={busy}
                  onClick={() => handleDeleteTransaction(editingTx)}
                  style={editingTx.id.startsWith('CLOUDINV::') || editingTx.id.startsWith('FAMILYREQ::') ? { display: 'none' } : undefined}
                >
                  <TrashIcon />
                </button>
                <button
                  type="button"
                  className="sheet-close-btn"
                  aria-label="關閉"
                  onClick={() =>
                    confirmDiscardAndClose('編輯紀錄', () => setEditingTx(null), editTxFormValue() !== editTxSnapshotRef.current)
                  }
                >
                  ✕
                </button>
              </div>
            </div>
            <div className="row-2">
              <div className="field">
                <label htmlFor="edit-tx-amount">
                  金額 ({accountsById.get(editTxAccountId)?.currency || editingTx.currency || 'TWD'})
                </label>
                <input
                  id="edit-tx-amount"
                  className="input"
                  type="text"
                  readOnly
                  placeholder="點擊開啟計算機"
                  value={editTxAmount}
                  onClick={(e) => {
                    e.currentTarget.blur()
                    setCalcTarget('edit')
                  }}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="edit-tx-date">日期</label>
                <input
                  id="edit-tx-date"
                  className="input"
                  type="date"
                  value={editTxDate}
                  onChange={(e) => setEditTxDate(e.target.value)}
                  required
                />
              </div>
            </div>
            {editingTx.type !== 'transfer' && (
              <div className="field">
                <label htmlFor="edit-tx-category">分類</label>
                <select
                  id="edit-tx-category"
                  className="select"
                  value={editTxCategory}
                  onChange={(e) => setEditTxCategory(e.target.value)}
                >
                  {groupCategoriesByParent(categoriesList, editingTx.type).map((group) => (
                    <optgroup
                      key={group.parent?.id || '__orphan__'}
                      label={group.parent ? group.parent.name : '未分組'}
                    >
                      {group.children.map((c) => (
                        <option key={c.id} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                  {!selectableCategories(categoriesList, editingTx.type).some(
                    (c) => c.name === editTxCategory,
                  ) && (
                    <option value={editTxCategory}>{editTxCategory}</option>
                  )}
                </select>
              </div>
            )}
            <div className="row-2">
              <div className="field">
                <label htmlFor="edit-tx-account">{editingTx.type === 'transfer' ? '轉出實體帳戶' : '實體帳戶'}</label>
                <select id="edit-tx-account" className="select" value={editTxAccountId} onChange={(e) => { setEditTxAccountId(e.target.value); setEditTxVirtualAccountId(clearMismatchedVirtual(e.target.value, editTxVirtualAccountId)) }}>
                  {!physicalAccounts.some((a) => a.id === editTxAccountId) && accountsById.get(editTxAccountId) && (
                    <option value={editTxAccountId}>{accountsById.get(editTxAccountId)!.name}（已封存）</option>
                  )}
                  {physicalAccounts.map((acc) => (<option key={acc.id} value={acc.id}>{acc.name}</option>))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="edit-tx-virtual-account">{editingTx.type === 'transfer' ? '轉出虛擬帳戶' : '虛擬帳戶'}</label>
                <select id="edit-tx-virtual-account" className="select" value={editTxVirtualAccountId} onChange={(e) => setEditTxVirtualAccountId(e.target.value)}>
                  <option value="">無</option>
                  {editTxVirtualAccountId && !virtualAccountsOf(editTxAccountId).some((a) => a.id === editTxVirtualAccountId) && accountsById.get(editTxVirtualAccountId) && (
                    <option value={editTxVirtualAccountId}>{accountsById.get(editTxVirtualAccountId)!.name}（已封存）</option>
                  )}
                  {virtualAccountsOf(editTxAccountId).map((acc) => (<option key={acc.id} value={acc.id}>{acc.name}</option>))}
                </select>
              </div>
            </div>
            {editingTx.type === 'transfer' && (
              <div className="row-2">
                <div className="field">
                  <label htmlFor="edit-tx-to-account">轉入實體帳戶</label>
                  <select id="edit-tx-to-account" className="select" value={editTxToAccountId} onChange={(e) => { setEditTxToAccountId(e.target.value); setEditTxToVirtualAccountId(clearMismatchedVirtual(e.target.value, editTxToVirtualAccountId)) }}>
                    {!physicalAccounts.some((a) => a.id === editTxToAccountId) && accountsById.get(editTxToAccountId) && (
                      <option value={editTxToAccountId}>{accountsById.get(editTxToAccountId)!.name}（已封存）</option>
                    )}
                    {physicalAccounts.map((acc) => (<option key={acc.id} value={acc.id}>{acc.name}</option>))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="edit-tx-to-virtual-account">轉入虛擬帳戶</label>
                  <select id="edit-tx-to-virtual-account" className="select" value={editTxToVirtualAccountId} onChange={(e) => setEditTxToVirtualAccountId(e.target.value)}>
                    <option value="">無</option>
                    {editTxToVirtualAccountId && !virtualAccountsOf(editTxToAccountId).some((a) => a.id === editTxToVirtualAccountId) && accountsById.get(editTxToVirtualAccountId) && (
                      <option value={editTxToVirtualAccountId}>{accountsById.get(editTxToVirtualAccountId)!.name}（已封存）</option>
                    )}
                    {virtualAccountsOf(editTxToAccountId).map((acc) => (<option key={acc.id} value={acc.id}>{acc.name}</option>))}
                  </select>
                </div>
              </div>
            )}
            {editingTx.type === 'transfer' && (
              <div className="field">
                <label htmlFor="edit-tx-rate">
                  匯率：{(Number(editTxAmount) || 0).toLocaleString()}{' '}
                  {accountsById.get(editTxAccountId)?.currency || 'TWD'} ={' '}
                  {(
                    Math.round(
                      (Number(editTxAmount) || 0) * (Number(editTxExchangeRate) || 0) * 100,
                    ) / 100
                  ).toLocaleString()}{' '}
                  {accountsById.get(editTxToAccountId)?.currency || ''}
                </label>
                <input
                  id="edit-tx-rate"
                  className="input"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  disabled={isSameCurrencyTransfer(editTxAccountId, editTxToAccountId)}
                  value={isSameCurrencyTransfer(editTxAccountId, editTxToAccountId) ? '1' : editTxExchangeRate}
                  onChange={(e) => setEditTxExchangeRate(e.target.value)}
                />
              </div>
            )}
            {editingTx.type === 'transfer' && (
              <div className="field">
                <label htmlFor="edit-tx-fee">手續費（0 = 刪除手續費紀錄）</label>
                <input
                  id="edit-tx-fee"
                  className="input"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  placeholder="0"
                  value={editTxFee}
                  onChange={(e) => setEditTxFee(e.target.value)}
                />
              </div>
            )}
            <div className="field">
              <label htmlFor="edit-tx-note">備註（選填）</label>
              <textarea
                id="edit-tx-note"
                className="input note-textarea"
                rows={5}
                value={editTxNote}
                onChange={(e) => setEditTxNote(e.target.value)}
              ></textarea>
            </div>
            {editingTx.id.startsWith('FAMILYREQ::') &&
              familyRequests.find((r) => r.requestId === editingTx.relatedId)?.status ===
                'rejected' && (
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busy}
                  onClick={() => {
                    const req = familyRequests.find((r) => r.requestId === editingTx.relatedId)
                    if (req) {
                      askConfirm(
                        '刪除通知？',
                        '確定要刪除這筆已被拒絕的通知嗎？刪除後不再顯示。',
                        '確定刪除',
                        () => void handleDeleteRejectedFamilyRequest(req),
                      )
                    }
                  }}
                >
                  刪除這筆通知
                </button>
              )}
            {editingTx.id.startsWith('FAMILYREQ::') &&
              familyRequests.find((r) => r.requestId === editingTx.relatedId)?.senderId !==
                config.familyMemberId &&
              familyRequests.find((r) => r.requestId === editingTx.relatedId)?.status !==
                'rejected' && (
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() => {
                  const req = familyRequests.find(
                    (r) => r.requestId === editingTx.id.slice('FAMILYREQ::'.length),
                  )
                  if (req) {
                    askConfirm(
                      '拒絕家庭通知？',
                      `確定要拒絕 ${req.senderName} 的通知嗎？拒絕後發出人會看到已拒絕。`,
                      '確定拒絕',
                      () => void handleRejectFamilyRequest(req),
                    )
                  }
                }}
              >
                拒絕這筆通知
              </button>
            )}
            <div className="row-2">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() =>
                  confirmDiscardAndClose('編輯紀錄', () => setEditingTx(null), editTxFormValue() !== editTxSnapshotRef.current)
                }
              >
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? '儲存中...' : '確定'}
              </button>
            </div>
          </form>
        </div>
      )}

      {tab === 'list' && config.familyEnabled && config.familyMemberId && (
        <button
          type="button"
          className="fab-add-btn fab-family-btn"
          aria-label="通知家人記帳"
          title="通知家人記帳"
          onClick={() => openFamilySend()}
        >
          <BellPlusIcon size={24} />
        </button>
      )}

      {tab === 'list' && (
        <button
          type="button"
          className="fab-add-btn"
          aria-label="新增記帳"
          onClick={() => {
            resetAddTxForm()
            setDate(listFilterDate || getTodayDateString())
            setShowAddTxModal(true)
          }}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      )}

      {showAddTxModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
        >
          <form className="sheet-modal" onSubmit={handleAddTransaction}>
            <div className="sheet-header">
              <h2 className="card-title">新增記帳</h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() =>
                  confirmDiscardAndClose('新增記帳', () => {
                    resetAddTxForm()
                    setShowAddTxModal(false)
                  }, addTxFormValue() !== addTxSnapshotRef.current)
                }
              >
                ✕
              </button>
            </div>
            <div className="segmented">
              <button
                type="button"
                className={txType === 'expense' ? 'active expense' : ''}
                onClick={() => handleTypeChange('expense')}
              >
                支出
              </button>
              <button
                type="button"
                className={txType === 'income' ? 'active income' : ''}
                onClick={() => handleTypeChange('income')}
              >
                收入
              </button>
              <button
                type="button"
                className={txType === 'transfer' ? 'active transfer' : ''}
                onClick={() => handleTypeChange('transfer')}
              >
                轉帳
              </button>
            </div>

            <div className="field">
              <label htmlFor="amount">
                金額 ({accountsById.get(accountId)?.currency || 'TWD'})
              </label>
              <input
                id="amount"
                className="input"
                type="text"
                readOnly
                placeholder="點擊輸入金額（支援加減乘除）"
                value={amountInput}
                onClick={(e) => {
                  e.currentTarget.blur()
                  setCalcTarget('add')
                }}
                required
              />
            </div>

            {txType !== 'transfer' && (
              <div className="field">
                <label>分類</label>
                <button
                  type="button"
                  className="picker-trigger"
                  onClick={() => {
                    setPickerSearch('')
                    setPickerSearch(''); setPickerMode('category')
                  }}
                >
                  <span>
                    {orderedActiveCategories.length === 0
                      ? '目前無可用子分類（請到分類頁在母分類底下建立）'
                      : categoryDisplayMap.get(`${txType}::${category}`) || category || '請選擇分類'}
                  </span>
                  <span className="picker-trigger-arrow" aria-hidden="true">
                    ›
                  </span>
                </button>
              </div>
            )}

            <div className="row-2">
              <div className="field">
                <label>{txType === 'transfer' ? '轉出實體帳戶' : '實體帳戶'}</label>
                <button
                  type="button"
                  className="picker-trigger"
                  onClick={() => { setPickerSearch(''); setPickerMode('account') }}
                >
                  <span>{accountNameMap.get(accountId) || '請選擇實體帳戶'}</span>
                  <span className="picker-trigger-arrow" aria-hidden="true">›</span>
                </button>
              </div>
              <div className="field">
                <label>{txType === 'transfer' ? '轉出虛擬帳戶' : '虛擬帳戶'}</label>
                <button
                  type="button"
                  className="picker-trigger"
                  onClick={() => { setPickerSearch(''); setPickerMode('virtualAccount') }}
                >
                  <span>{virtualAccountId ? accountNameMap.get(virtualAccountId) : '無'}</span>
                  <span className="picker-trigger-arrow" aria-hidden="true">›</span>
                </button>
              </div>
            </div>
            {txType === 'transfer' ? (
              <div className="row-2">
                <div className="field">
                  <label>轉入實體帳戶</label>
                  <button
                    type="button"
                    className="picker-trigger"
                    onClick={() => { setPickerSearch(''); setPickerMode('toAccount') }}
                  >
                    <span>{accountNameMap.get(toAccountId) || '請選擇轉入實體帳戶'}</span>
                    <span className="picker-trigger-arrow" aria-hidden="true">›</span>
                  </button>
                </div>
                <div className="field">
                  <label>轉入虛擬帳戶</label>
                  <button
                    type="button"
                    className="picker-trigger"
                    onClick={() => { setPickerSearch(''); setPickerMode('toVirtualAccount') }}
                  >
                    <span>{toVirtualAccountId ? accountNameMap.get(toVirtualAccountId) : '無'}</span>
                    <span className="picker-trigger-arrow" aria-hidden="true">›</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="field">
                <label htmlFor="date">日期</label>
                <input
                  id="date"
                  className="input"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                />
              </div>
            )}

            {txType === 'transfer' && (
              <div className="row-2">
                <div className="field">
                  <label htmlFor="date">日期</label>
                  <input
                    id="date"
                    className="input"
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="transfer-fee">
                    手續費（{accountsById.get(accountId)?.currency || 'TWD'}，選填）
                  </label>
                  <input
                    id="transfer-fee"
                    className="input"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    placeholder="0"
                    value={feeInput}
                    onChange={(e) => setFeeInput(e.target.value)}
                  />
                </div>
              </div>
            )}

            {txType === 'transfer' && (
              <div className="field">
                <label htmlFor="transfer-rate">
                  匯率：{(Number(amountInput) || 0).toLocaleString()}{' '}
                  {accountsById.get(accountId)?.currency || 'TWD'} ={' '}
                  {(
                    Math.round(
                      (Number(amountInput) || 0) * (Number(exchangeRateInput) || 0) * 100,
                    ) / 100
                  ).toLocaleString()}{' '}
                  {accountsById.get(toAccountId)?.currency || ''}
                </label>
                <input
                  id="transfer-rate"
                  className="input"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  placeholder="1"
                  disabled={isSameCurrencyTransfer(accountId, toAccountId)}
                  value={isSameCurrencyTransfer(accountId, toAccountId) ? '1' : exchangeRateInput}
                  onChange={(e) => setExchangeRateInput(e.target.value)}
                />
              </div>
            )}

            <div className="field">
              <label htmlFor="note">備註（選填）</label>
              <textarea
                id="note"
                className="input note-textarea"
                rows={5}
                placeholder="例如：午餐便當"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              ></textarea>
            </div>

            <div className="row-2">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() =>
                  confirmDiscardAndClose('新增記帳', () => {
                    resetAddTxForm()
                    setShowAddTxModal(false)
                  }, addTxFormValue() !== addTxSnapshotRef.current)
                }
              >
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? '處理中...' : '確定'}
              </button>
            </div>
          </form>
        </div>
      )}

      {calcTarget && (
        <Calculator
          initialValue={calcTarget === 'add' ? amountInput : editTxAmount}
          onClose={() => setCalcTarget(null)}
          onInvalid={() =>
            showNotice({ kind: 'error', text: '請輸入有效且大於 0 的算式或金額' })
          }
          onConfirm={(valStr) => {
            if (calcTarget === 'add') setAmountInput(valStr)
            else setEditTxAmount(valStr)
            setCalcTarget(null)
          }}
        />
      )}

      {pickerMode && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
        >
          <div className="sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">
                {pickerMode === 'category'
                  ? `選擇${TX_TYPE_LABELS[txType]}分類`
                  : pickerMode === 'toAccount'
                    ? '選擇轉入實體帳戶'
                    : pickerMode === 'virtualAccount'
                      ? '選擇虛擬帳戶'
                      : pickerMode === 'toVirtualAccount'
                        ? '選擇轉入虛擬帳戶'
                        : txType === 'transfer'
                          ? '選擇轉出實體帳戶'
                          : '選擇實體帳戶'}
              </h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setPickerMode(null)}
              >
                ✕
              </button>
            </div>
            <input
              className="input"
              type="search"
              placeholder={pickerMode === 'category' ? '搜尋分類名稱...' : '搜尋帳戶名稱...'}
              value={pickerSearch}
              onChange={(e) => setPickerSearch(e.target.value)}
            />
            {pickerMode === 'category' ? (
              <div className="tx-list picker-scroll">
                {categoryGroups.map((group) => {
                  const kw = pickerSearch.trim().toLowerCase()
                  const children = group.children.filter((cat) => {
                    if (!kw) return true
                    const full = `${group.parent?.name || ''} ${cat.name}`.toLowerCase()
                    return full.includes(kw)
                  })
                  if (children.length === 0) return null
                  return (
                    <div key={group.parent?.id || '__orphan__'} className="picker-group">
                      <div className="picker-group-header">
                        {group.parent ? group.parent.name : '未分組'}
                      </div>
                      {children.map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          className={`picker-option sub-option ${category === cat.name ? 'selected' : ''}`}
                          onClick={() => {
                            setCategory(cat.name)
                            setPickerMode(null)
                          }}
                        >
                          <span>{cat.name}</span>
                          {category === cat.name && <span className="badge synced">已選</span>}
                        </button>
                      ))}
                    </div>
                  )
                })}
                {orderedActiveCategories.length === 0 && (
                  <p className="helper">
                    目前沒有可用的子分類，請先到「分類」頁在母分類底下建立子分類。
                  </p>
                )}
              </div>
            ) : (
              <div className="tx-list">
                {(pickerMode === 'virtualAccount' || pickerMode === 'toVirtualAccount') && (
                  <button
                    type="button"
                    className={`picker-option ${(pickerMode === 'virtualAccount' ? virtualAccountId : toVirtualAccountId) === '' ? 'selected' : ''}`}
                    onClick={() => {
                      if (pickerMode === 'virtualAccount') setVirtualAccountId('')
                      else setToVirtualAccountId('')
                      setPickerMode(null)
                    }}
                  >
                    <span>無</span>
                    {(pickerMode === 'virtualAccount' ? virtualAccountId : toVirtualAccountId) === '' && (
                      <span className="badge synced">已選</span>
                    )}
                  </button>
                )}
                {(pickerMode === 'virtualAccount'
                  ? virtualAccountsOf(accountId)
                  : pickerMode === 'toVirtualAccount'
                    ? virtualAccountsOf(toAccountId)
                    : physicalAccounts
                )
                  .filter((acc) => {
                    const kw = pickerSearch.trim().toLowerCase()
                    if (!kw) return true
                    return acc.name.toLowerCase().includes(kw)
                  })
                  .map((acc) => {
                    const currentId =
                      pickerMode === 'toAccount'
                        ? toAccountId
                        : pickerMode === 'virtualAccount'
                          ? virtualAccountId
                          : pickerMode === 'toVirtualAccount'
                            ? toVirtualAccountId
                            : accountId
                    const isSelected = currentId === acc.id
                    // 虛擬帳戶只顯示該主帳戶下的餘額，不顯示跨主帳戶總額
                    const bal =
                      acc.kind === 'virtual'
                        ? signedBalance(
                            acc,
                            aggregates.pairTotals
                              .filter(
                                (pair) =>
                                  pair.physicalId ===
                                    (pickerMode === 'toVirtualAccount'
                                      ? toAccountId
                                      : accountId) && pair.virtualId === acc.id,
                              )
                              .reduce((sum, pair) => sum + pair.balance, 0),
                          )
                        : signedBalance(acc, accountBalances.get(acc.id) ?? 0)
                    const currency =
                      acc.kind === 'virtual'
                        ? accountsById.get(
                            pickerMode === 'toVirtualAccount' ? toAccountId : accountId,
                          )?.currency || 'TWD'
                        : acc.currency
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        className={`picker-option ${isSelected ? 'selected' : ''}`}
                        onClick={() => {
                          if (pickerMode === 'toAccount') {
                            setToAccountId(acc.id)
                            setToVirtualAccountId(clearMismatchedVirtual(acc.id, toVirtualAccountId))
                          } else if (pickerMode === 'virtualAccount') {
                            setVirtualAccountId(acc.id)
                          } else if (pickerMode === 'toVirtualAccount') {
                            setToVirtualAccountId(acc.id)
                          } else {
                            setAccountId(acc.id)
                            setVirtualAccountId(clearMismatchedVirtual(acc.id, virtualAccountId))
                          }
                          setPickerMode(null)
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <span>{acc.name}</span>
                          <span className="badge synced">{ACCOUNT_TYPE_LABELS[acc.type]}</span>
                          <span className="badge">{currency || 'TWD'}</span>
                        </span>
                        <span className={`tx-amount ${bal < 0 ? 'expense' : 'income'}`}>
                          {formatMoney(bal, currency)}
                        </span>
                      </button>
                    )
                  })}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'analysis' && (
        <Analysis transactions={transactions} accounts={accounts} categories={categoriesList} />
      )}

      {tab === 'settings' && (
        <>
          <section className="card">
            <h2 className="card-title">Google 帳戶設定</h2>
            {config.spreadsheetId.trim() && (
              <div className="banner success">
                <span>
                  已連結帳本：<strong>{config.spreadsheetTitle || 'SyncPenny 帳本'}</strong>
                </span>
                <a
                  className="link-btn"
                  href={`https://docs.google.com/spreadsheets/d/${encodeURIComponent(config.spreadsheetId.trim())}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  開啟 Google Sheet ↗
                </a>
              </div>
            )}

            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1, height: '32px', padding: '0 16px', borderRadius: '8px' }}
                disabled={busy || !config.clientId.trim()}
                onClick={handleGoogleSignIn}
              >
                {busy
                  ? '設定中...'
                  : isAuthValid
                    ? '重新授權 Google'
                    : '使用 Google 登入（一鍵完成設定）'}
              </button>
              <button
                type="button"
                className="icon-btn"
                title="重新整理（強制檢查新版）"
                aria-label="重新整理（強制檢查新版）"
                onClick={() => void handleForceRefresh()}
              >
                <RefreshIcon />
              </button>
              {isAuthValid && (
                <button
                  type="button"
                  className="icon-btn"
                  title="登出 Google"
                  aria-label="登出 Google"
                  onClick={() => setConfirmAction('signOut')}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                    <polyline points="16 17 21 12 16 7" />
                    <line x1="21" y1="12" x2="9" y2="12" />
                  </svg>
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                title="清除本機快取"
                aria-label="清除本機快取"
                onClick={() => setConfirmAction('clearCache')}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 6h18" />
                  <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                  <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                </svg>
              </button>
            </div>
          </section>

          <section className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div>
                <h2 className="card-title" style={{ marginBottom: '4px' }}>待同步項目</h2>
                <p className="helper" style={{ marginBottom: 0 }}>
                  {totalPendingCount === 0
                    ? '全部已同步'
                    : `交易 ${pendingTransactions.length} 筆` +
                      (pendingMasterCount > 0 ? `、主檔 ${pendingMasterCount} 類` : '') +
                      ' 待同步'}
                </p>
              </div>
              {totalPendingCount > 0 && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => void syncPendingToGoogle()}
                >
                  立即同步
                </button>
              )}
            </div>
          </section>

          <section className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div>
                <h2 className="card-title" style={{ marginBottom: '4px' }}>固定收支排程</h2>
                <p className="helper" style={{ marginBottom: 0 }}>
                  設定每月固定支出、收入或轉帳，開啟帳本時自動登錄與補登（{recurringRules.filter((r) => r.isActive).length} 筆啟用中）。
                </p>
              </div>
              <button
                type="button"
                className="icon-btn icon-btn-primary"
                title="管理固定收支排程"
                aria-label="管理固定收支排程"
                onClick={() => {
                  setEditingRecurringId(null)
                  setShowAddRecurringForm(false)
                  setShowRecurringModal(true)
                }}
              >
                <SettingsIcon />
              </button>
            </div>
          </section>

          <section className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div>
                <h2 className="card-title" style={{ marginBottom: '4px' }}>封存管理</h2>
                <p className="helper" style={{ marginBottom: 0 }}>
                  已封存帳戶 {accounts.filter((a) => a.isArchived).length} 個、分類 {categoriesList.filter((c) => c.isArchived).length} 個，可在此恢復。
                </p>
              </div>
              <button
                type="button"
                className="icon-btn icon-btn-primary"
                title="管理封存帳戶與分類"
                aria-label="管理封存帳戶與分類"
                onClick={() => setShowArchivedModal(true)}
              >
                <SettingsIcon />
              </button>
            </div>
          </section>

          <section className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <h2
                    className="card-title"
                    style={{ marginBottom: 0, cursor: 'pointer' }}
                    title="雲端發票設定步驟"
                    onClick={() => setShowInvoiceGuide(true)}
                  >
                    ⓘ 雲端發票同步
                  </h2>
                  {config.invoiceLastSyncAt && (
                    <span className="badge last-sync-badge">
                      上次同步 {formatTaipeiDateTime(new Date(config.invoiceLastSyncAt)).slice(5, 16)}
                    </span>
                  )}
                </div>
                <p className="helper" style={{ margin: '4px 0 0' }}>
                  {config.invoiceScriptUrl && config.invoiceTriggerToken
                    ? '已完成設定'
                    : '未完成設定'}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: '0 0 auto' }}>
                <button
                  type="button"
                  className={`icon-btn sync-icon-btn ${invoiceSyncing ? 'active' : ''}`}
                  title="立即同步發票"
                  aria-label="立即同步發票"
                  disabled={busy || !config.invoiceScriptUrl}
                  onClick={() => {
                    if (!config.invoiceTriggerToken) {
                      showNotice({ kind: 'error', text: '尚未輸入觸發密鑰，請點管理輸入後儲存' })
                      return
                    }
                    void triggerInvoiceSync(true)
                  }}
                >
                  <RefreshIcon />
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn-primary"
                  title="管理雲端發票同步"
                  aria-label="管理雲端發票同步"
                  onClick={() => { setShowInvoiceModal(true); void queryInvoiceScriptStatus() }}
                >
                  <SettingsIcon />
                </button>
              </div>
            </div>
          </section>


          <section className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <h2 className="card-title" style={{ marginBottom: 0 }}>家庭通知設定</h2>
                  {config.familyLastSyncAt && (
                    <span className="badge last-sync-badge">
                      上次同步 {formatTaipeiDateTime(new Date(config.familyLastSyncAt)).slice(5, 16)}
                    </span>
                  )}
                </div>
                <p className="helper" style={{ margin: '4px 0 0' }}>
                  {!config.familyEnabled
                    ? '未啟用'
                    : !config.familySpreadsheetId
                      ? '未連結家庭共享試算表'
                      : !config.familyMemberId
                        ? '已連結，尚未加入成員'
                        : `已啟用 · ${familyMembers.find((m) => m.memberId === config.familyMemberId)?.displayName || ''}`}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: '0 0 auto' }}>
                <button
                  type="button"
                  className={`icon-btn sync-icon-btn ${familySyncing ? 'active' : ''}`}
                  title="立即同步家庭通知"
                  aria-label="立即同步家庭通知"
                  disabled={busy || !config.familyEnabled || !config.familySpreadsheetId}
                  onClick={() => void triggerFamilySync(true)}
                >
                  <RefreshIcon />
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn-primary"
                  title="管理家庭通知設定"
                  aria-label="管理家庭通知設定"
                  onClick={() => setShowFamilyModal(true)}
                >
                  <SettingsIcon />
                </button>
              </div>
            </div>
          </section>

          <section className="card">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <h2 className="card-title" style={{ marginBottom: 0 }}>
                提示紀錄
              </h2>
              {noticeLog.length > 0 && (
                <button
                  type="button"
                  className="icon-btn icon-btn-danger"
                  title="清除提示紀錄"
                  aria-label="清除提示紀錄"
                  onClick={() =>
                    askConfirm(
                      '清除提示紀錄？',
                      '確定要清除本次開啟的全部提示紀錄嗎？',
                      '確定清除',
                      () => setNoticeLog([]),
                    )
                  }
                >
                  <TrashIcon />
                </button>
              )}
            </div>
            <p className="helper">僅本次開啟服務所收到的提示訊息紀錄。</p>
            {noticeLog.length === 0 ? (
              <p className="helper">本次開啟尚未收到任何提示。</p>
            ) : (
              <div className="tx-list notice-log-list">
                {noticeLog.map((entry) => (
                  <div key={entry.id} className="tx-item notice-log-item">
                    <div className="notice-log-head">
                      <span
                        className={`badge ${
                          entry.kind === 'success'
                            ? 'synced'
                            : entry.kind === 'error'
                              ? 'pending'
                              : ''
                        }`}
                      >
                        {entry.kind === 'success'
                          ? '成功'
                          : entry.kind === 'error'
                            ? '錯誤'
                            : '資訊'}
                      </span>
                      <span className="tx-date-sub">
                        {entry.at.toLocaleString('zh-TW', {
                          month: '2-digit',
                          day: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                          hour12: false,
                        })}
                      </span>
                    </div>
                    <div className="notice-log-text">{entry.text}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}


      {showFamilyModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">家庭通知設定</h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setShowFamilyModal(false)}
              >
                ✕
              </button>
            </div>
            <p className="helper">
              每位家人各自記自己的帳，透過一份家庭共享試算表互相通知記帳。
              只有被分享「編輯者」權限的家人才能使用；通知未入帳前只顯示在明細、不計入統計。
            </p>
            <div className="field">
              <label>啟用家庭通知</label>
              <div className="segmented segmented-2">
                <button
                  type="button"
                  className={config.familyEnabled ? 'active income' : ''}
                  onClick={() => {
                    updateConfig({ familyEnabled: true })
                    void writeAppConfigToSheet({ familyEnabled: 'TRUE' }, true)
                  }}
                >
                  啟用
                </button>
                <button
                  type="button"
                  className={!config.familyEnabled ? 'active expense' : ''}
                  onClick={() => {
                    updateConfig({ familyEnabled: false })
                    void writeAppConfigToSheet({ familyEnabled: 'FALSE' }, true)
                  }}
                >
                  停用
                </button>
              </div>
            </div>
            {config.familySpreadsheetId ? (
              <div className="banner success">
                <span>
                  已連結：<strong>{config.familySpreadsheetTitle || '家庭共享試算表'}</strong>
                </span>
                <a
                  className="link-btn"
                  href={`https://docs.google.com/spreadsheets/d/${encodeURIComponent(config.familySpreadsheetId)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  開啟 ↗
                </a>
              </div>
            ) : (
              <p className="helper">尚未連結家庭共享試算表。</p>
            )}
            <div className="row-2">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => void handleCreateFamilySheet()}
              >
                建立家庭共享表
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void handlePickFamilySheet()}
              >
                選擇家人分享的表
              </button>
            </div>
            <p className="helper">
              建立者：建立後開啟試算表，將「編輯者」權限分享給家人。
              家人：用「選擇家人分享的表」挑選被分享的那份表（需編輯權限，檢視權限會被擋下）。
            </p>
            {!familyPickerApiKey() && (
              <div className="field">
                <label htmlFor="family-api-key">Google Picker API key（選表用）</label>
                <input
                  id="family-api-key"
                  className="input"
                  type="text"
                  placeholder="貼上 API key"
                  value={familyApiKeyInput}
                  onChange={(e) => setFamilyApiKeyInput(e.target.value)}
                />
              </div>
            )}
            {config.familySpreadsheetId && (
              <>
                {(() => {
                  const me = familyMembers.find((m) => m.memberId === config.familyMemberId)
                  return (
                    <div className="field">
                      <label>{me ? `我的暱稱：${me.displayName}` : '加入家庭成員'}</label>
                      <p className="helper" style={{ margin: '0 0 6px' }}>
                        一個帳號只能有一個暱稱，身份綁定你的帳本、不可選擇他人身分；暱稱可隨時修改、不可與家人重複。
                      </p>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <input
                          id="family-nickname"
                          className="input"
                          type="text"
                          maxLength={24}
                          placeholder={me ? '輸入新暱稱' : '你的暱稱'}
                          value={familyNicknameInput}
                          onChange={(e) => setFamilyNicknameInput(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          style={{ flex: '0 0 auto' }}
                          disabled={busy || !familyNicknameInput.trim()}
                          onClick={() =>
                            void (me ? handleRenameFamilyMember() : handleJoinFamilyMember())
                          }
                        >
                          {me ? '修改暱稱' : '加入'}
                        </button>
                      </div>
                    </div>
                  )
                })()}
                <div className="field">
                  <label>家庭成員（{familyMembers.length}）</label>
                  {familyMembers.length === 0 ? (
                    <p className="helper">尚無成員，請先加入或按立即同步讀取。</p>
                  ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {familyMembers.map((m) => (
                        <span key={m.memberId} className={`badge ${m.isActive ? 'synced' : ''}`}>
                          {m.displayName}{m.memberId === config.familyMemberId ? '（我）' : ''}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {showFamilySendModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" style={{ zIndex: 80 }}>
          <form className="sheet-modal" onSubmit={handleSendFamilyRequest}>
            <div className="sheet-header">
              <h2 className="card-title">通知家人記帳</h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setShowFamilySendModal(false)}
              >
                ✕
              </button>
            </div>
            <div className="segmented segmented-2">
              <button
                type="button"
                className={familySendType === 'expense' ? 'active expense' : ''}
                onClick={() => setFamilySendType('expense')}
              >
                支出
              </button>
              <button
                type="button"
                className={familySendType === 'income' ? 'active income' : ''}
                onClick={() => setFamilySendType('income')}
              >
                收入
              </button>
            </div>
            <div className="row-2">
              <div className="field">
                <label htmlFor="family-send-amount">金額 (TWD)</label>
                <input
                  id="family-send-amount"
                  className="input"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  placeholder="例如 500"
                  value={familySendAmount}
                  onChange={(e) => setFamilySendAmount(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="family-send-date">日期</label>
                <input
                  id="family-send-date"
                  className="input"
                  type="date"
                  value={familySendDate}
                  onChange={(e) => setFamilySendDate(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="family-send-recipient">接收人</label>
              <select
                id="family-send-recipient"
                className="select"
                value={familySendRecipientId}
                onChange={(e) => setFamilySendRecipientId(e.target.value)}
                required
              >
                <option value="">請選擇家人</option>
                {familyMembers
                  .filter((m) => m.isActive && m.memberId !== config.familyMemberId)
                  .map((m) => (
                    <option key={m.memberId} value={m.memberId}>
                      {m.displayName}
                    </option>
                  ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="family-send-note">備註（選填）</label>
              <textarea
                id="family-send-note"
                className="input note-textarea"
                rows={3}
                placeholder="例如 你先墊的停車費"
                value={familySendNote}
                onChange={(e) => setFamilySendNote(e.target.value)}
              ></textarea>
            </div>
            <div className="row-2">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => setShowFamilySendModal(false)}
              >
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? '發出中...' : '發出通知'}
              </button>
            </div>
          </form>
        </div>
      )}

      {showArchivedModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">封存管理</h2>
              <button
                type="button"
                className="icon-btn sheet-close-btn"
                aria-label="關閉"
                onClick={() => setShowArchivedModal(false)}
              >
                ✕
              </button>
            </div>
            <h3 className="card-title" style={{ fontSize: '0.95rem' }}>已封存帳戶</h3>
            {accounts.filter((a) => a.isArchived).length === 0 ? (
              <p className="helper">沒有已封存帳戶。</p>
            ) : (
              <div className="tx-list">
                {accounts
                  .filter((a) => a.isArchived)
                  .map((acc) => (
                    <div key={acc.id} className="tx-item">
                      <div className="tx-left" style={{ flex: 1 }}>
                        <div className="tx-title">
                          <span>{acc.name}</span>
                          <span className="badge">{acc.kind === 'physical' ? '實體' : '虛擬'}</span>
                          <span className={`badge ${acc.type === 'liability' ? 'pending' : 'synced'}`}>
                            {ACCOUNT_TYPE_LABELS[acc.type]}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={busy}
                        onClick={() => void handleToggleArchiveAccount(acc)}
                      >
                        恢復
                      </button>
                    </div>
                  ))}
              </div>
            )}
            <h3 className="card-title" style={{ fontSize: '0.95rem', marginTop: '16px' }}>已封存分類</h3>
            {categoriesList.filter((c) => c.isArchived).length === 0 ? (
              <p className="helper">沒有已封存分類。</p>
            ) : (
              <div className="tx-list">
                {categoriesList
                  .filter((c) => c.isArchived)
                  .map((cat) => (
                    <div key={cat.id} className="tx-item">
                      <div className="tx-left" style={{ flex: 1 }}>
                        <div className="tx-title">
                          <span>{cat.name}</span>
                          <span className="badge">{cat.txType === 'income' ? '收入' : '支出'}</span>
                          <span className="badge">{cat.parentId ? '子分類' : '母分類'}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={busy}
                        onClick={() => void handleToggleArchiveCategory(cat)}
                      >
                        恢復
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}

      {showInvoiceGuide && (
        <div className="modal-backdrop" onClick={() => setShowInvoiceGuide(false)}>
          <div className="sheet-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <h2 className="card-title">雲端發票設定步驟</h2>
              <button type="button" className="icon-btn sheet-close-btn" aria-label="關閉" onClick={() => setShowInvoiceGuide(false)}>
                ✕
              </button>
            </div>
            <div>
              <ol style={{ margin: 0, paddingLeft: '20px', display: 'grid', gap: '10px', fontSize: '14px', lineHeight: 1.6 }}>
                <li>到 script.google.com 建立新的 Apps Script 專案，把專案內的 <code>apps-script/Code.gs</code> 全文貼上取代預設內容。</li>
                <li>專案設定 → 指令碼屬性，新增兩項：<code>SPREADSHEET_ID</code>（你的 SyncPenny 帳本試算表 ID）、<code>TRIGGER_TOKEN</code>（自己想一串長隨機字元當初始同步密鑰，先記下來）。</li>
                <li>部署 → 新增部署作業 → 類型選「網頁應用程式」，執行身分選「我」，存取權選「任何人」，部署後複製 Web App URL（結尾是 /exec）。</li>
                <li>回到本頁點管理，把 Web App URL 貼上；同步密鑰欄位輸入步驟 2 的 TRIGGER_TOKEN。</li>
                <li>管理密鑰按「產生」，把顯示的密鑰存到密碼管理器保管（不存裝置，遺失只能進 Apps Script 後台手動重置）。</li>
                <li>同步密鑰也按「產生」，再按「儲存」完成首次啟用：程式會寫入管理密鑰並換上新同步密鑰，步驟 2 的初始密鑰同時失效。</li>
                <li>發票金鑰欄位貼上發票存摺 MCP 金鑰，輸入管理密鑰後按「儲存」。</li>
                <li>按同步 icon 測試，成功後設定完成。之後換發票金鑰或換同步密鑰，都要輸入管理密鑰。</li>
              </ol>
              <p className="helper" style={{ marginTop: '12px' }}>
                已有舊設定者不用重做步驟 1–4：貼上新版 Code.gs 重新部署後，從步驟 5 完成首次啟用即可。
              </p>
            </div>
          </div>
        </div>
      )}

      {showInvoiceModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">雲端發票同步</h2>
              <button
                type="button"
                className="icon-btn sheet-close-btn"
                aria-label="關閉"
                onClick={() => setShowInvoiceModal(false)}
              >
                ✕
              </button>
            </div>
          <p className="helper">
            進入服務時自動透過 Apps Script 撈取發票存摺載具發票到 CloudInvoices 分頁
            （分類固定「載具匯入」，未入帳項目會顯示在明細列表）。
          </p>
          <div className="field">
            <label htmlFor="invoice-script-url">Apps Script Web App URL</label>
            <input
              id="invoice-script-url"
              className="input"
              placeholder={config.invoiceScriptUrl ? '已設定（重新輸入儲存可更新）' : '未設定（重新輸入儲存可更新）'}
              value={invoiceScriptUrlInput}
              onChange={(e) => setInvoiceScriptUrlInput(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="invoice-trigger-token">同步密鑰</label>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              <input
                id="invoice-trigger-token"
                className="input"
                style={{ flex: 1, minWidth: 0 }}
                type={syncTokenGenerated ? 'text' : 'password'}
                disabled={syncTokenGenerated}
                placeholder={scriptAdminSet === false ? '請輸入初始同步密鑰（後台手建）' : config.invoiceTriggerToken ? '已設定（重新輸入儲存可更新）' : '未設定（重新輸入儲存可更新）'}
                value={invoiceTokenInput}
                onChange={(e) => setInvoiceTokenInput(e.target.value)}
              />
              {scriptAdminSet === false ? null : syncTokenGenerated ? (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setInvoiceTokenInput('')
                    setSyncTokenGenerated(false)
                  }}
                >
                  清除
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setInvoiceTokenInput(generateSecret())
                    setSyncTokenGenerated(true)
                  }}
                >
                  產生
                </button>
              )}
            </div>
          </div>
          <div className="field" style={{ marginTop: '12px' }}>
            <label htmlFor="admin-token">管理密鑰</label>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              <input
                id="admin-token"
                className="input"
                style={{ flex: 1, minWidth: 0 }}
                type={adminTokenGenerated ? 'text' : 'password'}
                disabled={adminTokenGenerated}
                autoComplete="off"
                placeholder={(scriptAdminSet ?? Boolean(config.invoiceAdminSetAt)) ? '已設定（換金鑰時輸入）' : invoiceStatusLoading ? '載入中 ...' : '未設定（按產生並保管）'}
                value={adminTokenInput}
                onChange={(e) => setAdminTokenInput(e.target.value)}
              />
              {adminTokenGenerated ? (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setAdminTokenInput('')
                    setAdminTokenGenerated(false)
                    setOriginalAdminTokenInput('')
                  }}
                >
                  清除
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={busy}
                  onClick={() => {
                    const generated = generateSecret()
                    setAdminTokenInput(generated)
                    setAdminTokenGenerated(true)
                    void navigator.clipboard?.writeText(generated).catch(() => {})
                    showNotice({
                      kind: 'info',
                      text: '已產生管理密鑰並複製到剪貼簿，請存入密碼管理器保管；按儲存後啟用',
                    })
                  }}
                >
                  產生
                </button>
              )}
            </div>
            {(scriptAdminSet ?? Boolean(config.invoiceAdminSetAt)) && (
              <p className="helper">換新管理密鑰：按產生後，在下方輸入原管理密鑰再儲存。</p>
            )}
          </div>
          <div className="field" style={{ marginTop: '12px' }}>
            <label htmlFor="invoice-key">發票金鑰</label>
            <input
              id="invoice-key"
              className="input"
              type="password"
              placeholder={(scriptKeySet ?? Boolean(config.invoiceKeySetAt)) ? '已設定（重新輸入儲存可更新）' : invoiceStatusLoading ? '載入中 ...' : '未設定（重新輸入儲存可更新）'}
              value={invoiceKeyInput}
              onChange={(e) => setInvoiceKeyInput(e.target.value)}
            />
          </div>
          {(() => {
            const adminConfigured = scriptAdminSet ?? Boolean(config.invoiceAdminSetAt)
            const hasChange = Boolean(
              invoiceScriptUrlInput.trim() ||
                invoiceTokenInput.trim() ||
                adminTokenGenerated ||
                invoiceKeyInput.trim(),
            )
            // 首次啟用進行中（管理密鑰已寫入、自動置換未完成）不要求原管理密鑰：
            // 新產生的那把就是第一把，沒有「原」密鑰可填
            const firstActivationPending = invoiceSaveProgressRef.current.firstActivationPending
            const adminAlreadyWritten =
              invoiceSaveProgressRef.current.adminWrittenValue !== '' &&
              invoiceSaveProgressRef.current.adminWrittenValue === adminTokenInput.trim()
            const showOriginalField =
              adminTokenGenerated && adminConfigured && !firstActivationPending && !adminAlreadyWritten
            const missingOriginal = showOriginalField && !originalAdminTokenInput.trim()
            const invalidFormat =
              (invoiceScriptUrlInput.trim() && !isValidScriptUrl(invoiceScriptUrlInput.trim())) ||
              (invoiceKeyInput.trim() && !invoiceKeyInput.trim().startsWith('inv_'))
            const firstActivation = scriptAdminSet === false || firstActivationPending
            const ready =
              hasChange &&
              !missingOriginal &&
              !invalidFormat &&
              Boolean(config.invoiceScriptUrl || invoiceScriptUrlInput.trim()) &&
              Boolean(config.invoiceTriggerToken || invoiceTokenInput.trim()) &&
              Boolean(adminConfigured || adminTokenInput.trim() || firstActivation)
            const label = !hasChange
              ? '無變更'
              : missingOriginal
                ? '儲存'
                : invalidFormat
                  ? '欄位格式不正確'
                  : !ready
                    ? '請填齊欄位'
                    : '儲存'
            return (
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center', marginTop: '16px' }}>
                {showOriginalField && (
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 0 }}
                    type="password"
                    autoComplete="off"
                    placeholder="請輸入原管理密鑰以換新"
                    aria-label="原管理密鑰"
                    value={originalAdminTokenInput}
                    onChange={(e) => setOriginalAdminTokenInput(e.target.value)}
                  />
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  style={showOriginalField ? { flex: '0 0 auto' } : { flex: 1, textAlign: 'center' }}
                  disabled={busy || !ready}
                  onClick={() => void handleSaveInvoiceSettings()}
                >
                  {label}
                </button>
              </div>
            )
          })()}
          </div>
        </div>
      )}

      {showRecurringModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
        >
          <div className="sheet-modal">
            <div className="sheet-header recurring-sticky-header">
              <h2 className="card-title">固定收支排程</h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                {!showAddRecurringForm && (
                  <button
                    type="button"
                    className="icon-btn icon-btn-primary"
                    title="新增固定收支規則"
                    aria-label="新增固定收支規則"
                    onClick={() => {
                      resetRecurringForm()
                      setShowAddRecurringForm(true)
                    }}
                  >
                    <PlusIcon />
                  </button>
                )}
                {showAddRecurringForm &&
                  editingRecurringId &&
                  (() => {
                    const editingRule = recurringRules.find((r) => r.id === editingRecurringId)
                    if (!editingRule) return null
                    return (
                      <>
                        <button
                          type="button"
                          className="icon-btn"
                          title={editingRule.isActive ? '暫停此規則' : '啟用此規則'}
                          aria-label={editingRule.isActive ? '暫停此規則' : '啟用此規則'}
                          disabled={busy}
                          onClick={() =>
                            askConfirm(
                              editingRule.isActive ? '暫停固定收支規則？' : '啟用固定收支規則？',
                              editingRule.isActive
                                ? '暫停後將不再自動登錄，確定要暫停嗎？'
                                : '確定要啟用這筆固定收支規則嗎？',
                              editingRule.isActive ? '確定暫停' : '確定啟用',
                              () => handleToggleRecurringRule(editingRule.id),
                            )
                          }
                        >
                          {editingRule.isActive ? <PauseIcon /> : <PlayIcon />}
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn-danger"
                          title="刪除此規則"
                          aria-label="刪除此規則"
                          disabled={busy}
                          onClick={() =>
                            askConfirm(
                              '刪除固定收支規則？',
                              `確定要刪除這筆${TX_TYPE_LABELS[editingRule.txType]}規則（${formatMoney(editingRule.amount, accountsById.get(editingRule.accountId)?.currency)}）嗎？刪除後無法復原。`,
                              '確定刪除',
                              () => void handleDeleteRecurringRule(editingRule.id),
                            )
                          }
                        >
                          <TrashIcon />
                        </button>
                      </>
                    )
                  })()}
                <button
                  type="button"
                  className="sheet-close-btn"
                  aria-label="關閉"
                  onClick={() => {
                    if (showAddRecurringForm) {
                      confirmDiscardAndClose('固定收支規則', () => {
                        resetRecurringForm()
                        setShowAddRecurringForm(false)
                        setShowRecurringModal(false)
                      }, recurringFormValue() !== recurringSnapshotRef.current)
                    } else {
                      setShowRecurringModal(false)
                    }
                  }}
                >
                  ✕
                </button>
              </div>
            </div>

            {showAddRecurringForm && (
              <div className="modal-backdrop" role="dialog" aria-modal="true" style={{ zIndex: 80 }}>
                <div className="sheet-modal recurring-edit-modal">
              <form
                onSubmit={handleSaveRecurringRule}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div className="recurring-edit-header">
                  <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#cbd5e1' }}>
                    {editingRecurringId ? '編輯固定收支規則' : '新增固定收支規則'}
                  </div>
                  <button
                    type="button"
                    className="sheet-close-btn"
                    aria-label="關閉"
                    onClick={() =>
                      confirmDiscardAndClose('固定收支規則', () => {
                        resetRecurringForm()
                        setShowAddRecurringForm(false)
                      }, recurringFormValue() !== recurringSnapshotRef.current)
                    }
                  >
                    ✕
                  </button>
                </div>
                <div className="segmented">
                  {(['expense', 'income', 'transfer'] as TransactionType[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={recTxType === t ? `active ${t}` : ''}
                      onClick={() => {
                        setRecTxType(t)
                        const firstCat = firstSelectableCategoryName(categoriesList, t)
                        setRecCategory(firstCat)
                      }}
                    >
                      {TX_TYPE_LABELS[t]}
                    </button>
                  ))}
                </div>

                <div className="row-2">
                  <div className="field">
                    <label htmlFor="rec-amount">金額 ({accountsById.get(recAccountId)?.currency || 'TWD'})</label>
                    <input
                      id="rec-amount"
                      className="input"
                      type="number"
                      min="1"
                      step="1"
                      placeholder="例如 12000"
                      value={recAmount}
                      onChange={(e) => setRecAmount(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="rec-day">每月入帳日（選填，1-31）</label>
                    <input
                      id="rec-day"
                      className="input"
                      type="number"
                      min="1"
                      max="31"
                      step="1"
                      placeholder="留空則僅手動觸發"
                      value={recDayOfMonth}
                      onChange={(e) => setRecDayOfMonth(e.target.value)}
                    />
                  </div>
                </div>

                {recTxType !== 'transfer' && (
                  <div className="field">
                    <label htmlFor="rec-category">分類</label>
                    <select
                      id="rec-category"
                      className="select"
                      value={recCategory}
                      onChange={(e) => setRecCategory(e.target.value)}
                    >
                      {groupCategoriesByParent(categoriesList, recTxType).map((group) => (
                        <optgroup
                          key={group.parent?.id || '__orphan__'}
                          label={group.parent ? group.parent.name : '未分組'}
                        >
                          {group.children.map((c) => (
                            <option key={c.id} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                )}

                <div className="row-2">
                  <div className="field">
                    <label htmlFor="rec-account">{recTxType === 'transfer' ? '轉出實體帳戶' : '實體帳戶'}</label>
                    <select id="rec-account" className="select" value={recAccountId} onChange={(e) => { setRecAccountId(e.target.value); setRecVirtualAccountId(clearMismatchedVirtual(e.target.value, recVirtualAccountId)) }}>
                      {physicalAccounts.map((acc) => (<option key={acc.id} value={acc.id}>{acc.name}</option>))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="rec-virtual-account">{recTxType === 'transfer' ? '轉出虛擬帳戶' : '虛擬帳戶'}</label>
                    <select id="rec-virtual-account" className="select" value={recVirtualAccountId} onChange={(e) => setRecVirtualAccountId(e.target.value)}>
                      <option value="">無</option>
                      {virtualAccountsOf(recAccountId).map((acc) => (<option key={acc.id} value={acc.id}>{acc.name}</option>))}
                    </select>
                  </div>
                </div>
                {recTxType === 'transfer' && (
                  <div className="row-2">
                    <div className="field">
                      <label htmlFor="rec-to-account">轉入實體帳戶</label>
                      <select id="rec-to-account" className="select" value={recToAccountId} onChange={(e) => { setRecToAccountId(e.target.value); setRecToVirtualAccountId(clearMismatchedVirtual(e.target.value, recToVirtualAccountId)) }}>
                        {physicalAccounts.map((acc) => (<option key={acc.id} value={acc.id}>{acc.name}</option>))}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="rec-to-virtual-account">轉入虛擬帳戶</label>
                      <select id="rec-to-virtual-account" className="select" value={recToVirtualAccountId} onChange={(e) => setRecToVirtualAccountId(e.target.value)}>
                        <option value="">無</option>
                        {virtualAccountsOf(recToAccountId).map((acc) => (<option key={acc.id} value={acc.id}>{acc.name}</option>))}
                      </select>
                    </div>
                  </div>
                )}
                {recTxType === 'transfer' && (
                  <div className="field">
                    <label htmlFor="rec-rate">
                      匯率：{(Number(recAmount) || 0).toLocaleString()}{' '}
                      {accountsById.get(recAccountId)?.currency || 'TWD'} ={' '}
                      {(
                        Math.round(
                          (Number(recAmount) || 0) * (Number(recExchangeRate) || 0) * 100,
                        ) / 100
                      ).toLocaleString()}{' '}
                      {accountsById.get(recToAccountId)?.currency || ''}
                    </label>
                    <input
                      id="rec-rate"
                      className="input"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      disabled={isSameCurrencyTransfer(recAccountId, recToAccountId)}
                      value={isSameCurrencyTransfer(recAccountId, recToAccountId) ? '1' : recExchangeRate}
                      onChange={(e) => setRecExchangeRate(e.target.value)}
                    />
                  </div>
                )}

                {recTxType === 'transfer' && (
                  <div className="field">
                    <label htmlFor="rec-fee">手續費（選填）</label>
                    <input
                      id="rec-fee"
                      className="input"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      placeholder="0"
                      value={recFeeInput}
                      onChange={(e) => setRecFeeInput(e.target.value)}
                    />
                  </div>
                )}
                <div className="field">
                  <label htmlFor="rec-note">備註（選填）</label>
                  <textarea
                    id="rec-note"
                    className="input note-textarea"
                    rows={5}
                    placeholder="例如 房租、電信費、每月定期定額"
                    value={recNote}
                    onChange={(e) => setRecNote(e.target.value)}
                  ></textarea>
                </div>

                <div className="row-2 recurring-edit-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() =>
                      confirmDiscardAndClose('固定收支規則', () => {
                        resetRecurringForm()
                        setShowAddRecurringForm(false)
                      }, recurringFormValue() !== recurringSnapshotRef.current)
                    }
                  >
                    取消
                  </button>
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    {editingRecurringId ? '儲存變更' : '儲存規則'}
                  </button>
                </div>
              </form>
                </div>
              </div>
            )}

            {recurringRules.length === 0 ? (
              <p className="helper">尚無固定收支規則，點擊右上角 + 建立第一筆每月排程。</p>
            ) : (
              <div className="tx-list">
                {recurringRules.map((rule) => {
                  const accountLabel = txAccountLabel({
                    ...rule,
                    type: rule.txType,
                  } as unknown as Transaction)
                  return (
                    <div
                      key={rule.id}
                      className="tx-item tx-item-clickable"
                      onClick={() => openEditRecurringRule(rule)}
                    >
                      <div className="tx-card-body">
                        <div className="tx-card-head" style={{ alignItems: 'center' }}>
                          <div className="tx-title" style={{ flex: 1, minWidth: 0 }}>
                            {rule.dayOfMonth ? (
                              <button
                                type="button"
                                className={`recurring-switch-btn ${rule.isActive ? 'on' : 'off'}`}
                                title={rule.isActive ? '啟用中，點擊暫停' : '已暫停，點擊啟用'}
                                aria-label={rule.isActive ? '暫停此排程' : '啟用此排程'}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleToggleRecurringRule(rule.id)
                                }}
                              >
                                <PowerIcon />
                              </button>
                            ) : (
                              <span
                                className="recurring-manual-indicator"
                                title="手動觸發"
                                aria-label="手動觸發"
                              >
                                <ManualIcon />
                              </span>
                            )}
                            <span>{rule.txType === 'transfer' ? '轉帳' : rule.category}</span>
                          </div>
                          <span className={`tx-amount ${rule.txType}`}>
                            {rule.txType === 'expense' ? '-' : rule.txType === 'income' ? '+' : '⇄ '}
                            {formatMoney(
                              rule.amount,
                              accountsById.get(rule.accountId)?.currency,
                            )}
                          </span>
                          {!rule.dayOfMonth && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              style={{ padding: '4px 8px', fontSize: '0.72rem', flex: '0 0 auto' }}
                              disabled={busy}
                              onClick={(e) => { e.stopPropagation(); void handleTriggerRecurringRule(rule) }}
                            >
                              立即記帳
                            </button>
                          )}
                        </div>
                        <div className="tx-meta">({accountLabel})</div>
                        <div className="tx-meta">
                          {rule.dayOfMonth ? `每月 ${rule.dayOfMonth} 日` : '手動觸發'}
                          {normalizeLastPostedMonth(rule.lastPostedMonth) ? ` · 上次入帳 ${normalizeLastPostedMonth(rule.lastPostedMonth)}` : ' · 尚未入帳'}
                        </div>
                        {rule.note && <div className="tx-meta tx-note-full">{rule.note}</div>}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {confirmAction && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
        >
          <div className="sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">
                {confirmAction === 'signOut' ? '確認登出 Google？' : '確認清除本機快取？'}
              </h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setConfirmAction(null)}
              >
                ✕
              </button>
            </div>
            <p className="helper">
              {confirmAction === 'signOut'
                ? '登出後將清除目前的 Google 授權工作階段，需重新登入才能同步資料至雲端試算表。'
                : `將清除瀏覽器本機暫存的紀錄、帳戶、分類、帳本連結、登入狀態、雲端發票同步密鑰與家庭通知本機設定（Google 雲端試算表內的資料不會被刪除）。${
                    totalPendingCount > 0
                      ? `目前尚有 ${totalPendingCount} 項待同步，清除後將遺失。`
                      : ''
                  }`}
            </p>
            <div className="row-2">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setConfirmAction(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const action = confirmAction
                  setConfirmAction(null)
                  if (action === 'signOut') handleGoogleSignOut()
                  else handleClearLocalCache()
                }}
              >
                確定{confirmAction === 'signOut' ? '登出' : '清除'}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmDialog && (
        <div
          className="modal-backdrop confirm-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-label={confirmDialog.title}
        >
          <div className="sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">{confirmDialog.title}</h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setConfirmDialog(null)}
              >
                ✕
              </button>
            </div>
            <p className="helper">{confirmDialog.message}</p>
            <div className="row-2">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setConfirmDialog(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const action = confirmDialog.onConfirm
                  setConfirmDialog(null)
                  void action()
                }}
              >
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      <nav className="bottom-nav" aria-label="主導覽列">
        <div className="bottom-nav-inner">
          <button
            type="button"
            className={`nav-btn ${tab === 'list' ? 'active' : ''}`}
            onClick={() => handleSelectTab('list')}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
            </svg>
            <span>明細</span>
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'accounts' ? 'active' : ''}`}
            onClick={() => handleSelectTab('accounts')}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2" y="5" width="20" height="14" rx="3" />
              <path d="M2 10h20" />
            </svg>
            <span>帳戶</span>
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'categories' ? 'active' : ''}`}
            onClick={() => handleSelectTab('categories')}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 6h7v7H4zM14 6h6v6h-6zM4 16h6v4H4zM14 15h6v5h-6z" />
            </svg>
            <span>分類</span>
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'analysis' ? 'active' : ''}`}
            onClick={() => handleSelectTab('analysis')}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
            </svg>
            <span>分析</span>
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'settings' ? 'active' : ''}`}
            onClick={() => handleSelectTab('settings')}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>設定</span>
          </button>
        </div>
      </nav>
    </div>
  )
}

export default App
