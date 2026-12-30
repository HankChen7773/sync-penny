import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAllLocalData,
  clearCorruptedStorageKeys,
  getCorruptedStorageKeys,
  loadAccounts,
  loadCategories,
  loadCloudInvoices,
  loadRecurringRules,
  loadSyncConfig,
  loadTransactions,
  migrateRecurringAccountRefs,
  migrateTransactionAccountRefs,
  saveTransactions,
} from '../storage'
import type { Account, RecurringRule, Transaction } from '../types'

class MemoryStorage {
  private map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value))
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  keys(): string[] {
    return [...this.map.keys()]
  }
}

const TX_KEY = 'sync_penny_transactions_v1'
const ACC_KEY = 'sync_penny_accounts_v1'
const CAT_KEY = 'sync_penny_categories_v1'
const REC_KEY = 'sync_penny_recurring_v1'
const CFG_KEY = 'sync_penny_config_v1'
const INV_KEY = 'sync_penny_cloud_invoices_v1'

let store: MemoryStorage
beforeEach(() => {
  store = new MemoryStorage()
  vi.stubGlobal('localStorage', store)
  clearCorruptedStorageKeys()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('損壞備份與登記', () => {
  it('交易 JSON 損壞：回空陣列、登記損壞 key、原始字串另存備份', () => {
    store.setItem(TX_KEY, '{broken json')
    expect(loadTransactions()).toEqual([])
    expect(getCorruptedStorageKeys()).toContain(TX_KEY)
    expect(store.getItem(`${TX_KEY}_corrupt_backup`)).toBe('{broken json')
  })

  it('交易非陣列（物件）視為損壞', () => {
    store.setItem(TX_KEY, JSON.stringify({ a: 1 }))
    expect(loadTransactions()).toEqual([])
    expect(getCorruptedStorageKeys()).toContain(TX_KEY)
    expect(store.getItem(`${TX_KEY}_corrupt_backup`)).toBe('{"a":1}')
  })

  it('帳戶損壞/空陣列：回預設帳戶並登記備份', () => {
    store.setItem(ACC_KEY, 'not json')
    const accounts = loadAccounts()
    expect(accounts).toHaveLength(1)
    expect(accounts[0].name).toBe('現金錢包')
    expect(getCorruptedStorageKeys()).toContain(ACC_KEY)
    expect(store.getItem(`${ACC_KEY}_corrupt_backup`)).toBe('not json')

    clearCorruptedStorageKeys()
    store.setItem(ACC_KEY, '[]')
    expect(loadAccounts()).toHaveLength(1)
    expect(getCorruptedStorageKeys()).toContain(ACC_KEY)
  })

  it('分類/排程/發票清單損壞：回預設或空並登記', () => {
    store.setItem(CAT_KEY, '###')
    expect(loadCategories().length).toBeGreaterThan(0)
    store.setItem(REC_KEY, '{"x":1}')
    expect(loadRecurringRules()).toEqual([])
    store.setItem(INV_KEY, 'oops')
    expect(loadCloudInvoices()).toEqual([])
    expect(getCorruptedStorageKeys()).toEqual(
      expect.arrayContaining([CAT_KEY, REC_KEY, INV_KEY]),
    )
    expect(store.getItem(`${REC_KEY}_corrupt_backup`)).toBe('{"x":1}')
  })

  it('config 非物件 JSON 視為損壞，回預設值', () => {
    store.setItem(CFG_KEY, JSON.stringify(['array']))
    const cfg = loadSyncConfig()
    expect(cfg.spreadsheetId).toBe('')
    expect(cfg.sheetName).toBe('Transactions')
    expect(getCorruptedStorageKeys()).toContain(CFG_KEY)
  })

  it('無資料（key 不存在）不算損壞', () => {
    expect(loadTransactions()).toEqual([])
    expect(loadAccounts()).toHaveLength(1)
    expect(loadRecurringRules()).toEqual([])
    expect(loadCloudInvoices()).toEqual([])
    loadSyncConfig()
    expect(getCorruptedStorageKeys()).toEqual([])
  })

  it('clearCorruptedStorageKeys 只解除登記，備份保留', () => {
    store.setItem(TX_KEY, '{bad')
    loadTransactions()
    clearCorruptedStorageKeys()
    expect(getCorruptedStorageKeys()).toEqual([])
    expect(store.getItem(`${TX_KEY}_corrupt_backup`)).toBe('{bad')
  })
})

describe('clearAllLocalData', () => {
  it('清除全部資料 key、損壞備份與登記', () => {
    for (const key of [TX_KEY, ACC_KEY, CAT_KEY, REC_KEY, CFG_KEY, INV_KEY]) {
      store.setItem(key, '{bad')
      store.setItem(`${key}_corrupt_backup`, 'raw')
    }
    store.setItem('sync_penny_auth_session_v1', 'x')
    store.setItem('sync_penny_has_auth_v1', 'true')
    loadTransactions() // 產生損壞登記
    expect(getCorruptedStorageKeys().length).toBeGreaterThan(0)

    clearAllLocalData()
    expect(store.keys()).toEqual([])
    expect(getCorruptedStorageKeys()).toEqual([])
  })
})

describe('讀取正規化', () => {
  it('交易：syncState 缺失時由 synced 推導；金額/匯率轉數字', () => {
    store.setItem(
      TX_KEY,
      JSON.stringify([
        { id: 'a', type: 'expense', amount: '120', accountId: 'cash', synced: true },
        { id: 'b', type: 'weird', amount: 'abc', accountId: 'cash', synced: false },
        { id: 'c', type: 'transfer', amount: 100, accountId: 'cash', syncState: 'pendingDelete', exchangeRate: '2', toAmount: '200' },
      ]),
    )
    const [a, b, c] = loadTransactions()
    expect(a).toMatchObject({ amount: 120, syncState: 'synced', synced: true })
    expect(b).toMatchObject({ type: 'expense', amount: 0, syncState: 'pendingCreate' })
    expect(c).toMatchObject({ syncState: 'pendingDelete', synced: false, exchangeRate: 2, toAmount: 200 })
  })

  it('save/load 交易往返一致', () => {
    const tx: Transaction = {
      id: 'TX-1', date: '2026-12-30', type: 'expense', category: '午餐', amount: 100,
      accountId: 'cash', virtualAccountId: '', toAccountId: '', toVirtualAccountId: '',
      note: '', createdAt: '2026-12-30 12:00:00', relatedId: '', synced: false,
      syncState: 'pendingCreate', currency: 'TWD',
    }
    saveTransactions([tx])
    // load 會補齊 toCurrency/exchangeRate/toAmount 欄位（undefined/空字串）
    expect(loadTransactions()).toEqual([
      { ...tx, toCurrency: '', exchangeRate: undefined, toAmount: undefined },
    ])
  })

  it('帳戶：虛擬起始金額強制 0、幣別清空；舊 polarity/credit 判負債', () => {
    store.setItem(
      ACC_KEY,
      JSON.stringify([
        { id: 'v', name: '虛擬', kind: 'virtual', type: 'asset', initialBalance: 999, currency: 'USD' },
        { id: 'card', name: '卡', type: 'credit', initialBalance: '300' },
        { id: 'old-v', name: '舊虛擬', parentId: 'cash', polarity: 'liability' },
      ]),
    )
    const [v, card, oldV] = loadAccounts()
    expect(v).toMatchObject({ kind: 'virtual', initialBalance: 0, currency: '' })
    expect(card).toMatchObject({ kind: 'physical', type: 'liability', initialBalance: 300 })
    expect(oldV).toMatchObject({ kind: 'virtual', type: 'liability', legacyParentId: 'cash' })
  })

  it('排程：dayOfMonth null 保留（手動觸發不變每月 1 日）、超界夾住', () => {
    store.setItem(
      REC_KEY,
      JSON.stringify([
        { id: 'manual', txType: 'expense', amount: 100, accountId: 'cash', dayOfMonth: null },
        { id: 'r31', txType: 'expense', amount: 100, accountId: 'cash', dayOfMonth: 45 },
        { id: 'r0', txType: 'expense', amount: 100, accountId: 'cash', dayOfMonth: 0 },
        { id: 'off', txType: 'income', amount: 100, accountId: 'cash', dayOfMonth: 15, isActive: false },
      ]),
    )
    const rules = loadRecurringRules()
    expect(rules[0].dayOfMonth).toBeNull()
    expect(rules[1].dayOfMonth).toBe(31)
    expect(rules[2].dayOfMonth).toBe(1)
    expect(rules[3]).toMatchObject({ dayOfMonth: 15, isActive: false })
    expect(rules[0].isActive).toBe(true)
  })

  it('config：欄位 trim、缺欄位補預設', () => {
    store.setItem(CFG_KEY, JSON.stringify({ spreadsheetId: ' abc ', invoiceTriggerToken: ' tok ' }))
    const cfg = loadSyncConfig()
    expect(cfg.spreadsheetId).toBe('abc')
    expect(cfg.invoiceTriggerToken).toBe('tok')
    expect(cfg.accountsSheetName).toBe('Accounts')
    expect(cfg.clientId.length).toBeGreaterThan(0)
  })
})

describe('舊模型遷移', () => {
  const accounts: Account[] = [
    { id: 'cash', name: '現金', kind: 'physical', type: 'asset', initialBalance: 0, currency: 'TWD', isArchived: false, note: '' },
    { id: 'virt', name: '虛擬', kind: 'virtual', legacyParentId: 'cash', type: 'asset', initialBalance: 0, currency: '', isArchived: false, note: '' },
  ]
  const baseTx: Transaction = {
    id: 't1', date: '2026-01-01', type: 'expense', category: '其他', amount: 10,
    accountId: 'virt', note: '', createdAt: '', synced: true, currency: 'TWD',
  }

  it('交易帳戶是舊虛擬帳戶：實體改依附實體、虛擬填該帳戶；已有虛擬標籤不動', () => {
    const [migrated] = migrateTransactionAccountRefs(accounts, [baseTx])
    expect(migrated).toMatchObject({ accountId: 'cash', virtualAccountId: 'virt' })

    const [untouched] = migrateTransactionAccountRefs(accounts, [
      { ...baseTx, accountId: 'cash', virtualAccountId: 'virt' },
    ])
    expect(untouched).toMatchObject({ accountId: 'cash', virtualAccountId: 'virt' })
  })

  it('排程規則同樣遷移轉入側', () => {
    const rule: RecurringRule = {
      id: 'r1', txType: 'transfer', category: '轉帳', amount: 100, accountId: 'cash',
      toAccountId: 'virt', dayOfMonth: 1, note: '', lastPostedMonth: '', isActive: true,
    }
    const [migrated] = migrateRecurringAccountRefs(accounts, [rule])
    expect(migrated).toMatchObject({
      accountId: 'cash', virtualAccountId: '', toAccountId: 'cash', toVirtualAccountId: 'virt',
    })
  })
})
