import { useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { evaluateArithmetic } from './calc'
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
  fetchAccountsFromSheet,
  fetchCategoriesFromSheet,
  fetchRecurringFromSheet,
  fetchTransactionsFromSheet,
  findOrCreateSyncPennySpreadsheet,
  renameCategoryInTransactionsSheet,
  syncAccountsToSheet,
  syncCategoriesToSheet,
  syncRecurringToSheet,
  updateTransactionInSheet,
} from './google/sheets'
import {
  clearAllLocalData,
  clearAuthSession,
  hasGoogleAuthHistory,
  loadAccounts,
  loadAuthSession,
  loadCategories,
  loadRecurringRules,
  loadSyncConfig,
  loadTransactions,
  saveAccounts,
  saveAuthSession,
  saveCategories,
  saveRecurringRules,
  saveSyncConfig,
  saveTransactions,
  setGoogleAuthHistory,
} from './storage'
import {
  ACCOUNT_TYPE_LABELS,
  type Account,
  type AccountType,
  type CategoryItem,
  type RecurringRule,
  type SyncConfig,
  type Transaction,
  type TransactionType,
} from './types'

type Tab = 'list' | 'accounts' | 'categories' | 'settings'

const TX_TYPE_LABELS: Record<TransactionType, string> = {
  expense: '支出',
  income: '收入',
  transfer: '轉帳',
}

