import { useEffect, useMemo, useState } from 'react'
import './App.css'
import {
  type AuthSession,
  requestGoogleAccessToken,
  revokeGoogleAccessToken,
} from './google/gis'
import {
  appendTransactionsToSheet,
  createSyncPennySpreadsheet,
  fetchTransactionsFromSheet,
  findOrCreateSyncPennySpreadsheet,
  verifySpreadsheetAccess,
} from './google/sheets'
import {
  loadSyncConfig,
  loadTransactions,
  saveSyncConfig,
  saveTransactions,
} from './storage'
import {
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  PAYMENT_METHODS,
  type SyncConfig,
  type Transaction,
  type TransactionType,
} from './types'

type Tab = 'add' | 'list' | 'settings'

function getTodayDateString(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function App() {
  const [tab, setTab] = useState<Tab>('add')
  const [transactions, setTransactions] = useState<Transaction[]>(() => loadTransactions())
  const [config, setConfig] = useState<SyncConfig>(() => loadSyncConfig())
  const [authSession, setAuthSession] = useState<AuthSession | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'info' | 'success' | 'error'; text: string } | null>(
    null,
  )

  // Form state
  const [txType, setTxType] = useState<TransactionType>('expense')
  const [amountInput, setAmountInput] = useState('')
  const [category, setCategory] = useState<string>(EXPENSE_CATEGORIES[0])
  const [date, setDate] = useState<string>(getTodayDateString())
  const [paymentMethod, setPaymentMethod] = useState<string>(PAYMENT_METHODS[0])
  const [note, setNote] = useState('')

  const categories = txType === 'expense' ? EXPENSE_CATEGORIES : INCOME_CATEGORIES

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
      else income += tx.amount
    }
    return { expense, income, net: income - expense }
  }, [transactions, currentMonthPrefix])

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

  const handleTypeChange = (nextType: TransactionType) => {
    setTxType(nextType)
    setCategory(nextType === 'expense' ? EXPENSE_CATEGORIES[0] : INCOME_CATEGORIES[0])
  }

  const handleGoogleSignIn = async () => {
    setNotice(null)
    setBusy(true)
    try {
      const session = await requestGoogleAccessToken(config.clientId)
      setAuthSession(session)

      if (!config.spreadsheetId.trim()) {
        const sheet = await findOrCreateSyncPennySpreadsheet(
          session.accessToken,
          'SyncPenny 帳本',
          config.sheetName || 'Transactions',
        )
        updateConfig({
          spreadsheetId: sheet.spreadsheetId,
          spreadsheetTitle: sheet.spreadsheetTitle,
          sheetName: sheet.sheetName,
        })
        setNotice({
          kind: 'success',
          text: sheet.created
            ? `已登入 Google 並自動建立專屬試算表「${sheet.spreadsheetTitle}」，設定完成！`
            : `已登入 Google 並自動連結試算表「${sheet.spreadsheetTitle}」，設定完成！`,
        })
      } else {
        setNotice({ kind: 'success', text: 'Google 授權成功！' })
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

  const handleCreateSpreadsheet = async () => {
    if (!authSession || !isAuthValid) {
      setNotice({ kind: 'error', text: '請先完成 Google 登入授權' })
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const created = await createSyncPennySpreadsheet(
        authSession.accessToken,
        'SyncPenny 帳本',
        config.sheetName || 'Transactions',
      )
      updateConfig({
        spreadsheetId: created.spreadsheetId,
        spreadsheetTitle: created.spreadsheetTitle,
        sheetName: created.sheetName,
      })
      setNotice({
        kind: 'success',
        text: `已建立專屬試算表「${created.spreadsheetTitle}」，現在可以開始記帳並同步！`,
      })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '建立試算表失敗',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleVerifySpreadsheet = async () => {
    if (!authSession || !isAuthValid) {
      setNotice({ kind: 'error', text: '請先完成 Google 登入授權' })
      return
    }
    if (!config.spreadsheetId.trim()) {
      setNotice({ kind: 'error', text: '請先輸入試算表 ID' })
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const result = await verifySpreadsheetAccess(
        authSession.accessToken,
        config.spreadsheetId.trim(),
        config.sheetName.trim() || 'Transactions',
      )
      updateConfig({ spreadsheetTitle: result.spreadsheetTitle })
      setNotice({
        kind: 'success',
        text: `連線成功！試算表名稱：${result.spreadsheetTitle}`,
      })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '試算表連線測試失敗',
      })
    } finally {
      setBusy(false)
    }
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

  const handlePullFromSheet = async () => {
    if (!authSession || !isAuthValid || !config.spreadsheetId.trim()) {
      setNotice({ kind: 'error', text: '請先登入 Google 並設定試算表' })
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const remote = await fetchTransactionsFromSheet(
        authSession.accessToken,
        config.spreadsheetId.trim(),
        config.sheetName.trim() || 'Transactions',
      )
      const remoteIds = new Set(remote.map((r) => r.id))
      const localPendingOnly = transactions.filter((t) => !t.synced && !remoteIds.has(t.id))
      const merged = [...localPendingOnly, ...remote.reverse()]
      updateTransactions(merged)
      setNotice({ kind: 'success', text: `已從 Google Sheet 讀取 ${remote.length} 筆紀錄` })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '讀取試算表失敗',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleAddTransaction = async (e: React.FormEvent) => {
    e.preventDefault()
    const parsedAmount = Number(amountInput)
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setNotice({ kind: 'error', text: '請輸入大於 0 的金額' })
      return
    }

    const newTx: Transaction = {
      id: crypto.randomUUID(),
      date,
      type: txType,
      category,
      amount: parsedAmount,
      paymentMethod,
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
              <label htmlFor="payment">付款方式</label>
              <select
                id="payment"
                className="select"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
              >
                {PAYMENT_METHODS.map((pm) => (
                  <option key={pm} value={pm}>
                    {pm}
                  </option>
                ))}
              </select>
            </div>
          </div>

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
                  onClick={handlePullFromSheet}
                >
                  從 Google Sheet 重新讀取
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
                        {tx.date} · {tx.paymentMethod}
                        {tx.note ? ` · ${tx.note}` : ''}
                      </div>
                    </div>
                    <div className="tx-right">
                      <span className={`tx-amount ${tx.type}`}>
                        {tx.type === 'expense' ? '-' : '+'}${tx.amount.toLocaleString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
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

          <details>
            <summary className="helper" style={{ cursor: 'pointer', fontWeight: 600 }}>
              進階設定（選用：手動指定試算表或自訂 Client ID）
            </summary>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '12px' }}>
              <div className="field">
                <label htmlFor="client-id">Google OAuth Client ID</label>
                <input
                  id="client-id"
                  className="input"
                  type="text"
                  placeholder="xxxxxx.apps.googleusercontent.com"
                  value={config.clientId}
                  onChange={(e) => updateConfig({ clientId: e.target.value })}
                />
              </div>

              <div className="row-2">
                <div className="field">
                  <label htmlFor="sheet-id">試算表 ID</label>
                  <input
                    id="sheet-id"
                    className="input"
                    type="text"
                    placeholder="自動建立或手動貼上"
                    value={config.spreadsheetId}
                    onChange={(e) => updateConfig({ spreadsheetId: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="sheet-name">工作表分頁名稱</label>
                  <input
                    id="sheet-name"
                    className="input"
                    type="text"
                    value={config.sheetName}
                    onChange={(e) => updateConfig({ sheetName: e.target.value })}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={busy || !isAuthValid}
                  onClick={handleCreateSpreadsheet}
                >
                  另建新試算表
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busy || !isAuthValid || !config.spreadsheetId.trim()}
                  onClick={handleVerifySpreadsheet}
                >
                  測試試算表連線
                </button>
              </div>
            </div>
          </details>
        </section>
      )}

      <nav className="bottom-nav" aria-label="主導覽列">
        <div className="bottom-nav-inner">
          <button
            type="button"
            className={`nav-btn ${tab === 'add' ? 'active' : ''}`}
            onClick={() => setTab('add')}
          >
            記帳
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'list' ? 'active' : ''}`}
            onClick={() => setTab('list')}
          >
            明細 ({transactions.length})
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'settings' ? 'active' : ''}`}
            onClick={() => setTab('settings')}
          >
            設定
          </button>
        </div>
      </nav>
    </div>
  )
}

export default App
