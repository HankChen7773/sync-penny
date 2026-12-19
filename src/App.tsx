import { useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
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
  fetchTransactionsFromSheet,
  findOrCreateSyncPennySpreadsheet,
  renameCategoryInTransactionsSheet,
  syncAccountsToSheet,
  syncCategoriesToSheet,
} from './google/sheets'
import {
  clearAuthSession,
  hasGoogleAuthHistory,
  loadAccounts,
  loadAuthSession,
  loadCategories,
  loadSyncConfig,
  loadTransactions,
  saveAccounts,
  saveAuthSession,
  saveCategories,
  saveSyncConfig,
  saveTransactions,
  setGoogleAuthHistory,
} from './storage'
import {
  ACCOUNT_POLARITY_LABELS,
  ACCOUNT_TYPE_LABELS,
  type Account,
  type AccountPolarity,
  type AccountType,
  type CategoryItem,
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  defaultPolarityForAccountType,
  type SyncConfig,
  type Transaction,
  type TransactionType,
} from './types'

type Tab = 'add' | 'list' | 'accounts' | 'categories' | 'settings'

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

function generateTransactionId(dateStr: string, cat: string): string {
  const compactDate = dateStr.replace(/-/g, '')
  return `${compactDate}-${cat}-${Date.now()}`
}