function getTodayDateString(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function getYesterdayDateString(): string {
  const d = new Date()
  d.setDate(d.getDate() - 1)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function getScheduledDateForMonth(monthStr: string, dayOfMonth: number): string {
  const [yStr, mStr] = monthStr.split('-')
  const year = Number(yStr) || 2026
  const month = Number(mStr) || 1
  const maxDay = new Date(year, month, 0).getDate()
  const clampedDay = Math.min(Math.max(1, Math.floor(dayOfMonth)), maxDay)
  return `${year}-${String(month).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`
}

function App() {
  const [tab, setTab] = useState<Tab>('list')
  const [transactions, setTransactions] = useState<Transaction[]>(() => loadTransactions())
  const [accounts, setAccounts] = useState<Account[]>(() => loadAccounts())
  const [categoriesList, setCategoriesList] = useState<CategoryItem[]>(() => loadCategories())
  const [recurringRules, setRecurringRules] = useState<RecurringRule[]>(() => loadRecurringRules())
  const [config, setConfig] = useState<SyncConfig>(() => loadSyncConfig())
  const [authSession, setAuthSession] = useState<AuthSession | null>(() => loadAuthSession())
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  )

  // Transaction form state
  const [txType, setTxType] = useState<TransactionType>('expense')
  const [amountInput, setAmountInput] = useState('')
  const [category, setCategory] = useState<string>(
    () => categoriesList.find((c) => c.txType === 'expense' && !c.isArchived)?.name || '餐飲',
  )
  const [date, setDate] = useState<string>(getTodayDateString())
  const [accountId, setAccountId] = useState<string>(
    () => accounts.find((a) => !a.isArchived)?.id || accounts[0]?.id || '',
  )
  const [toAccountId, setToAccountId] = useState<string>(() => {
    const active = accounts.filter((a) => !a.isArchived)
    return active[1]?.id || active[0]?.id || ''
  })
  const [feeInput, setFeeInput] = useState('')
  const [note, setNote] = useState('')

  // Account edit & new account form state
  const [accViewType, setAccViewType] = useState<AccountType>('asset')
  const [accName, setAccName] = useState('')
  const [accParentId, setAccParentId] = useState('')
  const [accType, setAccType] = useState<AccountType>('asset')
  const [accInitialBalance, setAccInitialBalance] = useState('0')
  const [accNote, setAccNote] = useState('')
  const [editingAccId, setEditingAccId] = useState<string | null>(null)
  const [editingAccName, setEditingAccName] = useState('')

  // Category management state
  const [catManageType, setCatManageType] = useState<TransactionType>('expense')
  const [newCatParentId, setNewCatParentId] = useState('')
  const [newCatName, setNewCatName] = useState('')
  const [editingCatId, setEditingCatId] = useState<string | null>(null)
  const [editingCatName, setEditingCatName] = useState('')

  const activeCategories = useMemo(
    () =>
      categoriesList
        .filter((c) => c.txType === txType && !c.isArchived)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [categoriesList, txType],
  )
  const orderedActiveCategories = useMemo(() => {
    const roots = activeCategories.filter((c) => !c.parentId)
    const result: CategoryItem[] = []
    for (const root of roots) {
      result.push(root)
      for (const child of activeCategories) {
        if (child.parentId === root.id) result.push(child)
      }
    }
    for (const cat of activeCategories) {
      if (cat.parentId && !roots.some((r) => r.id === cat.parentId)) {
        result.push(cat)
      }
    }
    return result
  }, [activeCategories])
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
    () => activeAccounts.filter((a) => !a.parentId),
    [activeAccounts],
  )
  const accountNameMap = useMemo(() => {
    const rawMap = new Map(accounts.map((a) => [a.id, a]))
    const displayMap = new Map<string, string>()
    for (const acc of accounts) {
      const parent = acc.parentId ? rawMap.get(acc.parentId) : undefined
      displayMap.set(acc.id, parent ? `${parent.name} / ${acc.name}` : acc.name)
    }
    return displayMap
  }, [accounts])
  const orderedActiveAccounts = useMemo(() => {
    const roots = activeAccounts.filter((a) => !a.parentId)
    const result: Account[] = []
    for (const root of roots) {
      result.push(root)
      for (const child of activeAccounts) {
        if (child.parentId === root.id) result.push(child)
      }
    }
    for (const acc of activeAccounts) {
      if (acc.parentId && !roots.some((r) => r.id === acc.parentId)) {
        result.push(acc)
      }
    }
    return result
  }, [activeAccounts])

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

    const trySilentRestore = () => {
      if (cancelled) return
      if (!isGisLoaded()) {
        attempts += 1
        if (attempts < 10) {
          window.setTimeout(trySilentRestore, 500)
        }
        return
      }
      void requestGoogleAccessToken(config.clientId, { silent: true })
        .then((session) => {
          if (cancelled) return
          saveAuthSession(session)
          setGoogleAuthHistory(true)
          setAuthSession(session)
        })
        .catch(() => {
          // 若瀏覽器封鎖背景視窗或已登出 Google，將於下次使用者操作時自動連線
        })
    }

    const startTimer = window.setTimeout(trySilentRestore, 200)
    return () => {
      cancelled = true
      window.clearTimeout(startTimer)
    }
  }, [authSession, isSheetConfigured, config.clientId])

  const pendingTransactions = useMemo(
    () => transactions.filter((t) => !t.synced),
    [transactions],
  )

  const [todayLabelDate] = useState<string>(() => getTodayDateString())
  const [yesterdayLabelDate] = useState<string>(() => getYesterdayDateString())
  const [listMonth, setListMonth] = useState<string>(() => getTodayDateString().slice(0, 7))
  const [listFilterDate, setListFilterDate] = useState<string>('')
  const [listFilterAccountId, setListFilterAccountId] = useState<string>('')
  const [listFilterCategory, setListFilterCategory] = useState<string>('')
  const [pickerMode, setPickerMode] = useState<'category' | 'account' | 'toAccount' | null>(null)
  const [pickerSearch, setPickerSearch] = useState('')
  const [detailAccountId, setDetailAccountId] = useState<string>('')
  const [accDetailPeriodMode, setAccDetailPeriodMode] = useState<'month' | 'year'>('month')
  const [accDetailPeriodValue, setAccDetailPeriodValue] = useState<string>(() =>
    getTodayDateString().slice(0, 7),
  )
  const [detailCategoryId, setDetailCategoryId] = useState<string>('')
  const [catDetailPeriodMode, setCatDetailPeriodMode] = useState<'month' | 'year'>('month')
  const [catDetailPeriodValue, setCatDetailPeriodValue] = useState<string>(() =>
    getTodayDateString().slice(0, 7),
  )
  const [showAddAccountModal, setShowAddAccountModal] = useState(false)
  const [showAddCategoryModal, setShowAddCategoryModal] = useState(false)
  const [showAddTxModal, setShowAddTxModal] = useState(false)
  const [showRecurringModal, setShowRecurringModal] = useState(false)
  const [showAddRecurringForm, setShowAddRecurringForm] = useState(false)
  const [editingRecurringId, setEditingRecurringId] = useState<string | null>(null)
  const [recTxType, setRecTxType] = useState<TransactionType>('expense')
  const [recCategory, setRecCategory] = useState<string>(
    () => categoriesList.find((c) => c.txType === 'expense' && !c.isArchived)?.name || '餐飲',
  )
  const [recAmount, setRecAmount] = useState('')
  const [recAccountId, setRecAccountId] = useState<string>(
    () => accounts.find((a) => !a.isArchived)?.id || accounts[0]?.id || '',
  )
  const [recToAccountId, setRecToAccountId] = useState<string>(() => {
    const active = accounts.filter((a) => !a.isArchived)
    return active[1]?.id || active[0]?.id || ''
  })
  const [recDayOfMonth, setRecDayOfMonth] = useState('')
  const [recNote, setRecNote] = useState('')
  const recurringCheckInFlightRef = useRef(false)
  const startupRecurringDoneRef = useRef(false)
  const [calcTarget, setCalcTarget] = useState<'add' | 'edit' | null>(null)
  const [calcExpr, setCalcExpr] = useState('')
  const [confirmAction, setConfirmAction] = useState<'signOut' | 'clearCache' | null>(null)
  const [editingTx, setEditingTx] = useState<Transaction | null>(null)
  const [editTxDate, setEditTxDate] = useState('')
  const [editTxAmount, setEditTxAmount] = useState('')
  const [editTxCategory, setEditTxCategory] = useState('')
  const [editTxAccountId, setEditTxAccountId] = useState('')
  const [editTxToAccountId, setEditTxToAccountId] = useState('')
  const [editTxNote, setEditTxNote] = useState('')
  const todayDayBtnRef = useRef<HTMLButtonElement | null>(null)
  const [scrollToTodayTick, setScrollToTodayTick] = useState(0)

  useEffect(() => {
    if (scrollToTodayTick === 0 || tab !== 'list') return
    const timer = window.setTimeout(() => {
      todayDayBtnRef.current?.scrollIntoView({
        behavior: 'smooth',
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

  const monthDays = useMemo(() => {
    const [yStr, mStr] = listMonth.split('-')
    const year = Number(yStr) || 2026
    const month = Number(mStr) || 1
    const daysCount = new Date(year, month, 0).getDate()
    const weekdays = ['日', '一', '二', '三', '四', '五', '六']
    const days: Array<{ dateStr: string; dayNum: number; weekday: string; hasTx: boolean }> = []
    for (let d = 1; d <= daysCount; d += 1) {
      const dd = String(d).padStart(2, '0')
      const dateStr = `${listMonth}-${dd}`
      const wd = weekdays[new Date(year, month - 1, d).getDay()]
      days.push({
        dateStr,
        dayNum: d,
        weekday: wd,
        hasTx: txDateSet.has(dateStr),
      })
    }
    return days
  }, [listMonth, txDateSet])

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
    const names = new Set<string>()
    for (const c of categoriesList) {
      if (c.txType !== 'transfer') names.add(c.name)
    }
    for (const tx of transactions) {
      if (tx.category) names.add(tx.category)
    }
    return Array.from(names)
  }, [categoriesList, transactions])

  const groupedTransactions = useMemo(() => {
    let source = transactions
    if (listFilterDate) {
      source = source.filter((tx) => tx.date === listFilterDate)
    }
    if (listFilterAccountId) {
      const targetAcc = accounts.find((a) => a.id === listFilterAccountId)
      const childIds =
        targetAcc && !targetAcc.parentId
          ? accounts.filter((c) => c.parentId === targetAcc.id).map((c) => c.id)
          : []
      const scopeIds = new Set([listFilterAccountId, ...childIds])
      source = source.filter(
        (tx) =>
          scopeIds.has(tx.accountId) ||
          (tx.type === 'transfer' && Boolean(tx.toAccountId && scopeIds.has(tx.toAccountId))),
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
        const dailyExpense = items
          .filter((i) => i.type === 'expense')
          .reduce((sum, i) => sum + i.amount, 0)
        return { dateKey, label, items, dailyExpense }
      })
  }, [
    transactions,
    accounts,
    listFilterDate,
    listFilterAccountId,
    listFilterCategory,
    todayLabelDate,
    yesterdayLabelDate,
  ])

  const detailYearOptions = useMemo(() => {
    const currentYear = Number(todayLabelDate.slice(0, 4)) || 2026
    let minY = currentYear - 5
    let maxY = currentYear + 1
    for (const tx of transactions) {
      const y = Number(tx.date.slice(0, 4))
      if (Number.isFinite(y) && y > 1900 && y < 2200) {
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
    const years: string[] = []
    for (let y = maxY; y >= minY; y--) {
      years.push(String(y))
    }
    return years
  }, [todayLabelDate, transactions])

  const selectedAccountDetails = useMemo(() => {
    if (!detailAccountId) return null
    const target = accounts.find((a) => a.id === detailAccountId)
    if (!target) return null

    const childIds = target.parentId
      ? []
      : accounts.filter((a) => a.parentId === target.id).map((a) => a.id)
    const scopeIds = new Set([target.id, ...childIds])
    const periodPrefix =
      accDetailPeriodMode === 'year'
        ? accDetailPeriodValue.slice(0, 4)
        : accDetailPeriodValue.slice(0, 7)

    const items = transactions
      .filter(
        (tx) =>
          tx.date.startsWith(periodPrefix) &&
          (scopeIds.has(tx.accountId) ||
            (tx.type === 'transfer' && tx.toAccountId && scopeIds.has(tx.toAccountId))),
      )
      .sort((a, b) => b.date.localeCompare(a.date))

    let periodNet = 0
    for (const tx of items) {
      if (tx.type === 'income') {
        periodNet += tx.amount
      } else if (tx.type === 'expense') {
        periodNet -= tx.amount
      } else if (tx.type === 'transfer') {
        const fromInScope = scopeIds.has(tx.accountId)
        const toInScope = Boolean(tx.toAccountId && scopeIds.has(tx.toAccountId))
        if (fromInScope && !toInScope) periodNet -= tx.amount
        else if (!fromInScope && toInScope) periodNet += tx.amount
      }
    }

    return { account: target, scopeIds, items, periodNet }
  }, [detailAccountId, accDetailPeriodMode, accDetailPeriodValue, accounts, transactions])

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
    const periodPrefix =
      catDetailPeriodMode === 'year'
        ? catDetailPeriodValue.slice(0, 4)
        : catDetailPeriodValue.slice(0, 7)

    const items = transactions
      .filter(
        (tx) =>
          tx.date.startsWith(periodPrefix) &&
          tx.type === target.txType &&
          scopeNames.has(tx.category),
      )
      .sort((a, b) => b.date.localeCompare(a.date))

    const totalAmount = items.reduce((sum, tx) => sum + tx.amount, 0)
    return { category: target, items, totalAmount }
  }, [detailCategoryId, catDetailPeriodMode, catDetailPeriodValue, categoriesList, transactions])

  const accountBalances = useMemo(() => {
    const balances = new Map<string, number>()
    for (const acc of accounts) {
      balances.set(acc.id, acc.initialBalance)
    }
    for (const tx of transactions) {
      if (tx.type === 'transfer') {
        balances.set(tx.accountId, (balances.get(tx.accountId) ?? 0) - tx.amount)
        if (tx.toAccountId) {
          balances.set(tx.toAccountId, (balances.get(tx.toAccountId) ?? 0) + tx.amount)
        }
      } else {
        const prev = balances.get(tx.accountId) ?? 0
        balances.set(tx.accountId, tx.type === 'income' ? prev + tx.amount : prev - tx.amount)
      }
    }
    return balances
  }, [accounts, transactions])

  const accountSummary = useMemo(() => {
    let assets = 0
    let liabilities = 0
    for (const acc of accounts) {
      if (acc.isArchived) continue
      const bal = accountBalances.get(acc.id) ?? acc.initialBalance
      if (acc.type === 'liability') liabilities += bal
      else assets += bal
    }
    return { assets, liabilities, netWorth: assets + liabilities }
  }, [accounts, accountBalances])

  const updateConfig = (patch: Partial<SyncConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch }
      saveSyncConfig(next)
      return next
    })
  }

  const updateTransactions = (next: Transaction[]) => {
    setTransactions(next)
    saveTransactions(next)
  }

  const updateAccounts = (next: Account[]) => {
    setAccounts(next)
    saveAccounts(next)
  }

  const updateCategories = (next: CategoryItem[]) => {
    setCategoriesList(next)
    saveCategories(next)
  }

  const updateRecurringRules = (next: RecurringRule[]) => {
    setRecurringRules(next)
    saveRecurringRules(next)
  }

  const processDueRecurringRules = async (
    rulesList: RecurringRule[],
    txList: Transaction[],
    session: AuthSession | null,
    sheetId: string,
    txSheetName: string,
    recSheetName: string,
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
      const todayStr = getTodayDateString()
      const currentMonth = todayStr.slice(0, 7)
      const nowIso = new Date().toISOString()

      const newTxs: Transaction[] = []
      const updatedRuleIds = new Set<string>()

      for (const rule of rulesList) {
        if (!rule.isActive) continue
        if (!rule.dayOfMonth) continue
        if (rule.amount <= 0 || !rule.accountId) continue
        if (rule.txType === 'transfer' && (!rule.toAccountId || rule.toAccountId === rule.accountId)) {
          continue
        }
        if (rule.lastPostedMonth === currentMonth) continue

        const scheduledDate = getScheduledDateForMonth(currentMonth, rule.dayOfMonth)
        if (scheduledDate > todayStr) continue

        const alreadyPosted =
          txList.some((tx) => tx.relatedId === rule.id && tx.date.startsWith(currentMonth)) ||
          newTxs.some((tx) => tx.relatedId === rule.id && tx.date.startsWith(currentMonth))
        if (alreadyPosted) {
          updatedRuleIds.add(rule.id)
          continue
        }

        const txKind: TxIdKind =
          rule.txType === 'income' ? 'INC' : rule.txType === 'transfer' ? 'TRF' : 'EXP'
        newTxs.push({
          id: generateTransactionId(scheduledDate, txKind),
          date: scheduledDate,
          type: rule.txType,
          category: rule.txType === 'transfer' ? '轉帳' : rule.category,
          amount: rule.amount,
          accountId: rule.accountId,
          toAccountId: rule.txType === 'transfer' ? rule.toAccountId || '' : '',
          note: rule.note ? `[固定] ${rule.note}` : '[固定收支]',
          createdAt: nowIso,
          relatedId: rule.id,
          synced: false,
        })
        updatedRuleIds.add(rule.id)
      }

      if (newTxs.length === 0 && updatedRuleIds.size === 0) {
        return { postedCount: 0, updatedTransactions: txList, updatedRules: rulesList }
      }

      const nextRules = rulesList.map((r) =>
        updatedRuleIds.has(r.id) ? { ...r, lastPostedMonth: currentMonth } : r,
      )
      let nextTxs = [...newTxs, ...txList]

      updateRecurringRules(nextRules)
      updateTransactions(nextTxs)

      if (session && sheetId.trim()) {
        try {
          if (newTxs.length > 0) {
            await appendTransactionsToSheet(
              session.accessToken,
              sheetId.trim(),
              txSheetName.trim() || 'Transactions',
              newTxs,
            )
            const postedIds = new Set(newTxs.map((t) => t.id))
            nextTxs = nextTxs.map((t) => (postedIds.has(t.id) ? { ...t, synced: true } : t))
            updateTransactions(nextTxs)
          }
          await syncRecurringToSheet(
            session.accessToken,
            sheetId.trim(),
            recSheetName.trim() || 'Recurring',
            nextRules,
          )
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
    const firstActive = categoriesList.find((c) => c.txType === nextType && !c.isArchived)
    setCategory(firstActive?.name || '')
  }

  const handleGoogleSignIn = async () => {
    setNotice(null)
    setBusy(true)
    try {
      const session = await requestGoogleAccessToken(config.clientId)
      saveAuthSession(session)
      setGoogleAuthHistory(true)
      setAuthSession(session)

      const sheet = await findOrCreateSyncPennySpreadsheet(
        session.accessToken,
        'SyncPenny 帳本',
        config.sheetName || 'Transactions',
        config.accountsSheetName || 'Accounts',
        config.categoriesSheetName || 'Categories',
        config.recurringSheetName || 'Recurring',
      )

      updateConfig({
        spreadsheetId: sheet.spreadsheetId,
        spreadsheetTitle: sheet.spreadsheetTitle,
        sheetName: sheet.sheetName,
        accountsSheetName: sheet.accountsSheetName,
        categoriesSheetName: sheet.categoriesSheetName,
        recurringSheetName: sheet.recurringSheetName,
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
        setCategory(freshCategories.find((c) => c.txType === 'expense')?.name || '')
        setNotice({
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
        if (remoteAccounts.length > 0) {
          updateAccounts(remoteAccounts)
        } else {
          await syncAccountsToSheet(
            session.accessToken,
            sheet.spreadsheetId,
            sheet.accountsSheetName,
            accounts,
          )
        }
        if (remoteCategories.length > 0) {
          updateCategories(remoteCategories)
        } else {
          await syncCategoriesToSheet(
            session.accessToken,
            sheet.spreadsheetId,
            sheet.categoriesSheetName,
            categoriesList,
          )
        }
        const effectiveRules = remoteRecurring.length > 0 ? remoteRecurring : recurringRules
        if (remoteRecurring.length > 0) {
          updateRecurringRules(remoteRecurring)
        } else if (recurringRules.length > 0) {
          await syncRecurringToSheet(
            session.accessToken,
            sheet.spreadsheetId,
            sheet.recurringSheetName,
            recurringRules,
          )
        }

        const remoteIds = new Set(remoteTx.map((r) => r.id))
        const localPendingOnly = transactions.filter((t) => !t.synced && !remoteIds.has(t.id))
        const merged = [...localPendingOnly, ...remoteTx.reverse()]
        updateTransactions(merged)

        const recResult = await processDueRecurringRules(
          effectiveRules,
          merged,
          session,
          sheet.spreadsheetId,
          sheet.sheetName,
          sheet.recurringSheetName,
        )
        setNotice({
          kind: 'success',
          text:
            `已登入 Google 並自動連結試算表「${sheet.spreadsheetTitle}」，設定完成！` +
            (recResult.postedCount > 0
              ? ` 已自動補登 ${recResult.postedCount} 筆固定收支。`
              : ''),
        })
      }
    } catch (err) {
      setNotice({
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
    setNotice({ kind: 'info', text: '已清除本次登入工作階段' })
  }

  const handleClearLocalCache = () => {
    if (authSession?.accessToken) {
      revokeGoogleAccessToken(authSession.accessToken)
    }
    clearAllLocalData()
    const freshAccounts = createDefaultAccounts()
    const freshCategories = createDefaultCategories()
    setAuthSession(null)
    setTransactions([])
    setAccounts(freshAccounts)
    setCategoriesList(freshCategories)
    setRecurringRules([])
    setConfig(loadSyncConfig())
    setAccountId(freshAccounts[0]?.id || '')
    setToAccountId(freshAccounts[0]?.id || '')
    setCategory(freshCategories.find((c) => c.txType === 'expense')?.name || '')
    setNotice({
      kind: 'info',
      text: '已清除本機快取並重設為初始狀態，請重新點擊 Google 登入以建立或連結帳本。',
    })
  }

  const syncPendingToGoogle = async (targetList?: Transaction[]) => {
    const list = targetList ?? transactions
    const pending = list.filter((t) => !t.synced)
    if (pending.length === 0) return

    if (!config.spreadsheetId.trim()) {
      setNotice({ kind: 'error', text: '尚未設定目標 Google Sheet，請先到「設定」完成連線' })
      return
    }

    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      setNotice({ kind: 'error', text: 'Google 授權已過期或尚未登入，請到「設定」重新授權後再同步' })
      return
    }

    setBusy(true)
    try {
      await appendTransactionsToSheet(
        activeSession.accessToken,
        config.spreadsheetId.trim(),
        config.sheetName.trim() || 'Transactions',
        pending,
      )
      const pendingIds = new Set(pending.map((p) => p.id))
      const updated = list.map((item) =>
        pendingIds.has(item.id) ? { ...item, synced: true } : item,
      )
      updateTransactions(updated)
      setNotice({
        kind: 'success',
        text: `已成功同步 ${pending.length} 筆紀錄至 Google Sheet！`,
      })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '同步失敗，資料仍安全保存在本地',
      })
    } finally {
      setBusy(false)
    }
  }

  const pullFromSheet = async (silent = false) => {
    if (!config.spreadsheetId.trim()) {
      if (!silent) {
        setNotice({ kind: 'error', text: '請先登入 Google 並設定試算表' })
      }
      return
    }
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      if (!silent) {
        setNotice({ kind: 'error', text: 'Google 授權已過期或尚未登入，請到「設定」重新授權' })
      }
      return
    }
    setBusy(true)
    if (!silent) setNotice(null)
    try {
      const [remoteTx, remoteAccounts, remoteCategories, remoteRecurring] = await Promise.all([
        fetchTransactionsFromSheet(
          activeSession.accessToken,
          config.spreadsheetId.trim(),
          config.sheetName.trim() || 'Transactions',
        ),
        fetchAccountsFromSheet(
          activeSession.accessToken,
          config.spreadsheetId.trim(),
          config.accountsSheetName.trim() || 'Accounts',
        ),
        fetchCategoriesFromSheet(
          activeSession.accessToken,
          config.spreadsheetId.trim(),
          config.categoriesSheetName.trim() || 'Categories',
        ),
        fetchRecurringFromSheet(
          activeSession.accessToken,
          config.spreadsheetId.trim(),
          config.recurringSheetName?.trim() || 'Recurring',
        ),
      ])

      if (remoteAccounts.length > 0) {
        updateAccounts(remoteAccounts)
      }
      if (remoteCategories.length > 0) {
        updateCategories(remoteCategories)
      }
      const effectiveRules = remoteRecurring.length > 0 ? remoteRecurring : recurringRules
      if (remoteRecurring.length > 0) {
        updateRecurringRules(remoteRecurring)
      }

      const remoteIds = new Set(remoteTx.map((r) => r.id))
      const localPendingOnly = transactions.filter((t) => !t.synced && !remoteIds.has(t.id))
      const merged = [...localPendingOnly, ...remoteTx.reverse()]
      updateTransactions(merged)

      const recResult = await processDueRecurringRules(
        effectiveRules,
        merged,
        activeSession,
        config.spreadsheetId.trim(),
        config.sheetName.trim() || 'Transactions',
        config.recurringSheetName?.trim() || 'Recurring',
      )

      if (!silent) {
        setNotice({
          kind: 'success',
          text:
            `已從 Google Sheet 讀取 ${remoteTx.length} 筆紀錄` +
            (recResult.postedCount > 0
              ? `，並自動補登 ${recResult.postedCount} 筆固定收支`
              : ''),
        })
      } else if (recResult.postedCount > 0) {
        setNotice({
          kind: 'success',
          text: `已自動補登 ${recResult.postedCount} 筆固定收支並同步至 Google Sheet`,
        })
      }
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '讀取試算表失敗',
      })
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
        void pullFromSheet(true)
      }, 0)
      return () => window.clearTimeout(timer)
    }
    startupRecurringDoneRef.current = true
    const timer = window.setTimeout(() => {
      void processDueRecurringRules(recurringRules, transactions, null, '', '', '').then((res) => {
        if (res.postedCount > 0) {
          setNotice({
            kind: 'success',
            text: `已自動補登 ${res.postedCount} 筆固定收支（尚待連線同步）`,
          })
        }
      })
    }, 0)
    return () => window.clearTimeout(timer)
  })

  const handleSaveRecurringRule = async (e: React.FormEvent) => {
    e.preventDefault()
    const parsedAmount = Number(recAmount)
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setNotice({ kind: 'error', text: '請輸入大於 0 的固定金額' })
      return
    }
    const trimmedDay = recDayOfMonth.trim()
    let parsedDay: number | null = null
    if (trimmedDay !== '') {
      const dayNum = Math.floor(Number(trimmedDay))
      if (!Number.isFinite(dayNum) || dayNum < 1 || dayNum > 31) {
        setNotice({ kind: 'error', text: '每月入帳日需為 1 到 31 之間的整數，或留空僅手動觸發' })
        return
      }
      parsedDay = dayNum
    }
    const sourceAccId = recAccountId || activeAccounts[0]?.id || accounts[0]?.id || ''
    if (!sourceAccId) {
      setNotice({ kind: 'error', text: '請選擇帳戶' })
      return
    }
    if (recTxType === 'transfer') {
      if (!recToAccountId) {
        setNotice({ kind: 'error', text: '請選擇轉入帳戶' })
        return
      }
      if (sourceAccId === recToAccountId) {
        setNotice({ kind: 'error', text: '轉出帳戶與轉入帳戶不能相同' })
        return
      }
    }
    const chosenCat =
      recTxType === 'transfer'
        ? '轉帳'
        : categoriesList.find((c) => c.txType === recTxType && !c.isArchived && c.name === recCategory)
            ?.name ||
          categoriesList.find((c) => c.txType === recTxType && !c.isArchived)?.name ||
          '其他'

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
                toAccountId: recTxType === 'transfer' ? recToAccountId : '',
                dayOfMonth: parsedDay,
                note: recNote.trim(),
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
            toAccountId: recTxType === 'transfer' ? recToAccountId : '',
            dayOfMonth: parsedDay,
            note: recNote.trim(),
            lastPostedMonth: '',
            isActive: true,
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
      try {
        await syncRecurringToSheet(
          activeSession.accessToken,
          config.spreadsheetId.trim(),
          config.recurringSheetName?.trim() || 'Recurring',
          nextRules,
        )
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '固定收支規則同步失敗，已暫存於本機',
        })
        return
      }
    }

    const recResult = await processDueRecurringRules(
      nextRules,
      transactions,
      activeSession,
      config.spreadsheetId.trim(),
      config.sheetName.trim() || 'Transactions',
      config.recurringSheetName?.trim() || 'Recurring',
    )
    setNotice({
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
    if (rule.amount <= 0 || !rule.accountId) {
      setNotice({ kind: 'error', text: '此規則金額或帳戶無效，請先編輯修正' })
      return
    }
    if (rule.txType === 'transfer' && (!rule.toAccountId || rule.toAccountId === rule.accountId)) {
      setNotice({ kind: 'error', text: '此轉帳規則的轉入帳戶無效，請先編輯修正' })
      return
    }

    const todayStr = getTodayDateString()
    const currentMonth = todayStr.slice(0, 7)
    const nowIso = new Date().toISOString()
    const txKind: TxIdKind =
      rule.txType === 'income' ? 'INC' : rule.txType === 'transfer' ? 'TRF' : 'EXP'
    const newTx: Transaction = {
      id: generateTransactionId(todayStr, txKind),
      date: todayStr,
      type: rule.txType,
      category: rule.txType === 'transfer' ? '轉帳' : rule.category,
      amount: rule.amount,
      accountId: rule.accountId,
      toAccountId: rule.txType === 'transfer' ? rule.toAccountId || '' : '',
      note: rule.note ? `[固定] ${rule.note}` : '[固定收支]',
      createdAt: nowIso,
      relatedId: rule.id,
      synced: false,
    }

    let nextTxs = [newTx, ...transactions]
    const nextRules = recurringRules.map((r) =>
      r.id === rule.id ? { ...r, lastPostedMonth: currentMonth } : r,
    )
    updateTransactions(nextTxs)
    updateRecurringRules(nextRules)

    let syncedToCloud = false
    if (config.spreadsheetId.trim()) {
      const activeSession = await ensureGoogleAuthSession()
      if (activeSession) {
        try {
          await appendTransactionsToSheet(
            activeSession.accessToken,
            config.spreadsheetId.trim(),
            config.sheetName.trim() || 'Transactions',
            [newTx],
          )
          nextTxs = nextTxs.map((t) => (t.id === newTx.id ? { ...t, synced: true } : t))
          updateTransactions(nextTxs)
          await syncRecurringToSheet(
            activeSession.accessToken,
            config.spreadsheetId.trim(),
            config.recurringSheetName?.trim() || 'Recurring',
            nextRules,
          )
          syncedToCloud = true
        } catch {
          // 已保存於本地待同步
        }
      }
    }

    const title = rule.txType === 'transfer' ? '轉帳' : rule.category
    setNotice({
      kind: 'success',
      text:
        `已依今日 (${todayStr}) 登錄「${title}」$${rule.amount.toLocaleString()}` +
        (syncedToCloud ? '並同步至 Google Sheet！' : '（已暫存於本機）'),
    })
  }

  const handleToggleRecurringRule = async (ruleId: string) => {
    const nextRules = recurringRules.map((r) =>
      r.id === ruleId ? { ...r, isActive: !r.isActive } : r,
    )
    updateRecurringRules(nextRules)
    if (config.spreadsheetId.trim()) {
      const activeSession = await ensureGoogleAuthSession()
      if (activeSession) {
        try {
          await syncRecurringToSheet(
            activeSession.accessToken,
            config.spreadsheetId.trim(),
            config.recurringSheetName?.trim() || 'Recurring',
            nextRules,
          )
        } catch (err) {
          setNotice({
            kind: 'error',
            text: err instanceof Error ? err.message : '同步固定收支狀態失敗',
          })
        }
      }
    }
  }

  const handleDeleteRecurringRule = async (ruleId: string) => {
    const nextRules = recurringRules.filter((r) => r.id !== ruleId)
    updateRecurringRules(nextRules)
    if (config.spreadsheetId.trim()) {
      const activeSession = await ensureGoogleAuthSession()
      if (activeSession) {
        try {
          await syncRecurringToSheet(
            activeSession.accessToken,
            config.spreadsheetId.trim(),
            config.recurringSheetName?.trim() || 'Recurring',
            nextRules,
          )
        } catch (err) {
          setNotice({
            kind: 'error',
            text: err instanceof Error ? err.message : '刪除同步失敗',
          })
        }
      }
    }
    setNotice({ kind: 'info', text: '已刪除固定收支規則' })
  }

  const handleSelectTab = (nextTab: Tab) => {
    setTab(nextTab)
    if (isSheetConfigured) {
      if (nextTab === 'list') {
        void pullFromSheet(true)
      } else if (!isAuthValid) {
        void ensureGoogleAuthSession()
      }
    }
  }

  const handleAddTransaction = async (e: React.FormEvent) => {
    e.preventDefault()
    const parsedAmount = Number(amountInput)
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setNotice({ kind: 'error', text: '請輸入大於 0 的金額' })
      return
    }

    const sourceAccountId = accountId || activeAccounts[0]?.id || accounts[0]?.id || ''
    let parsedFee = 0
    if (txType === 'transfer') {
      if (!toAccountId) {
        setNotice({ kind: 'error', text: '請選擇轉入帳戶' })
        return
      }
      if (sourceAccountId === toAccountId) {
        setNotice({ kind: 'error', text: '轉出帳戶與轉入帳戶不能相同' })
        return
      }
      if (feeInput.trim()) {
        parsedFee = Number(feeInput)
        if (!Number.isFinite(parsedFee) || parsedFee < 0) {
          setNotice({ kind: 'error', text: '手續費必須為大於或等於 0 的數字' })
          return
        }
      }
    }

    const selectedCategory =
      txType === 'transfer'
        ? '轉帳'
        : activeCategories.find((c) => c.name === category)?.name || activeCategories[0]?.name
    if (!selectedCategory) {
      setNotice({ kind: 'error', text: '目前沒有可用的分類，請先到「分類」頁新增或啟用分類' })
      return
    }

    const nowIso = new Date().toISOString()
    const txKind: TxIdKind =
      txType === 'income' ? 'INC' : txType === 'transfer' ? 'TRF' : 'EXP'
    const mainTxId = generateTransactionId(date, txKind)
    const newTx: Transaction = {
      id: mainTxId,
      date,
      type: txType,
      category: selectedCategory,
      amount: parsedAmount,
      accountId: sourceAccountId,
      toAccountId: txType === 'transfer' ? toAccountId : '',
      note: note.trim(),
      createdAt: nowIso,
      relatedId: '',
      synced: false,
    }

    const createdItems: Transaction[] = [newTx]
    if (txType === 'transfer' && parsedFee > 0) {
      const toAccName = accountNameMap.get(toAccountId) || toAccountId
      const feeNote = note.trim()
        ? `轉帳至 ${toAccName} 手續費 · ${note.trim()}`
        : `轉帳至 ${toAccName} 手續費`
      createdItems.push({
        id: generateTransactionId(date, 'FEE'),
        date,
        type: 'expense',
        category: '手續費',
        amount: parsedFee,
        accountId: sourceAccountId,
        toAccountId: '',
        note: feeNote,
        createdAt: nowIso,
        relatedId: mainTxId,
        synced: false,
      })
    }

    const nextList = [...createdItems, ...transactions]
    updateTransactions(nextList)
    setAmountInput('')
    setFeeInput('')
    setNote('')
    setShowAddTxModal(false)

    if (isSheetConfigured) {
      await syncPendingToGoogle(nextList)
    } else {
      setNotice({
        kind: 'info',
        text: '已先儲存於本地！完成 Google Sheet 連線後可一鍵同步。',
      })
    }
  }

  const pushAccountsIfConnected = async (nextAccounts: Account[], successText: string) => {
    if (!config.spreadsheetId.trim()) {
      setNotice({ kind: 'info', text: `${successText}（尚未連線 Google，已先存於本機）` })
      return
    }
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      setNotice({ kind: 'info', text: `${successText}（Google 授權已過期，已先存於本機）` })
      return
    }
    setBusy(true)
    try {
      await syncAccountsToSheet(
        activeSession.accessToken,
        config.spreadsheetId.trim(),
        config.accountsSheetName.trim() || 'Accounts',
        nextAccounts,
      )
      setNotice({ kind: 'success', text: `${successText}，已同步至 Google Sheet` })
    } catch (err) {
      setNotice({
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
      setNotice({ kind: 'error', text: '請輸入帳戶名稱' })
      return
    }
    const parsedInitial = Number(accInitialBalance)
    const parentAcc = accParentId ? parentAccounts.find((p) => p.id === accParentId) : undefined
    const newAcc: Account = {
      id: generateAccountId(),
      name: trimmedName,
      parentId: parentAcc ? parentAcc.id : '',
      type: parentAcc ? parentAcc.type : accType,
      initialBalance: Number.isFinite(parsedInitial) ? parsedInitial : 0,
      currency: 'TWD',
      isArchived: false,
      note: accNote.trim(),
    }

    const nextAccounts = [...accounts, newAcc]
    updateAccounts(nextAccounts)
    setAccName('')
    setAccParentId('')
    setAccType('asset')
    setAccInitialBalance('0')
    setAccNote('')
    setShowAddAccountModal(false)
    await pushAccountsIfConnected(nextAccounts, `已新增帳戶「${trimmedName}」`)
  }

  const openEditTransactionModal = (tx: Transaction) => {
    setEditingTx(tx)
    setEditTxDate(tx.date)
    setEditTxAmount(String(tx.amount))
    setEditTxCategory(tx.category)
    setEditTxAccountId(tx.accountId)
    setEditTxToAccountId(tx.toAccountId || '')
    setEditTxNote(tx.note || '')
  }

  const handleSaveEditedTransaction = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingTx) return
    const parsedAmount = Number(editTxAmount)
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setNotice({ kind: 'error', text: '請輸入大於 0 的金額' })
      return
    }
    if (editingTx.type === 'transfer') {
      if (!editTxToAccountId) {
        setNotice({ kind: 'error', text: '請選擇轉入帳戶' })
        return
      }
      if (editTxAccountId === editTxToAccountId) {
        setNotice({ kind: 'error', text: '轉出帳戶與轉入帳戶不能相同' })
        return
      }
    }

    const updatedTx: Transaction = {
      ...editingTx,
      date: editTxDate,
      amount: parsedAmount,
      category: editingTx.type === 'transfer' ? '轉帳' : editTxCategory.trim() || editingTx.category,
      accountId: editTxAccountId,
      toAccountId: editingTx.type === 'transfer' ? editTxToAccountId : '',
      note: editTxNote.trim(),
    }

    if (!updatedTx.synced || !config.spreadsheetId.trim()) {
      const nextList = transactions.map((t) => (t.id === updatedTx.id ? updatedTx : t))
      updateTransactions(nextList)
      setEditingTx(null)
      setNotice({ kind: 'success', text: '已更新本機交易紀錄' })
      return
    }

    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      const localUnsynced = { ...updatedTx, synced: false }
      const nextList = transactions.map((t) => (t.id === localUnsynced.id ? localUnsynced : t))
      updateTransactions(nextList)
      setEditingTx(null)
      setNotice({ kind: 'info', text: 'Google 授權已過期，已先更新本機紀錄' })
      return
    }

    setBusy(true)
    try {
      const updatedRemote = await updateTransactionInSheet(
        activeSession.accessToken,
        config.spreadsheetId.trim(),
        config.sheetName.trim() || 'Transactions',
        updatedTx,
      )
      const finalTx = updatedRemote ? { ...updatedTx, synced: true } : { ...updatedTx, synced: false }
      const nextList = transactions.map((t) => (t.id === finalTx.id ? finalTx : t))
      updateTransactions(nextList)
      setEditingTx(null)
      setNotice({
        kind: updatedRemote ? 'success' : 'info',
        text: updatedRemote
          ? '已更新交易紀錄並同步至 Google Sheet'
          : '試算表中找不到原紀錄，已更新於本機',
      })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '更新試算表失敗',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleToggleArchiveAccount = async (acc: Account) => {
    const nextAccounts = accounts.map((item) =>
      item.id === acc.id ? { ...item, isArchived: !item.isArchived } : item,
    )
    updateAccounts(nextAccounts)
    await pushAccountsIfConnected(
      nextAccounts,
      acc.isArchived ? `已啟用帳戶「${acc.name}」` : `已封存帳戶「${acc.name}」`,
    )
  }

  const handleSaveRenameAccount = async (target: Account) => {
    const trimmed = editingAccName.trim()
    if (!trimmed) {
      setNotice({ kind: 'error', text: '帳戶名稱不能為空' })
      return
    }
    if (trimmed === target.name) {
      setEditingAccId(null)
      return
    }
    const duplicated = accounts.some(
      (a) =>
        a.id !== target.id &&
        (a.parentId || '') === (target.parentId || '') &&
        a.name === trimmed,
    )
    if (duplicated) {
      setNotice({ kind: 'error', text: '已有相同名稱的帳戶' })
      return
    }

    const nextAccounts = accounts.map((a) =>
      a.id === target.id ? { ...a, name: trimmed } : a,
    )
    updateAccounts(nextAccounts)
    setEditingAccId(null)
    await pushAccountsIfConnected(nextAccounts, `已將帳戶「${target.name}」更名為「${trimmed}」`)
  }

  const pushCategoriesIfConnected = async (nextCategories: CategoryItem[], successText: string) => {
    if (!config.spreadsheetId.trim()) {
      setNotice({ kind: 'info', text: `${successText}（尚未連線 Google，已先存於本機）` })
      return
    }
    const activeSession = await ensureGoogleAuthSession()
    if (!activeSession) {
      setNotice({ kind: 'info', text: `${successText}（Google 授權已過期，已先存於本機）` })
      return
    }
    setBusy(true)
    try {
      await syncCategoriesToSheet(
        activeSession.accessToken,
        config.spreadsheetId.trim(),
        config.categoriesSheetName.trim() || 'Categories',
        nextCategories,
      )
      setNotice({ kind: 'success', text: `${successText}，已同步至 Google Sheet` })
    } catch (err) {
      setNotice({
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
      setNotice({ kind: 'error', text: '請輸入分類名稱' })
      return
    }
    const duplicated = categoriesList.some(
      (c) => c.txType === catManageType && c.name === trimmed,
    )
    if (duplicated) {
      setNotice({ kind: 'error', text: `「${TX_TYPE_LABELS[catManageType]}」已有相同名稱的分類` })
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
    if (txType === catManageType && !category) {
      setCategory(trimmed)
    }
    await pushCategoriesIfConnected(nextCategories, `已新增分類「${trimmed}」`)
  }

  const handleSaveRenameCategory = async (target: CategoryItem) => {
    const trimmed = editingCatName.trim()
    if (!trimmed) {
      setNotice({ kind: 'error', text: '分類名稱不能為空' })
      return
    }
    if (trimmed === target.name) {
      setEditingCatId(null)
      return
    }
    const duplicated = categoriesList.some(
      (c) => c.id !== target.id && c.txType === target.txType && c.name === trimmed,
    )
    if (duplicated) {
      setNotice({ kind: 'error', text: `「${TX_TYPE_LABELS[target.txType]}」已有相同名稱的分類` })
      return
    }

    const nextCategories = categoriesList.map((c) =>
      c.id === target.id ? { ...c, name: trimmed } : c,
    )
    updateCategories(nextCategories)

    let localUpdatedCount = 0
    const nextTransactions = transactions.map((tx) => {
      if (tx.type === target.txType && tx.category === target.name) {
        localUpdatedCount += 1
        return { ...tx, category: trimmed }
      }
      return tx
    })
    if (localUpdatedCount > 0) {
      updateTransactions(nextTransactions)
    }

    if (txType === target.txType && category === target.name) {
      setCategory(trimmed)
    }
    setEditingCatId(null)

    const activeSession = config.spreadsheetId.trim() ? await ensureGoogleAuthSession() : null
    if (!activeSession || !config.spreadsheetId.trim()) {
      setNotice({
        kind: 'info',
        text: `已將「${target.name}」更名為「${trimmed}」（本機更新 ${localUpdatedCount} 筆紀錄，尚未連線 Google）`,
      })
      return
    }

    setBusy(true)
    try {
      await syncCategoriesToSheet(
        activeSession.accessToken,
        config.spreadsheetId.trim(),
        config.categoriesSheetName.trim() || 'Categories',
        nextCategories,
      )
      const remoteUpdatedCount = await renameCategoryInTransactionsSheet(
        activeSession.accessToken,
        config.spreadsheetId.trim(),
        config.sheetName.trim() || 'Transactions',
        target.txType,
        target.name,
        trimmed,
      )
      setNotice({
        kind: 'success',
        text: `已將「${target.name}」更名為「${trimmed}」，並同步更新試算表內 ${remoteUpdatedCount} 筆既有紀錄`,
      })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '分類更名同步失敗',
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
      const fallback = nextCategories.find((c) => c.txType === cat.txType && !c.isArchived)
      setCategory(fallback?.name || '')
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
                  : 'Google 帳戶設定'}
          </span>
        </div>
        <span className={`status-pill ${isAuthValid && isSheetConfigured ? 'connected' : 'disconnected'}`}>
          {isAuthValid && isSheetConfigured
            ? 'Google 已連線'
            : pendingTransactions.length > 0
              ? `待同步 ${pendingTransactions.length} 筆`
              : '未連線 Google'}
        </span>
      </header>

      {notice && (
        <div className={`banner ${notice.kind}`} role="status">
          <span>{notice.text}</span>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => setNotice(null)}
          >
            關閉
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
                className="btn btn-outline btn-sm"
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
                className="btn btn-outline btn-sm"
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
                onClick={() => {
                  setListMonth(todayLabelDate.slice(0, 7))
                  setListFilterDate(todayLabelDate)
                  setScrollToTodayTick((n) => n + 1)
                }}
              >
                今天
              </button>
              <button
                type="button"
                className={`icon-btn ${listFilterDate === '' ? 'active' : ''}`}
                title="顯示全部明細"
                aria-label="顯示全部明細"
                onClick={() => setListFilterDate('')}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
                </svg>
              </button>
              {pendingTransactions.length > 0 && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => syncPendingToGoogle()}
                >
                  同步 ({pendingTransactions.length})
                </button>
              )}
              {isAuthValid && isSheetConfigured && (
                <button
                  type="button"
                  className="icon-btn"
                  title="重新同步"
                  aria-label="重新同步"
                  disabled={busy}
                  onClick={() => pullFromSheet(false)}
                >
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

          <div className="cw-date-strip" role="tablist" aria-label="CWMoney 日期捲軸">
            {monthDays.map((d) => {
              const isActive = listFilterDate === d.dateStr
              const isTodayCell = d.dateStr === todayLabelDate
              return (
                <button
                  key={d.dateStr}
                  ref={isTodayCell ? todayDayBtnRef : undefined}
                  type="button"
                  className={`cw-day-cell ${isActive ? 'active' : ''}`}
                  onClick={() => setListFilterDate(isActive ? '' : d.dateStr)}
                >
                  <span className="cw-day-week">{d.weekday}</span>
                  <span className="cw-day-num">{d.dayNum}</span>
                  <span className={`cw-day-dot ${d.hasTx ? '' : 'empty'}`} />
                </button>
              )
            })}
          </div>

          <div className="row-2">
            <select
              aria-label="依帳戶篩選"
              className="select"
              style={{ height: '38px', fontSize: '0.82rem' }}
              value={listFilterAccountId}
              onChange={(e) => setListFilterAccountId(e.target.value)}
            >
              <option value="">全部帳戶</option>
              {orderedActiveAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.parentId ? `↳ ${accountNameMap.get(acc.id)}` : acc.name}
                </option>
              ))}
            </select>
            <select
              aria-label="依分類篩選"
              className="select"
              style={{ height: '38px', fontSize: '0.82rem' }}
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
              {listFilterDate || listFilterAccountId || listFilterCategory
                ? '目前篩選條件下沒有交易紀錄'
                : '目前還沒有記帳資料，快去記下第一筆吧！'}
            </p>
          ) : (
            <div className="tx-list">
              {groupedTransactions.map((group) => (
                <div key={group.dateKey} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div className="date-group-header">
                    <span>{group.label}</span>
                    {group.dailyExpense > 0 && (
                      <span>支出 -${group.dailyExpense.toLocaleString()}</span>
                    )}
                  </div>
                  {group.items.map((tx) => {
                    const accountLabel =
                      tx.type === 'transfer'
                        ? `${accountNameMap.get(tx.accountId) || tx.accountId} → ${accountNameMap.get(tx.toAccountId || '') || tx.toAccountId || ''}`
                        : accountNameMap.get(tx.accountId) || tx.accountId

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
                            ${tx.amount.toLocaleString()}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'accounts' && (
        <>
          <section className="hero-card hero-card-compact">
            <div className="hero-split">
              <div className="hero-split-main">
                <div className="hero-label">淨資產</div>
                <div className="hero-amount">
                  {accountSummary.netWorth < 0 ? '-' : ''}$
                  {Math.abs(accountSummary.netWorth).toLocaleString()}
                </div>
              </div>
              <div className="hero-split-side">
                <div className="hero-stat-row">
                  <span className="hero-stat-label">資產</span>
                  <span className="hero-stat-val income">${accountSummary.assets.toLocaleString()}</span>
                </div>
                <div className="hero-stat-row">
                  <span className="hero-stat-label">負債</span>
                  <span className="hero-stat-val expense">
                    ${accountSummary.liabilities.toLocaleString()}
                  </span>
                </div>
              </div>
            </div>
          </section>

          <section className="card">
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <div className="segmented segmented-2" style={{ flex: 1 }}>
                <button
                  type="button"
                  className={accViewType === 'asset' ? 'active income' : ''}
                  onClick={() => setAccViewType('asset')}
                >
                  資產
                </button>
                <button
                  type="button"
                  className={accViewType === 'liability' ? 'active expense' : ''}
                  onClick={() => setAccViewType('liability')}
                >
                  負債
                </button>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setAccParentId('')
                  setAccType(accViewType)
                  setShowAddAccountModal(true)
                }}
              >
                +帳戶
              </button>
            </div>

            {accounts.filter((acc) => !acc.parentId && acc.type === accViewType).length === 0 ? (
              <p className="helper">
                目前還沒有{ACCOUNT_TYPE_LABELS[accViewType]}帳戶，點擊右上方「+ 新增帳戶」建立。
              </p>
            ) : (
            <div className="tx-list">
              {accounts
                .filter((acc) => !acc.parentId && acc.type === accViewType)
                .map((parent) => {
                  const children = accounts.filter((c) => c.parentId === parent.id)
                  const ownBalance = accountBalances.get(parent.id) ?? parent.initialBalance
                  const childrenTotal = children.reduce(
                    (sum, c) => sum + (accountBalances.get(c.id) ?? c.initialBalance),
                    0,
                  )
                  const physicalTotal = ownBalance + childrenTotal

                  return (
                    <div key={parent.id} className="account-group">
                      <div
                        className="account-group-main"
                        onClick={() => {
                          setEditingAccId(null)
                          setAccDetailPeriodMode('month')
                          setAccDetailPeriodValue(todayLabelDate.slice(0, 7))
                          setDetailAccountId(parent.id)
                        }}
                      >
                        <div className="tx-left" style={{ flex: 1 }}>
                          <div className="tx-title">
                            <span>{parent.name}</span>
                            <span
                              className={`badge ${parent.type === 'liability' ? 'pending' : 'synced'}`}
                            >
                              {ACCOUNT_TYPE_LABELS[parent.type]}
                            </span>
                            {parent.isArchived && <span className="badge pending">已封存</span>}
                          </div>
                          <div className="tx-meta">
                            {children.length > 0
                              ? `未分配 $${ownBalance.toLocaleString()} · ${children.length} 個子帳戶`
                              : `期初 $${parent.initialBalance.toLocaleString()} · ${parent.currency}`}
                            {parent.note ? ` · ${parent.note}` : ''}
                          </div>
                        </div>
                        <span className={`tx-amount ${physicalTotal < 0 ? 'expense' : 'income'}`}>
                          ${physicalTotal.toLocaleString()}
                        </span>
                      </div>

                      {children.length > 0 && (
                        <div className="account-group-children">
                          {children.map((child) => {
                            const childBal = accountBalances.get(child.id) ?? child.initialBalance
                            return (
                              <div
                                key={child.id}
                                className="account-sub-row"
                                onClick={() => {
                                  setEditingAccId(null)
                                  setAccDetailPeriodMode('month')
                                  setAccDetailPeriodValue(todayLabelDate.slice(0, 7))
                                  setDetailAccountId(child.id)
                                }}
                              >
                                <div className="tx-left" style={{ flex: 1 }}>
                                  <div className="tx-title">
                                    <span>{child.name}</span>
                                    {child.isArchived && <span className="badge pending">已封存</span>}
                                  </div>
                                  <div className="tx-meta">
                                    期初 ${child.initialBalance.toLocaleString()}
                                    {child.note ? ` · ${child.note}` : ''}
                                  </div>
                                </div>
                                <span className={`tx-amount ${childBal < 0 ? 'expense' : 'income'}`}>
                                  ${childBal.toLocaleString()}
                                </span>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}
            </div>
            )}
          </section>
        </>
      )}

      {tab === 'categories' && (
        <section className="card">
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <div className="segmented segmented-2" style={{ flex: 1 }}>
              <button
                type="button"
                className={catManageType === 'expense' ? 'active expense' : ''}
                onClick={() => {
                  setCatManageType('expense')
                  setNewCatParentId('')
                  setEditingCatId(null)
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
                }}
              >
                收入
              </button>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setShowAddCategoryModal(true)}
            >
              +分類
            </button>
          </div>
          <p className="helper">點擊任一分類磚塊即可查看明細，並在明細視窗中進行改名或封存。</p>
            <div className="cat-tile-grid">
              {(() => {
                const roots = managedCategories.filter((cat) => !cat.parentId)
                const ordered: CategoryItem[] = []
                for (const root of roots) {
                  ordered.push(root)
                  for (const child of managedCategories) {
                    if (child.parentId === root.id) ordered.push(child)
                  }
                }
                for (const cat of managedCategories) {
                  if (cat.parentId && !roots.some((r) => r.id === cat.parentId)) {
                    ordered.push(cat)
                  }
                }
                return ordered.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    className={`cat-tile ${cat.parentId ? 'sub' : ''} ${cat.isArchived ? 'archived' : ''}`}
                    onClick={() => {
                      setEditingCatId(null)
                      setCatDetailPeriodMode('month')
                      setCatDetailPeriodValue(todayLabelDate.slice(0, 7))
                      setDetailCategoryId(cat.id)
                    }}
                  >
                    <span className="cat-tile-name">
                      {cat.parentId ? `↳ ${cat.name}` : cat.name}
                      {cat.isArchived ? ' (封存)' : ''}
                    </span>
                  </button>
                ))
              })()}
            </div>
          </section>
      )}

      {showAddAccountModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddAccountModal(false)
          }}
        >
          <form className="sheet-modal" onSubmit={handleAddAccount}>
            <div className="sheet-header">
              <h2 className="card-title">新增帳戶 / 虛擬子帳戶</h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setShowAddAccountModal(false)}
              >
                ✕
              </button>
            </div>
            <div className="segmented segmented-2">
              <button
                type="button"
                className={accType === 'asset' ? 'active income' : ''}
                onClick={() => {
                  setAccType('asset')
                  setAccParentId('')
                }}
              >
                資產
              </button>
              <button
                type="button"
                className={accType === 'liability' ? 'active expense' : ''}
                onClick={() => {
                  setAccType('liability')
                  setAccParentId('')
                }}
              >
                負債
              </button>
            </div>
            <div className="field">
              <label htmlFor="acc-parent">上層主帳戶（選填，建立子帳戶用）</label>
              <select
                id="acc-parent"
                className="select"
                value={accParentId}
                onChange={(e) => setAccParentId(e.target.value)}
              >
                <option value="">無（建立為主帳戶）</option>
                {parentAccounts
                  .filter((p) => p.type === accType)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="acc-name">帳戶名稱</label>
              <input
                id="acc-name"
                className="input"
                type="text"
                placeholder="例如：台新 Richart"
                value={accName}
                onChange={(e) => setAccName(e.target.value)}
                required
              />
            </div>
            <div className="row-2">
              <div className="field">
                <label htmlFor="acc-balance">期初餘額</label>
                <input
                  id="acc-balance"
                  className="input"
                  type="number"
                  step="any"
                  value={accInitialBalance}
                  onChange={(e) => setAccInitialBalance(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="acc-note">備註（選填）</label>
                <input
                  id="acc-note"
                  className="input"
                  type="text"
                  placeholder="例如：卡號末四碼"
                  value={accNote}
                  onChange={(e) => setAccNote(e.target.value)}
                />
              </div>
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              新增帳戶
            </button>
          </form>
        </div>
      )}

      {showAddCategoryModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddCategoryModal(false)
          }}
        >
          <form className="sheet-modal" onSubmit={handleAddCategory}>
            <div className="sheet-header">
              <h2 className="card-title">新增分類 / 子分類</h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setShowAddCategoryModal(false)}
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
              <label htmlFor="cat-parent">上層主分類（選填，建立子分類用）</label>
              <select
                id="cat-parent"
                className="select"
                value={newCatParentId}
                onChange={(e) => setNewCatParentId(e.target.value)}
              >
                <option value="">無（建立為主分類）</option>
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
            <button type="submit" className="btn btn-primary" disabled={busy}>
              新增分類
            </button>
          </form>
        </div>
      )}

      {selectedAccountDetails && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setDetailAccountId('')
              setEditingAccId(null)
            }
          }}
        >
          <div className="sheet-modal detail-sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">
                {accountNameMap.get(selectedAccountDetails.account.id) || selectedAccountDetails.account.name} ({selectedAccountDetails.items.length})
              </h2>
              <div className="sheet-header-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title="修改帳戶名稱"
                  aria-label="修改帳戶名稱"
                  disabled={busy}
                  onClick={() => {
                    setEditingAccId(selectedAccountDetails.account.id)
                    setEditingAccName(selectedAccountDetails.account.name)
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
                  onClick={() => void handleToggleArchiveAccount(selectedAccountDetails.account)}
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
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <input
                  className="input"
                  type="text"
                  maxLength={32}
                  value={editingAccName}
                  onChange={(e) => setEditingAccName(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => handleSaveRenameAccount(selectedAccountDetails.account)}
                >
                  儲存
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setEditingAccId(null)}
                >
                  取消
                </button>
              </div>
            )}

            <div className="cw-month-bar">
              <div className="segmented segmented-2" style={{ width: '112px' }}>
                <button
                  type="button"
                  className={accDetailPeriodMode === 'month' ? 'active transfer' : ''}
                  style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                  onClick={() => {
                    setAccDetailPeriodMode('month')
                    if (accDetailPeriodValue.length === 4) {
                      setAccDetailPeriodValue(
                        `${accDetailPeriodValue}-${todayLabelDate.slice(5, 7)}`,
                      )
                    }
                  }}
                >
                  月
                </button>
                <button
                  type="button"
                  className={accDetailPeriodMode === 'year' ? 'active transfer' : ''}
                  style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                  onClick={() => {
                    setAccDetailPeriodMode('year')
                  }}
                >
                  年
                </button>
              </div>
              <div className="detail-period-selects">
                <select
                  className="detail-period-select"
                  aria-label="選擇年份"
                  value={accDetailPeriodValue.slice(0, 4)}
                  onChange={(e) => {
                    const nextYear = e.target.value
                    setAccDetailPeriodValue((prev) => {
                      const monthPart = prev.slice(5, 7) || todayLabelDate.slice(5, 7)
                      return `${nextYear}-${monthPart}`
                    })
                  }}
                >
                  {detailYearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y}年
                    </option>
                  ))}
                </select>
                {accDetailPeriodMode === 'month' && (
                  <select
                    className="detail-period-select"
                    aria-label="選擇月份"
                    value={accDetailPeriodValue.slice(5, 7) || todayLabelDate.slice(5, 7)}
                    onChange={(e) => {
                      const nextMonth = e.target.value
                      setAccDetailPeriodValue((prev) => `${prev.slice(0, 4)}-${nextMonth}`)
                    }}
                  >
                    {Array.from({ length: 12 }, (_, idx) => {
                      const m = String(idx + 1).padStart(2, '0')
                      return (
                        <option key={m} value={m}>
                          {idx + 1}月
                        </option>
                      )
                    })}
                  </select>
                )}
              </div>
            </div>

            <p className="helper">
              區間合計：{selectedAccountDetails.periodNet < 0 ? '-' : ''}$
              {Math.abs(selectedAccountDetails.periodNet).toLocaleString()}
            </p>

            <div className="detail-tx-scroll">
              {selectedAccountDetails.items.length === 0 ? (
                <p className="helper">此區間沒有交易紀錄。</p>
              ) : (
                <div className="tx-list">
                  {selectedAccountDetails.items.map((tx) => {
                    const isIncomingTransfer =
                      tx.type === 'transfer' &&
                      Boolean(tx.toAccountId && selectedAccountDetails.scopeIds.has(tx.toAccountId)) &&
                      !selectedAccountDetails.scopeIds.has(tx.accountId)
                    const amountSign =
                      tx.type === 'income' || isIncomingTransfer
                        ? '+'
                        : tx.type === 'expense' || tx.type === 'transfer'
                          ? '-'
                          : ''
                    const amountClass =
                      tx.type === 'income' || isIncomingTransfer
                        ? 'income'
                        : tx.type === 'transfer'
                          ? 'transfer'
                          : 'expense'
                    const accountLabel =
                      tx.type === 'transfer'
                        ? `${accountNameMap.get(tx.accountId) || tx.accountId} → ${accountNameMap.get(tx.toAccountId || '') || tx.toAccountId || ''}`
                        : accountNameMap.get(tx.accountId) || tx.accountId

                    return (
                      <div key={tx.id} className="tx-item">
                        <div className="tx-left">
                          <div className="tx-title">
                            <span>{tx.category}</span>
                            <span className="tx-account-tag">({accountLabel})</span>
                            {!tx.synced && <span className="badge pending">待同步</span>}
                          </div>
                          {tx.note && <div className="tx-meta">{tx.note}</div>}
                        </div>
                        <div className="tx-right">
                          <span className={`tx-amount ${amountClass}`}>
                            {amountSign}${tx.amount.toLocaleString()}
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
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setDetailCategoryId('')
              setEditingCatId(null)
            }
          }}
        >
          <div className="sheet-modal detail-sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">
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
                  onClick={() => void handleToggleArchiveCategory(selectedCategoryDetails.category)}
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
                  onClick={() => setEditingCatId(null)}
                >
                  取消
                </button>
              </div>
            )}

            <div className="cw-month-bar">
              <div className="segmented segmented-2" style={{ width: '112px' }}>
                <button
                  type="button"
                  className={catDetailPeriodMode === 'month' ? 'active transfer' : ''}
                  style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                  onClick={() => {
                    setCatDetailPeriodMode('month')
                    if (catDetailPeriodValue.length === 4) {
                      setCatDetailPeriodValue(
                        `${catDetailPeriodValue}-${todayLabelDate.slice(5, 7)}`,
                      )
                    }
                  }}
                >
                  月
                </button>
                <button
                  type="button"
                  className={catDetailPeriodMode === 'year' ? 'active transfer' : ''}
                  style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                  onClick={() => {
                    setCatDetailPeriodMode('year')
                  }}
                >
                  年
                </button>
              </div>
              <div className="detail-period-selects">
                <select
                  className="detail-period-select"
                  aria-label="選擇年份"
                  value={catDetailPeriodValue.slice(0, 4)}
                  onChange={(e) => {
                    const nextYear = e.target.value
                    setCatDetailPeriodValue((prev) => {
                      const monthPart = prev.slice(5, 7) || todayLabelDate.slice(5, 7)
                      return `${nextYear}-${monthPart}`
                    })
                  }}
                >
                  {detailYearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y}年
                    </option>
                  ))}
                </select>
                {catDetailPeriodMode === 'month' && (
                  <select
                    className="detail-period-select"
                    aria-label="選擇月份"
                    value={catDetailPeriodValue.slice(5, 7) || todayLabelDate.slice(5, 7)}
                    onChange={(e) => {
                      const nextMonth = e.target.value
                      setCatDetailPeriodValue((prev) => `${prev.slice(0, 4)}-${nextMonth}`)
                    }}
                  >
                    {Array.from({ length: 12 }, (_, idx) => {
                      const m = String(idx + 1).padStart(2, '0')
                      return (
                        <option key={m} value={m}>
                          {idx + 1}月
                        </option>
                      )
                    })}
                  </select>
                )}
              </div>
            </div>

            <p className="helper">
              類型：{TX_TYPE_LABELS[selectedCategoryDetails.category.txType]} · 區間合計 $
              {selectedCategoryDetails.totalAmount.toLocaleString()}
            </p>
            <div className="detail-tx-scroll">
              {selectedCategoryDetails.items.length === 0 ? (
                <p className="helper">此區間沒有交易紀錄。</p>
              ) : (
                <div className="tx-list">
                  {selectedCategoryDetails.items.map((tx) => {
                    const accountLabel =
                      tx.type === 'transfer'
                        ? `${accountNameMap.get(tx.accountId) || tx.accountId} → ${accountNameMap.get(tx.toAccountId || '') || tx.toAccountId || ''}`
                        : accountNameMap.get(tx.accountId) || tx.accountId
                    return (
                      <div key={tx.id} className="tx-item">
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
                            ${tx.amount.toLocaleString()}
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

      {editingTx && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingTx(null)
          }}
        >
          <form className="sheet-modal" onSubmit={handleSaveEditedTransaction}>
            <div className="sheet-header">
              <h2 className="card-title">編輯{TX_TYPE_LABELS[editingTx.type]}紀錄</h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setEditingTx(null)}
              >
                ✕
              </button>
            </div>
            <div className="row-2">
              <div className="field">
                <label htmlFor="edit-tx-amount">金額 (NT$)</label>
                <input
                  id="edit-tx-amount"
                  className="input"
                  type="text"
                  readOnly
                  placeholder="點擊開啟計算機"
                  value={editTxAmount}
                  onClick={() => {
                    setCalcExpr(editTxAmount || '')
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
                  {categoriesList
                    .filter((c) => c.txType === editingTx.type && !c.isArchived)
                    .map((c) => (
                      <option key={c.id} value={c.name}>
                        {c.parentId ? `↳ ${c.name}` : c.name}
                      </option>
                    ))}
                  {!categoriesList.some(
                    (c) => c.txType === editingTx.type && !c.isArchived && c.name === editTxCategory,
                  ) && (
                    <option value={editTxCategory}>{editTxCategory}</option>
                  )}
                </select>
              </div>
            )}
            <div className={editingTx.type === 'transfer' ? 'row-2' : 'field'}>
              <div className="field">
                <label htmlFor="edit-tx-account">
                  {editingTx.type === 'transfer' ? '轉出帳戶' : '帳戶'}
                </label>
                <select
                  id="edit-tx-account"
                  className="select"
                  value={editTxAccountId}
                  onChange={(e) => setEditTxAccountId(e.target.value)}
                >
                  {orderedActiveAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.parentId ? `↳ ${accountNameMap.get(acc.id)}` : acc.name}
                    </option>
                  ))}
                </select>
              </div>
              {editingTx.type === 'transfer' && (
                <div className="field">
                  <label htmlFor="edit-tx-to-account">轉入帳戶</label>
                  <select
                    id="edit-tx-to-account"
                    className="select"
                    value={editTxToAccountId}
                    onChange={(e) => setEditTxToAccountId(e.target.value)}
                  >
                    {orderedActiveAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.parentId ? `↳ ${accountNameMap.get(acc.id)}` : acc.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <div className="field">
              <label htmlFor="edit-tx-note">備註（選填）</label>
              <input
                id="edit-tx-note"
                className="input"
                type="text"
                maxLength={120}
                value={editTxNote}
                onChange={(e) => setEditTxNote(e.target.value)}
              />
            </div>
            <div className="row-2">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => setEditingTx(null)}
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

      {tab === 'list' && (
        <button
          type="button"
          className="fab-add-btn"
          aria-label="新增記帳"
          onClick={() => {
            setDate(listFilterDate || getTodayDateString())
            setShowAddTxModal(true)
          }}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          <span>記帳</span>
        </button>
      )}

      {showAddTxModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddTxModal(false)
          }}
        >
          <form className="sheet-modal" onSubmit={handleAddTransaction}>
            <div className="sheet-header">
              <h2 className="card-title">新增記帳</h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setShowAddTxModal(false)}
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
              <label htmlFor="amount">金額 (NT$)</label>
              <input
                id="amount"
                className="input"
                type="text"
                readOnly
                placeholder="點擊輸入金額（支援加減乘除）"
                value={amountInput}
                onClick={() => {
                  setCalcExpr(amountInput || '')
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
                    setPickerMode('category')
                  }}
                >
                  <span>
                    {orderedActiveCategories.length === 0
                      ? '目前無可用分類（點此或前往分類頁新增）'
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
                <label>{txType === 'transfer' ? '轉出帳戶' : '帳戶'}</label>
                <button
                  type="button"
                  className="picker-trigger"
                  onClick={() => {
                    setPickerSearch('')
                    setPickerMode('account')
                  }}
                >
                  <span>{accountNameMap.get(accountId) || '請選擇帳戶'}</span>
                  <span className="picker-trigger-arrow" aria-hidden="true">
                    ›
                  </span>
                </button>
              </div>
              {txType === 'transfer' ? (
                <div className="field">
                  <label>轉入帳戶</label>
                  <button
                    type="button"
                    className="picker-trigger"
                    onClick={() => {
                      setPickerSearch('')
                      setPickerMode('toAccount')
                    }}
                  >
                    <span>{accountNameMap.get(toAccountId) || '請選擇轉入帳戶'}</span>
                    <span className="picker-trigger-arrow" aria-hidden="true">
                      ›
                    </span>
                  </button>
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
            </div>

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
                  <label htmlFor="transfer-fee">手續費（選填）</label>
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

            <div className="field">
              <label htmlFor="note">備註（選填）</label>
              <input
                id="note"
                className="input"
                type="text"
                maxLength={120}
                placeholder="例如：午餐便當"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>

            <div className="row-2">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => {
                  setAmountInput('')
                  setFeeInput('')
                  setNote('')
                  setShowAddTxModal(false)
                }}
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
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          style={{ zIndex: 60 }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setCalcTarget(null)
          }}
        >
          <div className="sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">計算機輸入金額</h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setCalcTarget(null)}
              >
                ✕
              </button>
            </div>
            <div className="calc-display">{calcExpr || '0'}</div>
            <div className="calc-grid">
              {[
                'C', '÷', '×', '⌫',
                '7', '8', '9', '-',
                '4', '5', '6', '+',
                '1', '2', '3', '=',
                '0', '00', '.', '確定',
              ].map((key) => {
                const isOp = key === '÷' || key === '×' || key === '-' || key === '+' || key === '='
                const isClear = key === 'C' || key === '⌫'
                const isConfirm = key === '確定'
                return (
                  <button
                    key={key}
                    type="button"
                    className={`calc-key ${isOp ? 'op' : ''} ${isClear ? 'clear' : ''} ${isConfirm ? 'confirm' : ''}`}
                    onClick={() => {
                      if (key === 'C') {
                        setCalcExpr('')
                        return
                      }
                      if (key === '⌫') {
                        setCalcExpr((prev) => prev.slice(0, -1))
                        return
                      }
                      if (key === '=') {
                        const res = evaluateArithmetic(calcExpr)
                        if (res !== null) setCalcExpr(String(res))
                        return
                      }
                      if (key === '確定') {
                        const res = evaluateArithmetic(calcExpr || '0')
                        if (res === null || res <= 0) {
                          setNotice({ kind: 'error', text: '請輸入有效且大於 0 的算式或金額' })
                          return
                        }
                        const valStr = String(res)
                        if (calcTarget === 'add') setAmountInput(valStr)
                        else setEditTxAmount(valStr)
                        setCalcTarget(null)
                        return
                      }
                      setCalcExpr((prev) => {
                        const operators = new Set(['+', '-', '×', '÷'])
                        if (operators.has(key)) {
                          if (!prev) return prev
                          const last = prev[prev.length - 1]
                          if (operators.has(last)) return prev.slice(0, -1) + key
                        }
                        return prev + key
                      })
                    }}
                  >
                    {key}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {pickerMode && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPickerMode(null)
          }}
        >
          <div className="sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">
                {pickerMode === 'category'
                  ? `選擇${TX_TYPE_LABELS[txType]}分類`
                  : pickerMode === 'toAccount'
                    ? '選擇轉入帳戶'
                    : txType === 'transfer'
                      ? '選擇轉出帳戶'
                      : '選擇帳戶'}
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
              <div className="tx-list">
                {orderedActiveCategories
                  .filter((cat) => {
                    const kw = pickerSearch.trim().toLowerCase()
                    if (!kw) return true
                    const full = (categoryDisplayMap.get(`${txType}::${cat.name}`) || cat.name).toLowerCase()
                    return full.includes(kw)
                  })
                  .map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      className={`picker-option ${cat.parentId && !pickerSearch.trim() ? 'sub-option' : ''} ${category === cat.name ? 'selected' : ''}`}
                      onClick={() => {
                        setCategory(cat.name)
                        setPickerMode(null)
                      }}
                    >
                      <span>{cat.parentId ? `↳ ${cat.name}` : cat.name}</span>
                      {category === cat.name && <span className="badge synced">已選</span>}
                    </button>
                  ))}
              </div>
            ) : (
              <div className="tx-list">
                {orderedActiveAccounts
                  .filter((acc) => {
                    const kw = pickerSearch.trim().toLowerCase()
                    if (!kw) return true
                    const full = (accountNameMap.get(acc.id) || acc.name).toLowerCase()
                    return full.includes(kw)
                  })
                  .map((acc) => {
                    const currentId = pickerMode === 'toAccount' ? toAccountId : accountId
                    const isSelected = currentId === acc.id
                    const bal = accountBalances.get(acc.id) ?? acc.initialBalance
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        className={`picker-option ${acc.parentId && !pickerSearch.trim() ? 'sub-option' : ''} ${isSelected ? 'selected' : ''}`}
                        onClick={() => {
                          if (pickerMode === 'toAccount') setToAccountId(acc.id)
                          else setAccountId(acc.id)
                          setPickerMode(null)
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <span>{acc.parentId ? `↳ ${acc.name}` : acc.name}</span>
                          <span className="badge synced">{ACCOUNT_TYPE_LABELS[acc.type]}</span>
                        </span>
                        <span className={`tx-amount ${bal < 0 ? 'expense' : 'income'}`}>
                          ${bal.toLocaleString()}
                        </span>
                      </button>
                    )
                  })}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'settings' && (
        <>
          <section className="card">
            <h2 className="card-title">Google 帳戶設定</h2>
            <p className="helper">
              登入 Google 後會自動在你的雲端硬碟建立或連結專屬的「SyncPenny 帳本」試算表（採用{' '}
              <code>drive.file</code> 最小權限，只存取此帳本）。
            </p>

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
                style={{ flex: 1 }}
                disabled={busy || !config.clientId.trim()}
                onClick={handleGoogleSignIn}
              >
                {busy
                  ? '設定中...'
                  : isAuthValid
                    ? '重新授權 Google'
                    : '使用 Google 登入（一鍵完成設定）'}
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
                <h2 className="card-title" style={{ marginBottom: '4px' }}>固定收支排程</h2>
                <p className="helper" style={{ marginBottom: 0 }}>
                  設定每月固定支出、收入或轉帳，開啟帳本時自動登錄與補登（{recurringRules.filter((r) => r.isActive).length} 筆啟用中）。
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setEditingRecurringId(null)
                  setShowAddRecurringForm(false)
                  setShowRecurringModal(true)
                }}
              >
                管理 ({recurringRules.length})
              </button>
            </div>
          </section>
        </>
      )}

      {showRecurringModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowRecurringModal(false)
          }}
        >
          <div className="sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">固定收支排程</h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                {!showAddRecurringForm && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      const defaultCat =
                        categoriesList.find((c) => c.txType === recTxType && !c.isArchived)?.name ||
                        ''
                      setEditingRecurringId(null)
                      setRecAmount('')
                      setRecDayOfMonth('')
                      setRecNote('')
                      setRecCategory(defaultCat)
                      setShowAddRecurringForm(true)
                    }}
                  >
                    + 新增
                  </button>
                )}
                <button
                  type="button"
                  className="sheet-close-btn"
                  aria-label="關閉"
                  onClick={() => setShowRecurringModal(false)}
                >
                  ✕
                </button>
              </div>
            </div>

            {showAddRecurringForm && (
              <form
                onSubmit={handleSaveRecurringRule}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                  padding: '12px',
                  borderRadius: '14px',
                  background: 'rgba(255, 255, 255, 0.03)',
                  border: '1px solid var(--border)',
                }}
              >
                <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#cbd5e1' }}>
                  {editingRecurringId ? '編輯固定收支規則' : '新增固定收支規則'}
                </div>
                <div className="segmented">
                  {(['expense', 'income', 'transfer'] as TransactionType[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={recTxType === t ? `active ${t}` : ''}
                      onClick={() => {
                        setRecTxType(t)
                        const firstCat =
                          categoriesList.find((c) => c.txType === t && !c.isArchived)?.name || ''
                        setRecCategory(firstCat)
                      }}
                    >
                      {TX_TYPE_LABELS[t]}
                    </button>
                  ))}
                </div>

                <div className="row-2">
                  <div className="field">
                    <label htmlFor="rec-amount">金額 (NT$)</label>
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
                      {categoriesList
                        .filter((c) => c.txType === recTxType && !c.isArchived)
                        .sort((a, b) => a.sortOrder - b.sortOrder)
                        .map((c) => (
                          <option key={c.id} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                    </select>
                  </div>
                )}

                <div className={recTxType === 'transfer' ? 'row-2' : 'field'}>
                  <div className="field">
                    <label htmlFor="rec-account">
                      {recTxType === 'transfer' ? '轉出帳戶' : '帳戶'}
                    </label>
                    <select
                      id="rec-account"
                      className="select"
                      value={recAccountId}
                      onChange={(e) => setRecAccountId(e.target.value)}
                    >
                      {activeAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {accountNameMap.get(acc.id) || acc.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {recTxType === 'transfer' && (
                    <div className="field">
                      <label htmlFor="rec-to-account">轉入帳戶</label>
                      <select
                        id="rec-to-account"
                        className="select"
                        value={recToAccountId}
                        onChange={(e) => setRecToAccountId(e.target.value)}
                      >
                        {activeAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {accountNameMap.get(acc.id) || acc.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <div className="field">
                  <label htmlFor="rec-note">備註（選填）</label>
                  <input
                    id="rec-note"
                    className="input"
                    type="text"
                    maxLength={40}
                    placeholder="例如 房租、電信費、每月定期定額"
                    value={recNote}
                    onChange={(e) => setRecNote(e.target.value)}
                  />
                </div>

                <div className="row-2">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      setEditingRecurringId(null)
                      setShowAddRecurringForm(false)
                    }}
                  >
                    取消
                  </button>
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    {editingRecurringId ? '儲存變更' : '儲存規則'}
                  </button>
                </div>
              </form>
            )}

            {recurringRules.length === 0 ? (
              <p className="helper">尚無固定收支規則，點擊右上角「+ 新增」建立第一筆每月排程。</p>
            ) : (
              <div className="tx-list">
                {recurringRules.map((rule) => {
                  const accountLabel =
                    rule.txType === 'transfer'
                      ? `${accountNameMap.get(rule.accountId) || rule.accountId} → ${accountNameMap.get(rule.toAccountId || '') || rule.toAccountId || ''}`
                      : accountNameMap.get(rule.accountId) || rule.accountId
                  return (
                    <div key={rule.id} className="tx-item">
                      <div className="tx-left">
                        <div className="tx-title">
                          <span>{rule.txType === 'transfer' ? '轉帳' : rule.category}</span>
                          <span className="tx-account-tag">({accountLabel})</span>
                          <span className={`badge ${rule.isActive ? 'synced' : 'pending'}`}>
                            {rule.isActive ? '啟用中' : '已暫停'}
                          </span>
                        </div>
                        <div className="tx-meta">
                          {rule.dayOfMonth ? `每月 ${rule.dayOfMonth} 日` : '手動觸發'}
                          {rule.note ? ` · ${rule.note}` : ''}
                          {rule.lastPostedMonth ? ` · 上次入帳 ${rule.lastPostedMonth}` : ' · 尚未入帳'}
                        </div>
                      </div>
                      <div className="tx-right" style={{ gap: '6px' }}>
                        <span className={`tx-amount ${rule.txType}`}>
                          {rule.txType === 'expense' ? '-' : rule.txType === 'income' ? '+' : '⇄ '}
                          ${rule.amount.toLocaleString()}
                        </span>
                        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '4px' }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            style={{ padding: '4px 8px', fontSize: '0.72rem' }}
                            disabled={busy}
                            onClick={() => void handleTriggerRecurringRule(rule)}
                          >
                            立即記帳
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            style={{ padding: '4px 8px', fontSize: '0.72rem' }}
                            onClick={() => {
                              setEditingRecurringId(rule.id)
                              setRecTxType(rule.txType)
                              setRecCategory(rule.category)
                              setRecAmount(String(rule.amount))
                              setRecAccountId(rule.accountId)
                              setRecToAccountId(rule.toAccountId || activeAccounts[0]?.id || '')
                              setRecDayOfMonth(rule.dayOfMonth ? String(rule.dayOfMonth) : '')
                              setRecNote(rule.note || '')
                              setShowAddRecurringForm(true)
                            }}
                          >
                            編輯
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            style={{ padding: '4px 8px', fontSize: '0.72rem' }}
                            onClick={() => handleToggleRecurringRule(rule.id)}
                          >
                            {rule.isActive ? '暫停' : '啟用'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            style={{ padding: '4px 8px', fontSize: '0.72rem' }}
                            onClick={() => handleDeleteRecurringRule(rule.id)}
                          >
                            刪除
                          </button>
                        </div>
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
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmAction(null)
          }}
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
                : '將清除瀏覽器本機暫存的未同步紀錄、帳戶、分類與帳本連結設定（Google 雲端試算表內的資料不會被刪除）。'}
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
