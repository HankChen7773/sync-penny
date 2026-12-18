import { useEffect, useMemo, useState } from 'react'
import './App.css'
import {
  type AuthSession,
  requestGoogleAccessToken,
  revokeGoogleAccessToken,
} from './google/gis'
import {
  appendTransactionsToSheet,
  fetchAccountsFromSheet,
  fetchTransactionsFromSheet,
  findOrCreateSyncPennySpreadsheet,
  syncAccountsToSheet,
} from './google/sheets'
import {
  loadAccounts,
  loadSyncConfig,
  loadTransactions,
  saveAccounts,
  saveSyncConfig,
  saveTransactions,
} from './storage'
import {
  ACCOUNT_POLARITY_LABELS,
  ACCOUNT_TYPE_LABELS,
  type Account,
  type AccountPolarity,
  type AccountType,
  DEFAULT_ACCOUNTS,
  defaultPolarityForAccountType,
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  type SyncConfig,
  TRANSFER_CATEGORIES,
  type Transaction,
  type TransactionType,
} from './types'

type Tab = 'add' | 'list' | 'accounts' | 'settings'

function getTodayDateString(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function generateTransactionId(dateStr: string, cat: string): string {
  const compactDate = dateStr.replace(/-/g, '')
  return `${compactDate}-${cat}-${Date.now()}`
}

function App() {
  const [tab, setTab] = useState<Tab>('add')
  const [transactions, setTransactions] = useState<Transaction[]>(() => loadTransactions())
  const [accounts, setAccounts] = useState<Account[]>(() => loadAccounts())
  const [config, setConfig] = useState<SyncConfig>(() => loadSyncConfig())
  const [authSession, setAuthSession] = useState<AuthSession | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  )

  // Transaction form state
  const [txType, setTxType] = useState<TransactionType>('expense')
  const [amountInput, setAmountInput] = useState('')
  const [category, setCategory] = useState<string>(EXPENSE_CATEGORIES[0])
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

  // New account form state
  const [accName, setAccName] = useState('')
  const [accParentId, setAccParentId] = useState('')
  const [accType, setAccType] = useState<AccountType>('bank')
  const [accPolarity, setAccPolarity] = useState<AccountPolarity>('asset')
  const [accInitialBalance, setAccInitialBalance] = useState('0')
  const [accNote, setAccNote] = useState('')

  const categories =
    txType === 'expense'
      ? EXPENSE_CATEGORIES
      : txType === 'income'
        ? INCOME_CATEGORIES
        : TRANSFER_CATEGORIES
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

  useEffect(() => {
    if (!authSession) return
    const msLeft = Math.max(0, authSession.expiresAt - Date.now() - 15_000)
    const timer = window.setTimeout(() => setAuthSession(null), msLeft)
    return () => window.clearTimeout(timer)
  }, [authSession])

  const pendingTransactions = useMemo(
    () => transactions.filter((t) => !t.synced),
    [transactions],
  )

  const currentMonthPrefix = date.slice(0, 7)
  const monthlyStats = useMemo(() => {
    let expense = 0
    let income = 0
    for (const tx of transactions) {
      if (!tx.date.startsWith(currentMonthPrefix)) continue
      if (tx.type === 'expense') expense += tx.amount
      else if (tx.type === 'income') income += tx.amount
    }
    return { expense, income, net: income - expense }
  }, [transactions, currentMonthPrefix])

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

  const handleTypeChange = (nextType: TransactionType) => {
    setTxType(nextType)
    setCategory(
      nextType === 'expense'
        ? EXPENSE_CATEGORIES[0]
        : nextType === 'income'
          ? INCOME_CATEGORIES[0]
          : TRANSFER_CATEGORIES[0],
    )
  }

  const handleGoogleSignIn = async () => {
    setNotice(null)
    setBusy(true)
    try {
      const session = await requestGoogleAccessToken(config.clientId)
      setAuthSession(session)

      const sheet = await findOrCreateSyncPennySpreadsheet(
        session.accessToken,
        'SyncPenny 帳本',
        config.sheetName || 'Transactions',
        config.accountsSheetName || 'Accounts',
      )

      if (!config.spreadsheetId.trim()) {
        updateConfig({
          spreadsheetId: sheet.spreadsheetId,
          spreadsheetTitle: sheet.spreadsheetTitle,
          sheetName: sheet.sheetName,
          accountsSheetName: sheet.accountsSheetName,
        })
      }

      if (sheet.created) {
        await syncAccountsToSheet(
          session.accessToken,
          sheet.spreadsheetId,
          sheet.accountsSheetName,
          accounts,
        )
        setNotice({
          kind: 'success',
          text: `已登入 Google 並自動建立專屬試算表「${sheet.spreadsheetTitle}」，設定完成！`,
        })
      } else {
        const remoteAccounts = await fetchAccountsFromSheet(
          session.accessToken,
          sheet.spreadsheetId,
          sheet.accountsSheetName,
        )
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
    setAuthSession(null)
    setNotice({ kind: 'info', text: '已清除本次登入工作階段' })
  }

  const syncPendingToGoogle = async (targetList?: Transaction[]) => {
    const list = targetList ?? transactions
    const pending = list.filter((t) => !t.synced)
    if (pending.length === 0) return

    if (!authSession || !isAuthValid) {
      setNotice({ kind: 'error', text: 'Google 授權已過期或尚未登入，請到「設定」重新授權後再同步' })
      return
    }
    if (!config.spreadsheetId.trim()) {
      setNotice({ kind: 'error', text: '尚未設定目標 Google Sheet，請先到「設定」完成連線' })
      return
    }

    setBusy(true)
    try {
      await appendTransactionsToSheet(
        authSession.accessToken,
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
    if (!authSession || !isAuthValid || !config.spreadsheetId.trim()) {
      if (!silent) {
        setNotice({ kind: 'error', text: '請先登入 Google 並設定試算表' })
      }
      return
    }
    setBusy(true)
    if (!silent) setNotice(null)
    try {
      const [remoteTx, remoteAccounts] = await Promise.all([
        fetchTransactionsFromSheet(
          authSession.accessToken,
          config.spreadsheetId.trim(),
          config.sheetName.trim() || 'Transactions',
        ),
        fetchAccountsFromSheet(
          authSession.accessToken,
          config.spreadsheetId.trim(),
          config.accountsSheetName.trim() || 'Accounts',
        ),
      ])

      if (remoteAccounts.length > 0) {
        updateAccounts(remoteAccounts)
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
    if (nextTab === 'list' && isAuthValid && isSheetConfigured) {
      void pullFromSheet(true)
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

    const newTx: Transaction = {
      id: generateTransactionId(date, category),
      date,
      type: txType,
      category,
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

    if (isAuthValid && isSheetConfigured) {
      await syncPendingToGoogle(nextList)
    } else {
      setNotice({
        kind: 'info',
        text: '已先儲存於本地！完成 Google Sheet 連線後可一鍵同步。',
      })
    }
  }

  const pushAccountsIfConnected = async (nextAccounts: Account[], successText: string) => {
    if (!authSession || !isAuthValid || !config.spreadsheetId.trim()) {
      setNotice({ kind: 'info', text: `${successText}（尚未連線 Google，已先存於本機）` })
      return
    }
    setBusy(true)
    try {
      await syncAccountsToSheet(
        authSession.accessToken,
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
    const newAcc: Account = {
      id: `ACC-${Date.now()}`,
      name: trimmedName,
      parentId: accParentId,
      polarity: accPolarity,
      type: accType,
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

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1 className="brand-title">SyncPenny</h1>
          <span className="brand-sub">
            {config.spreadsheetTitle ? `帳本：${config.spreadsheetTitle}` : '個人 Google Sheet 記帳'}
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

          <div className="field">
            <label htmlFor="amount">金額 (NT$)</label>
            <input
              id="amount"
              className="input amount-input"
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

          <div className="field">
            <label>分類</label>
            <div className="chips">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`chip ${category === cat ? 'selected' : ''}`}
                  onClick={() => setCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          <div className="row-2">
            <div className="field">
              <label htmlFor="account">{txType === 'transfer' ? '轉出帳戶' : '帳戶'}</label>
              <select
                id="account"
                className="select"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
              >
                {orderedActiveAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.parentId ? `↳ ${accountNameMap.get(acc.id)}` : acc.name}
                  </option>
                ))}
              </select>
            </div>
            {txType === 'transfer' ? (
              <div className="field">
                <label htmlFor="to-account">轉入帳戶</label>
                <select
                  id="to-account"
                  className="select"
                  value={toAccountId}
                  onChange={(e) => setToAccountId(e.target.value)}
                >
                  {activeAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}
                    </option>
                  ))}
                </select>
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
        <>
          <section className="card">
            <h2 className="card-title">{currentMonthPrefix} 本月統計</h2>
            <div className="summary-grid">
              <div className="summary-box">
                <div className="summary-label">支出</div>
                <div className="summary-value expense">${monthlyStats.expense.toLocaleString()}</div>
              </div>
              <div className="summary-box">
                <div className="summary-label">收入</div>
                <div className="summary-value income">${monthlyStats.income.toLocaleString()}</div>
              </div>
              <div className="summary-box">
                <div className="summary-label">結餘</div>
                <div className="summary-value">${monthlyStats.net.toLocaleString()}</div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {pendingTransactions.length > 0 && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => syncPendingToGoogle()}
                >
                  立即同步待上傳 ({pendingTransactions.length})
                </button>
              )}
              {isAuthValid && isSheetConfigured && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={busy}
                  onClick={() => pullFromSheet(false)}
                >
                  {busy ? '讀取中...' : '從 Google Sheet 重新讀取'}
                </button>
              )}
            </div>
          </section>

          <section className="card">
            <h2 className="card-title">近期紀錄 ({transactions.length})</h2>
            {transactions.length === 0 ? (
              <p className="helper">目前還沒有記帳資料，快去記下第一筆吧！</p>
            ) : (
              <div className="tx-list">
                {transactions.map((tx) => (
                  <div key={tx.id} className="tx-item">
                    <div className="tx-left">
                      <div className="tx-title">
                        <span>{tx.category}</span>
                        <span className={`badge ${tx.synced ? 'synced' : 'pending'}`}>
                          {tx.synced ? '已同步' : '待同步'}
                        </span>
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
          </section>
        </>
      )}

      {tab === 'accounts' && (
        <>
          <section className="card">
            <h2 className="card-title">資產與負債概況</h2>
            <div className="summary-grid">
              <div className="summary-box">
                <div className="summary-label">正項帳戶</div>
                <div className="summary-value income">${accountSummary.assets.toLocaleString()}</div>
              </div>
              <div className="summary-box">
                <div className="summary-label">負項帳戶</div>
                <div className="summary-value expense">
                  ${accountSummary.liabilities.toLocaleString()}
                </div>
              </div>
              <div className="summary-box">
                <div className="summary-label">淨資產</div>
                <div className="summary-value">${accountSummary.netWorth.toLocaleString()}</div>
              </div>
            </div>
          </section>

          <section className="card">
            <h2 className="card-title">帳戶總覽 ({accounts.length})</h2>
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

                  return (
                    <div key={parent.id} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div className="tx-item">
                        <div className="tx-left">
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
                        </div>
                        <div className="tx-right">
                          <span className={`tx-amount ${physicalTotal < 0 ? 'expense' : 'income'}`}>
                            ${physicalTotal.toLocaleString()}
                          </span>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            disabled={busy}
                            onClick={() => handleToggleArchiveAccount(parent)}
                          >
                            {parent.isArchived ? '啟用' : '封存'}
                          </button>
                        </div>
                      </div>

                      {children.map((child) => {
                        const childBal = accountBalances.get(child.id) ?? child.initialBalance
                        return (
                          <div
                            key={child.id}
                            className="tx-item"
                            style={{ marginLeft: '18px', borderLeft: '3px solid #94a3b8' }}
                          >
                            <div className="tx-left">
                              <div className="tx-title">
                                <span>↳ {child.name}</span>
                                <span className="badge synced">子帳戶</span>
                                {child.isArchived && <span className="badge pending">已封存</span>}
                              </div>
                              <div className="tx-meta">
                                期初 ${child.initialBalance.toLocaleString()} · {child.currency}
                                {child.note ? ` · ${child.note}` : ''}
                              </div>
                            </div>
                            <div className="tx-right">
                              <span className={`tx-amount ${childBal < 0 ? 'expense' : 'income'}`}>
                                ${childBal.toLocaleString()}
                              </span>
                              <button
                                type="button"
                                className="btn btn-outline btn-sm"
                                disabled={busy}
                                onClick={() => handleToggleArchiveAccount(child)}
                              >
                                {child.isArchived ? '啟用' : '封存'}
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )
                })}
            </div>
          </section>

          <form className="card" onSubmit={handleAddAccount}>
            <h2 className="card-title">新增帳戶 / 虛擬子帳戶</h2>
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
            <div className="row-2">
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
            </div>

            <div className="field">
              <label htmlFor="acc-polarity">帳戶性質（正項 / 負項）</label>
              <select
                id="acc-polarity"
                className="select"
                value={accPolarity}
                onChange={(e) => setAccPolarity(e.target.value as AccountPolarity)}
              >
                <option value="asset">正項帳戶（資產：現金、銀行、電子錢包）</option>
                <option value="liability">負項帳戶（負債：信用卡、貸款）</option>
              </select>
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
        </>
      )}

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
            記帳
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'list' ? 'active' : ''}`}
            onClick={() => handleSelectTab('list')}
          >
            明細 ({transactions.length})
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'accounts' ? 'active' : ''}`}
            onClick={() => handleSelectTab('accounts')}
          >
            帳戶 ({activeAccounts.length})
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'settings' ? 'active' : ''}`}
            onClick={() => handleSelectTab('settings')}
          >
            設定
          </button>
        </div>
      </nav>
    </div>
  )
}

export default App