function App() {
  const [tab, setTab] = useState<Tab>('add')
  const [transactions, setTransactions] = useState<Transaction[]>(() => loadTransactions())
  const [accounts, setAccounts] = useState<Account[]>(() => loadAccounts())
  const [categoriesList, setCategoriesList] = useState<CategoryItem[]>(() => loadCategories())
  const [config, setConfig] = useState<SyncConfig>(() => loadSyncConfig())
  const [authSession, setAuthSession] = useState<AuthSession | null>(() => loadAuthSession())
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  )

  // Transaction form state
  const [txType, setTxType] = useState<TransactionType>('expense')
  const [amountInput, setAmountInput] = useState('')
  const [category, setCategory] = useState<string>(() => {
    const loaded = loadCategories()
    return (
      loaded.find((c) => c.txType === 'expense' && !c.isArchived)?.name ||
      DEFAULT_CATEGORIES[0].name
    )
  })
  const [date, setDate] = useState<string>(getTodayDateString())
  const [accountId, setAccountId] = useState<string>(() => {
    const loaded = loadAccounts()
    return loaded.find((a) => !a.isArchived)?.id || DEFAULT_ACCOUNTS[0].id
  })
  const [toAccountId, setToAccountId] = useState<string>(() => {
    const loaded = loadAccounts().filter((a) => !a.isArchived)
    return loaded[1]?.id || loaded[0]?.id || DEFAULT_ACCOUNTS[1].id
  })
  const [note, setNote] = useState('')

  // Account edit & new account form state
  const [accName, setAccName] = useState('')
  const [accParentId, setAccParentId] = useState('')
  const [accType, setAccType] = useState<AccountType>('bank')
  const [accPolarity, setAccPolarity] = useState<AccountPolarity>('asset')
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
  const categoryUsageCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const tx of transactions) {
      const key = `${tx.type}::${tx.category}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }, [transactions])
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
  const [pickerMode, setPickerMode] = useState<'category' | 'account' | 'toAccount' | null>(null)
  const [pickerSearch, setPickerSearch] = useState('')
  const [detailAccountId, setDetailAccountId] = useState<string>('')
  const [detailCategoryId, setDetailCategoryId] = useState<string>('')
  const [accountMenuId, setAccountMenuId] = useState<string>('')
  const [categoryMenuId, setCategoryMenuId] = useState<string>('')
  const [showAddAccountModal, setShowAddAccountModal] = useState(false)
  const [showAddCategoryModal, setShowAddCategoryModal] = useState(false)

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

  const groupedTransactions = useMemo(() => {
    const source = listFilterDate
      ? transactions.filter((tx) => tx.date === listFilterDate)
      : transactions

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
  }, [transactions, listFilterDate, todayLabelDate, yesterdayLabelDate])

  const selectedAccountDetails = useMemo(() => {
    if (!detailAccountId) return null
    const target = accounts.find((a) => a.id === detailAccountId)
    if (!target) return null

    const childIds = target.parentId
      ? []
      : accounts.filter((a) => a.parentId === target.id).map((a) => a.id)
    const scopeIds = new Set([target.id, ...childIds])

    const items = transactions
      .filter(
        (tx) =>
          scopeIds.has(tx.accountId) ||
          (tx.type === 'transfer' && tx.toAccountId && scopeIds.has(tx.toAccountId)),
      )
      .sort((a, b) => b.date.localeCompare(a.date))

    return { account: target, scopeIds, items }
  }, [detailAccountId, accounts, transactions])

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

    const items = transactions
      .filter((tx) => tx.type === target.txType && scopeNames.has(tx.category))
      .sort((a, b) => b.date.localeCompare(a.date))

    const totalAmount = items.reduce((sum, tx) => sum + tx.amount, 0)
    return { category: target, items, totalAmount }
  }, [detailCategoryId, categoriesList, transactions])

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
      if (acc.polarity === 'liability') liabilities += bal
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
      )

      if (!config.spreadsheetId.trim()) {
        updateConfig({
          spreadsheetId: sheet.spreadsheetId,
          spreadsheetTitle: sheet.spreadsheetTitle,
          sheetName: sheet.sheetName,
          accountsSheetName: sheet.accountsSheetName,
          categoriesSheetName: sheet.categoriesSheetName,
        })
      }

      if (sheet.created) {
        await Promise.all([
          syncAccountsToSheet(
            session.accessToken,
            sheet.spreadsheetId,
            sheet.accountsSheetName,
            accounts,
          ),
          syncCategoriesToSheet(
            session.accessToken,
            sheet.spreadsheetId,
            sheet.categoriesSheetName,
            categoriesList,
          ),
        ])
        setNotice({
          kind: 'success',
          text: `已登入 Google 並自動建立專屬試算表「${sheet.spreadsheetTitle}」，設定完成！`,
        })
      } else {
        const [remoteAccounts, remoteCategories] = await Promise.all([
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
        setNotice({
          kind: 'success',
          text: `已登入 Google 並自動連結試算表「${sheet.spreadsheetTitle}」，設定完成！`,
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
      const [remoteTx, remoteAccounts, remoteCategories] = await Promise.all([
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
      ])

      if (remoteAccounts.length > 0) {
        updateAccounts(remoteAccounts)
      }
      if (remoteCategories.length > 0) {
        updateCategories(remoteCategories)
      }

      const remoteIds = new Set(remoteTx.map((r) => r.id))
      const localPendingOnly = transactions.filter((t) => !t.synced && !remoteIds.has(t.id))
      const merged = [...localPendingOnly, ...remoteTx.reverse()]
      updateTransactions(merged)
      if (!silent) {
        setNotice({ kind: 'success', text: `已從 Google Sheet 讀取 ${remoteTx.length} 筆紀錄` })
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

    const sourceAccountId = accountId || activeAccounts[0]?.id || DEFAULT_ACCOUNTS[0].id
    if (txType === 'transfer') {
      if (!toAccountId) {
        setNotice({ kind: 'error', text: '請選擇轉入帳戶' })
        return
      }
      if (sourceAccountId === toAccountId) {
        setNotice({ kind: 'error', text: '轉出帳戶與轉入帳戶不能相同' })
        return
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

    const newTx: Transaction = {
      id: generateTransactionId(date, selectedCategory),
      date,
      type: txType,
      category: selectedCategory,
      amount: parsedAmount,
      accountId: sourceAccountId,
      toAccountId: txType === 'transfer' ? toAccountId : '',
      note: note.trim(),
      createdAt: new Date().toISOString(),
      synced: false,
    }

    const nextList = [newTx, ...transactions]
    updateTransactions(nextList)
    setAmountInput('')
    setNote('')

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
      id: `ACC-${Date.now()}`,
      name: trimmedName,
      parentId: parentAcc ? parentAcc.id : '',
      polarity: parentAcc ? parentAcc.polarity : accPolarity,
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
    setAccType('bank')
    setAccPolarity('asset')
    setAccInitialBalance('0')
    setAccNote('')
    setShowAddAccountModal(false)
    await pushAccountsIfConnected(nextAccounts, `已新增帳戶「${trimmedName}」`)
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

    const newCat: CategoryItem = {
      id: `CAT-${Date.now()}`,
      name: trimmed,
      parentId: parentCat ? parentCat.id : '',
      txType: parentCat ? parentCat.txType : catManageType,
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
            {config.spreadsheetTitle ? config.spreadsheetTitle : '個人 Google Sheet 錢包'}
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

      {tab === 'add' && (
        <form className="card" onSubmit={handleAddTransaction}>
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

          <div className="amount-stage">
            <div className="amount-row">
              <span className="amount-currency">NT$</span>
              <input
                id="amount"
                className="amount-display-input"
                type="number"
                inputMode="decimal"
                min="1"
                step="any"
                placeholder="0"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                required
              />
            </div>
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

          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy
              ? '處理中...'
              : isAuthValid && isSheetConfigured
                ? '儲存並同步至 Google Sheet'
                : '儲存至本機'}
          </button>
        </form>
      )}

      {tab === 'list' && (
        <section className="card">
          <div className="section-header">
            <h2 className="card-title">交易明細 ({transactions.length})</h2>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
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
                  className="btn btn-outline btn-sm"
                  disabled={busy}
                  onClick={() => pullFromSheet(false)}
                >
                  {busy ? '同步中...' : '重新同步'}
                </button>
              )}
            </div>
          </div>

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
            <button
              type="button"
              className={`chip ${listFilterDate === '' ? 'selected' : ''}`}
              onClick={() => setListFilterDate('')}
            >
              全部明細
            </button>
          </div>

          <div className="cw-date-strip" role="tablist" aria-label="CWMoney 日期捲軸">
            {monthDays.map((d) => {
              const isActive = listFilterDate === d.dateStr
              return (
                <button
                  key={d.dateStr}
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

          {groupedTransactions.length === 0 ? (
            <p className="helper">
              {listFilterDate
                ? `「${listFilterDate}」沒有交易紀錄`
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
                  {group.items.map((tx) => (
                    <div key={tx.id} className="tx-item">
                      <div className="tx-left">
                        <div className="tx-title">
                          <span>{tx.category}</span>
                          {!tx.synced && <span className="badge pending">待同步</span>}
                        </div>
                        <div className="tx-meta">
                          {tx.type === 'transfer'
                            ? `${accountNameMap.get(tx.accountId) || tx.accountId} → ${accountNameMap.get(tx.toAccountId || '') || tx.toAccountId || ''}`
                            : accountNameMap.get(tx.accountId) || tx.accountId}
                          {tx.note ? ` · ${tx.note}` : ''}
                        </div>
                      </div>
                      <div className="tx-right">
                        <span className={`tx-amount ${tx.type}`}>
                          {tx.type === 'expense' ? '-' : tx.type === 'income' ? '+' : '⇄ '}
                          ${tx.amount.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  ))}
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
            <div className="section-header">
              <h2 className="card-title">帳戶總覽 ({accounts.length})</h2>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowAddAccountModal(true)}
              >
                + 新增帳戶
              </button>
            </div>
            <div className="tx-list">
              {accounts
                .filter((acc) => !acc.parentId)
                .map((parent) => {
                  const children = accounts.filter((c) => c.parentId === parent.id)
                  const ownBalance = accountBalances.get(parent.id) ?? parent.initialBalance
                  const childrenTotal = children.reduce(
                    (sum, c) => sum + (accountBalances.get(c.id) ?? c.initialBalance),
                    0,
                  )
                  const physicalTotal = ownBalance + childrenTotal

                  const isParentEditing = editingAccId === parent.id
                  return (
                    <div key={parent.id} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div
                        className={`tx-item ${!isParentEditing ? 'tx-item-clickable' : ''}`}
                        onClick={() => {
                          if (!isParentEditing) setDetailAccountId(parent.id)
                        }}
                      >
                        <div className="tx-left" style={{ flex: 1 }}>
                          {isParentEditing ? (
                            <div
                              style={{ display: 'flex', gap: '6px', alignItems: 'center' }}
                              onClick={(e) => e.stopPropagation()}
                            >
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
                                onClick={() => handleSaveRenameAccount(parent)}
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
                          ) : (
                            <>
                              <div className="tx-title">
                                <span>{parent.name}</span>
                                <span
                                  className={`badge ${parent.polarity === 'liability' ? 'pending' : 'synced'}`}
                                >
                                  {ACCOUNT_POLARITY_LABELS[parent.polarity]}
                                </span>
                                <span className="badge synced">{ACCOUNT_TYPE_LABELS[parent.type]}</span>
                                {parent.isArchived && <span className="badge pending">已封存</span>}
                              </div>
                              <div className="tx-meta">
                                {children.length > 0
                                  ? `未分配 $${ownBalance.toLocaleString()} · 含 ${children.length} 個子帳戶`
                                  : `期初 $${parent.initialBalance.toLocaleString()} · ${parent.currency}`}
                                {parent.note ? ` · ${parent.note}` : ''}
                              </div>
                            </>
                          )}
                        </div>
                        {!isParentEditing && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                            <span className={`tx-amount ${physicalTotal < 0 ? 'expense' : 'income'}`}>
                              ${physicalTotal.toLocaleString()}
                            </span>
                            <button
                              type="button"
                              className="icon-more-btn"
                              aria-label="帳戶操作"
                              onClick={(e) => {
                                e.stopPropagation()
                                setAccountMenuId(parent.id)
                              }}
                            >
                              ⋯
                            </button>
                          </div>
                        )}
                      </div>

                      {children.map((child) => {
                        const childBal = accountBalances.get(child.id) ?? child.initialBalance
                        const isChildEditing = editingAccId === child.id
                        return (
                          <div
                            key={child.id}
                            className={`tx-item sub-item ${!isChildEditing ? 'tx-item-clickable' : ''}`}
                            onClick={() => {
                              if (!isChildEditing) setDetailAccountId(child.id)
                            }}
                          >
                            <div className="tx-left" style={{ flex: 1 }}>
                              {isChildEditing ? (
                                <div
                                  style={{ display: 'flex', gap: '6px', alignItems: 'center' }}
                                  onClick={(e) => e.stopPropagation()}
                                >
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
                                    onClick={() => handleSaveRenameAccount(child)}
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
                              ) : (
                                <>
                                  <div className="tx-title">
                                    <span>↳ {child.name}</span>
                                    <span className="badge synced">子帳戶</span>
                                    {child.isArchived && <span className="badge pending">已封存</span>}
                                  </div>
                                  <div className="tx-meta">
                                    期初 ${child.initialBalance.toLocaleString()} · {child.currency}
                                    {child.note ? ` · ${child.note}` : ''}
                                  </div>
                                </>
                              )}
                            </div>
                            {!isChildEditing && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                                <span className={`tx-amount ${childBal < 0 ? 'expense' : 'income'}`}>
                                  ${childBal.toLocaleString()}
                                </span>
                                <button
                                  type="button"
                                  className="icon-more-btn"
                                  aria-label="子帳戶操作"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setAccountMenuId(child.id)
                                  }}
                                >
                                  ⋯
                                </button>
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )
                })}
            </div>
          </section>
        </>
      )}

      {tab === 'categories' && (
        <section className="card">
          <div className="section-header">
            <h2 className="card-title">
              {TX_TYPE_LABELS[catManageType]}分類 ({managedCategories.length})
            </h2>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setShowAddCategoryModal(true)}
            >
              + 新增分類
            </button>
          </div>
          <div className="segmented segmented-2">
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
          <p className="helper">
            點擊分類可查看明細；右側「⋯」可改名或封存（歷史紀錄完整保留）。
          </p>
            <div className="tx-list">
              {managedCategories
                .filter((cat) => !cat.parentId)
                .map((parent) => {
                  const children = managedCategories.filter((c) => c.parentId === parent.id)
                  const usedCount = categoryUsageCounts.get(`${parent.txType}::${parent.name}`) ?? 0
                  const isParentEditing = editingCatId === parent.id

                  return (
                    <div key={parent.id} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div
                        className={`tx-item ${!isParentEditing ? 'tx-item-clickable' : ''}`}
                        onClick={() => {
                          if (!isParentEditing) setDetailCategoryId(parent.id)
                        }}
                      >
                        <div className="tx-left" style={{ flex: 1 }}>
                          {isParentEditing ? (
                            <div
                              style={{ display: 'flex', gap: '6px', alignItems: 'center' }}
                              onClick={(e) => e.stopPropagation()}
                            >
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
                                onClick={() => handleSaveRenameCategory(parent)}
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
                          ) : (
                            <>
                              <div className="tx-title">
                                <span>{parent.name}</span>
                                {parent.isArchived && <span className="badge pending">已封存</span>}
                              </div>
                              <div className="tx-meta">
                                {children.length > 0
                                  ? `含 ${children.length} 個子分類 · ${usedCount} 筆紀錄`
                                  : `${usedCount} 筆紀錄`}
                              </div>
                            </>
                          )}
                        </div>
                        {!isParentEditing && (
                          <button
                            type="button"
                            className="icon-more-btn"
                            aria-label="分類操作"
                            onClick={(e) => {
                              e.stopPropagation()
                              setCategoryMenuId(parent.id)
                            }}
                          >
                            ⋯
                          </button>
                        )}
                      </div>

                      {children.map((child) => {
                        const childUsedCount =
                          categoryUsageCounts.get(`${child.txType}::${child.name}`) ?? 0
                        const isChildEditing = editingCatId === child.id
                        return (
                          <div
                            key={child.id}
                            className={`tx-item sub-item ${!isChildEditing ? 'tx-item-clickable' : ''}`}
                            onClick={() => {
                              if (!isChildEditing) setDetailCategoryId(child.id)
                            }}
                          >
                            <div className="tx-left" style={{ flex: 1 }}>
                              {isChildEditing ? (
                                <div
                                  style={{ display: 'flex', gap: '6px', alignItems: 'center' }}
                                  onClick={(e) => e.stopPropagation()}
                                >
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
                                    onClick={() => handleSaveRenameCategory(child)}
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
                              ) : (
                                <>
                                  <div className="tx-title">
                                    <span>↳ {child.name}</span>
                                    <span className="badge synced">子分類</span>
                                    {child.isArchived && <span className="badge pending">已封存</span>}
                                  </div>
                                  <div className="tx-meta">{childUsedCount} 筆紀錄</div>
                                </>
                              )}
                            </div>
                            {!isChildEditing && (
                              <button
                                type="button"
                                className="icon-more-btn"
                                aria-label="子分類操作"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setCategoryMenuId(child.id)
                                }}
                              >
                                ⋯
                              </button>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )
                })}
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
            <div className="field">
              <label htmlFor="acc-parent">上層主帳戶（選填，建立子帳戶用）</label>
              <select
                id="acc-parent"
                className="select"
                value={accParentId}
                onChange={(e) => {
                  const pid = e.target.value
                  setAccParentId(pid)
                  const parent = parentAccounts.find((p) => p.id === pid)
                  if (parent) {
                    setAccType(parent.type)
                    setAccPolarity(parent.polarity)
                  }
                }}
              >
                <option value="">無（建立為主帳戶）</option>
                {parentAccounts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}（{ACCOUNT_POLARITY_LABELS[p.polarity]}）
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
            {accParentId ? (
              <p className="helper">
                將自動繼承主帳戶的類型（{ACCOUNT_TYPE_LABELS[accType]}）與性質（
                {ACCOUNT_POLARITY_LABELS[accPolarity]}）。
              </p>
            ) : (
              <div className="row-2">
                <div className="field">
                  <label htmlFor="acc-type">帳戶類型</label>
                  <select
                    id="acc-type"
                    className="select"
                    value={accType}
                    onChange={(e) => {
                      const nextType = e.target.value as AccountType
                      setAccType(nextType)
                      setAccPolarity(defaultPolarityForAccountType(nextType))
                    }}
                  >
                    {(Object.keys(ACCOUNT_TYPE_LABELS) as AccountType[]).map((key) => (
                      <option key={key} value={key}>
                        {ACCOUNT_TYPE_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="acc-polarity">帳戶性質</label>
                  <select
                    id="acc-polarity"
                    className="select"
                    value={accPolarity}
                    onChange={(e) => setAccPolarity(e.target.value as AccountPolarity)}
                  >
                    <option value="asset">資產</option>
                    <option value="liability">負債</option>
                  </select>
                </div>
              </div>
            )}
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
            if (e.target === e.currentTarget) setDetailAccountId('')
          }}
        >
          <div className="sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">
                「{accountNameMap.get(selectedAccountDetails.account.id) || selectedAccountDetails.account.name}」交易明細 ({selectedAccountDetails.items.length})
              </h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setDetailAccountId('')}
              >
                ✕
              </button>
            </div>
            {selectedAccountDetails.items.length === 0 ? (
              <p className="helper">此帳戶目前還沒有任何交易紀錄。</p>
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

                  return (
                    <div key={tx.id} className="tx-item">
                      <div className="tx-left">
                        <div className="tx-title">
                          <span>{tx.category}</span>
                          {!tx.synced && <span className="badge pending">待同步</span>}
                        </div>
                        <div className="tx-meta">
                          {tx.date} ·{' '}
                          {tx.type === 'transfer'
                            ? `${accountNameMap.get(tx.accountId) || tx.accountId} → ${accountNameMap.get(tx.toAccountId || '') || tx.toAccountId || ''}`
                            : accountNameMap.get(tx.accountId) || tx.accountId}
                          {tx.note ? ` · ${tx.note}` : ''}
                        </div>
                      </div>
                      <div className="tx-right">
                        <span className={`tx-amount ${amountClass}`}>
                          {amountSign}${tx.amount.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {selectedCategoryDetails && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDetailCategoryId('')
          }}
        >
          <div className="sheet-modal">
            <div className="sheet-header">
              <h2 className="card-title">
                「{selectedCategoryDetails.category.name}」交易明細 ({selectedCategoryDetails.items.length})
              </h2>
              <button
                type="button"
                className="sheet-close-btn"
                aria-label="關閉"
                onClick={() => setDetailCategoryId('')}
              >
                ✕
              </button>
            </div>
            <p className="helper">
              類型：{TX_TYPE_LABELS[selectedCategoryDetails.category.txType]} · 合計金額 $
              {selectedCategoryDetails.totalAmount.toLocaleString()}
            </p>
            {selectedCategoryDetails.items.length === 0 ? (
              <p className="helper">此分類目前還沒有任何交易紀錄。</p>
            ) : (
              <div className="tx-list">
                {selectedCategoryDetails.items.map((tx) => (
                  <div key={tx.id} className="tx-item">
                    <div className="tx-left">
                      <div className="tx-title">
                        <span>{tx.category}</span>
                        {!tx.synced && <span className="badge pending">待同步</span>}
                      </div>
                      <div className="tx-meta">
                        {tx.date} ·{' '}
                        {tx.type === 'transfer'
                          ? `${accountNameMap.get(tx.accountId) || tx.accountId} → ${accountNameMap.get(tx.toAccountId || '') || tx.toAccountId || ''}`
                          : accountNameMap.get(tx.accountId) || tx.accountId}
                        {tx.note ? ` · ${tx.note}` : ''}
                      </div>
                    </div>
                    <div className="tx-right">
                      <span className={`tx-amount ${tx.type}`}>
                        {tx.type === 'expense' ? '-' : tx.type === 'income' ? '+' : '⇄ '}
                        ${tx.amount.toLocaleString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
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

      {accountMenuId && (() => {
        const target = accounts.find((a) => a.id === accountMenuId)
        if (!target) return null
        return (
          <div
            className="modal-backdrop"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) setAccountMenuId('')
            }}
          >
            <div className="sheet-modal">
              <div className="sheet-header">
                <h2 className="card-title">{target.name}</h2>
                <button
                  type="button"
                  className="sheet-close-btn"
                  aria-label="關閉"
                  onClick={() => setAccountMenuId('')}
                >
                  ✕
                </button>
              </div>
              <div className="action-sheet-list">
                <button
                  type="button"
                  className="action-sheet-btn"
                  onClick={() => {
                    setAccountMenuId('')
                    setDetailAccountId(target.id)
                  }}
                >
                  查看明細
                </button>
                <button
                  type="button"
                  className="action-sheet-btn"
                  disabled={busy}
                  onClick={() => {
                    setAccountMenuId('')
                    setEditingAccId(target.id)
                    setEditingAccName(target.name)
                  }}
                >
                  修改名稱
                </button>
                <button
                  type="button"
                  className="action-sheet-btn"
                  disabled={busy}
                  onClick={() => {
                    setAccountMenuId('')
                    void handleToggleArchiveAccount(target)
                  }}
                >
                  {target.isArchived ? '啟用帳戶' : '封存帳戶'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {categoryMenuId && (() => {
        const target = categoriesList.find((c) => c.id === categoryMenuId)
        if (!target) return null
        return (
          <div
            className="modal-backdrop"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) setCategoryMenuId('')
            }}
          >
            <div className="sheet-modal">
              <div className="sheet-header">
                <h2 className="card-title">{target.name}</h2>
                <button
                  type="button"
                  className="sheet-close-btn"
                  aria-label="關閉"
                  onClick={() => setCategoryMenuId('')}
                >
                  ✕
                </button>
              </div>
              <div className="action-sheet-list">
                <button
                  type="button"
                  className="action-sheet-btn"
                  onClick={() => {
                    setCategoryMenuId('')
                    setDetailCategoryId(target.id)
                  }}
                >
                  查看明細
                </button>
                <button
                  type="button"
                  className="action-sheet-btn"
                  disabled={busy}
                  onClick={() => {
                    setCategoryMenuId('')
                    setEditingCatId(target.id)
                    setEditingCatName(target.name)
                  }}
                >
                  修改名稱
                </button>
                <button
                  type="button"
                  className="action-sheet-btn"
                  disabled={busy}
                  onClick={() => {
                    setCategoryMenuId('')
                    void handleToggleArchiveCategory(target)
                  }}
                >
                  {target.isArchived ? '啟用分類' : '封存分類'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {tab === 'settings' && (
        <section className="card">
          <h2 className="card-title">Google 帳戶設定</h2>
          <p className="helper">
            登入 Google 後會自動在你的雲端硬碟建立或連結專屬的「SyncPenny 帳本」試算表（採用{' '}
            <code>drive.file</code> 最小權限，只存取此帳本）。
          </p>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-primary"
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
              <button type="button" className="btn btn-secondary" onClick={handleGoogleSignOut}>
                登出
              </button>
            )}
          </div>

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
        </section>
      )}

      <nav className="bottom-nav" aria-label="主導覽列">
        <div className="bottom-nav-inner">
          <button
            type="button"
            className={`nav-btn ${tab === 'add' ? 'active' : ''}`}
            onClick={() => handleSelectTab('add')}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 8v8M8 12h8" />
            </svg>
            <span>記帳</span>
          </button>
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
