import type { SyncConfig, Transaction } from './types'

const TX_STORAGE_KEY = 'sync_penny_transactions_v1'
const CONFIG_STORAGE_KEY = 'sync_penny_config_v1'

export const DEFAULT_GOOGLE_CLIENT_ID =
  '426760069264-975lg89hck9nd0c0kpi1c12dci5iilt9.apps.googleusercontent.com'

export function loadTransactions(): Transaction[] {
  try {
    const raw = localStorage.getItem(TX_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as Transaction[]) : []
  } catch {
    return []
  }
}

export function saveTransactions(transactions: Transaction[]): void {
  localStorage.setItem(TX_STORAGE_KEY, JSON.stringify(transactions))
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
  }

  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<SyncConfig>
    return {
      clientId: parsed.clientId?.trim() || defaults.clientId,
      spreadsheetId: parsed.spreadsheetId?.trim() || '',
      spreadsheetTitle: parsed.spreadsheetTitle?.trim() || '',
      sheetName: parsed.sheetName?.trim() || 'Transactions',
    }
  } catch {
    return defaults
  }
}

export function saveSyncConfig(config: SyncConfig): void {
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config))
}
