import { createDefaultAccounts, createDefaultCategories } from '../id'
import { txToAmount, type Aggregates } from '../aggregates'
import { periodBalances } from '../lib/analysis'
import { normalizeLastPostedMonth } from '../lib/recurring'
import {
  type Account,
  type AccountType,
  type CategoryItem,
  type CloudInvoice,
  type FamilyMember,
  type FamilyRequest,
  type FamilyRequestStatus,
  type RecurringRule,
  type Transaction,
  type TransactionType,
} from '../types'

const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets'

/** 台灣時間（UTC+8，無日光節約）字串：YYYY-MM-DD HH:mm:ss。寫入試算表的時間一律用此格式。 */
export function formatTaipeiDateTime(date: Date): string {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')
}
const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files'

function colLetter(n: number): string {
  let result = ''
  let x = n
  while (x > 0) {
    const rem = (x - 1) % 26
    result = String.fromCharCode(65 + rem) + result
    x = Math.floor((x - 1) / 26)
  }
  return result
}

const GOOGLE_FETCH_TIMEOUT_MS = 30_000
const GOOGLE_FETCH_MAX_RETRIES = 3

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Google API 統一入口：30 秒 timeout；429（請求被拒、未處理）所有方法重試，
 * 5xx 只重試 GET/PUT（POST append 結果不明，重試可能重複寫入）。
 * 指數退避 0.5s/1s/2s 加 jitter，最多重試 3 次。
 */
async function googleFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method || 'GET').toUpperCase()
  let lastError: unknown = null
  for (let attempt = 0; attempt <= GOOGLE_FETCH_MAX_RETRIES; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), GOOGLE_FETCH_TIMEOUT_MS)
    try {
      const res = await fetch(url, { ...init, signal: controller.signal })
      const retryable =
        res.status === 429 || (res.status >= 500 && (method === 'GET' || method === 'PUT'))
      if (!retryable || attempt === GOOGLE_FETCH_MAX_RETRIES) return res
      await res.body?.cancel().catch(() => {})
    } catch (err) {
      lastError = err
      const isTimeout = err instanceof DOMException && err.name === 'AbortError'
      if (attempt === GOOGLE_FETCH_MAX_RETRIES) {
        throw isTimeout ? new Error('Google Sheets API 連線逾時（30 秒），請稍後再試') : err
      }
      // 網路錯誤/逾時：GET/PUT 可安全重試，POST 結果不明不重試
      if (method !== 'GET' && method !== 'PUT') throw err
    } finally {
      clearTimeout(timer)
    }
    await sleep(500 * 2 ** attempt + Math.random() * 250)
  }
  throw lastError instanceof Error ? lastError : new Error('Google Sheets API 連線失敗')
}

/** UNFORMATTED_VALUE 回傳的數字/布林正規化為字串，維持既有解析邏輯 */
function normalizeCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  return String(value)
}
function normalizeRows(values: unknown[][] | undefined): string[][] {
  return (values ?? []).map((row) => row.map(normalizeCell))
}

/** 金額/匯率解析：容忍手動輸入的千分位逗號與空白（App 本身寫純數字） */
function parseSheetNumber(value: string | undefined): number {
  if (value === undefined) return NaN
  return Number(value.replace(/[\s,]/g, ''))
}

/** Sheets 日期序列號（1899-12-30 起算）偵測：純數字且在合理範圍才換算 */
function sheetSerialToDate(value: string | undefined): Date | null {
  const raw = value?.trim() ?? ''
  if (!/^\d+(\.\d+)?$/.test(raw)) return null
  const serial = Number(raw)
  if (serial < 20000 || serial > 80000) return null
  return new Date(Date.UTC(1899, 11, 30) + Math.round(serial * 86400000))
}
const pad2 = (n: number) => String(n).padStart(2, '0')
/** 日期欄：序列號換 yyyy-MM-dd，一般日期字串原樣保留 */
function parseSheetDate(value: string | undefined): string {
  const d = sheetSerialToDate(value)
  if (!d) return value || ''
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}
/** 日期時間欄：序列號（含小數時刻）換 yyyy-MM-dd HH:mm:ss，字串原樣保留 */
function parseSheetDateTime(value: string | undefined): string {
  const d = sheetSerialToDate(value)
  if (!d) return value || ''
  return `${parseSheetDate(value)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`
}

/** 讀取單一範圍（UNFORMATTED_VALUE，避免顯示格式如 1,000 污染數值解析） */
async function getValues(
  accessToken: string,
  spreadsheetId: string,
  range: string,
): Promise<string[][]> {
  const res = await googleFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  )
  const data = await parseGoogleResponse<{ values?: unknown[][] }>(res)
  return normalizeRows(data.values)
}

/** 一次讀取多個範圍（values:batchGet），回傳順序與 ranges 相同 */
export async function batchGetValues(
  accessToken: string,
  spreadsheetId: string,
  ranges: string[],
): Promise<string[][][]> {
  if (ranges.length === 0) return []
  const params = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE' })
  for (const range of ranges) params.append('ranges', range)
  const res = await googleFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchGet?${params.toString()}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  )
  const data = await parseGoogleResponse<{ valueRanges?: Array<{ values?: unknown[][] }> }>(res)
  return ranges.map((_, i) => normalizeRows(data.valueRanges?.[i]?.values))
}

/**
 * 整表寫入（單次 PUT，空白列補齊到舊長度）：原子完成，不留尾段幽靈列。
 * rows 含表頭列。previousRowCount 未提供時先讀現有列數。
 */
async function writeWholeSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  rows: Array<Array<string | number>>,
  colCount: number,
  previousRowCount?: number,
): Promise<void> {
  const lastCol = colLetter(colCount)
  let oldCount = previousRowCount
  if (oldCount === undefined) {
    const existing = await getValues(accessToken, spreadsheetId, `${sheetName}!A1:${lastCol}`)
    oldCount = existing.length
  }
  const totalRows = Math.max(rows.length, oldCount)
  const blankRow = Array.from({ length: colCount }, () => '')
  const padded = [
    ...rows,
    ...Array.from({ length: totalRows - rows.length }, () => [...blankRow]),
  ]
  const range = `${sheetName}!A1:${lastCol}${totalRows}`
  await parseGoogleResponse(
    await googleFetch(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ range, majorDimension: 'ROWS', values: padded }),
      },
    ),
  )
}

/** 以絕對 ID 驗證試算表存在且目前帳號可存取，回傳標題；404/403 回 null，暫時性錯誤拋錯（帶 status） */
export async function verifySpreadsheetAccess(
  accessToken: string,
  spreadsheetId: string,
): Promise<{ spreadsheetId: string; spreadsheetTitle: string } | null> {
  const res = await googleFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}?fields=properties.title`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  )
  if (res.status === 404 || res.status === 403) return null
  if (!res.ok) {
    // 429/5xx/401 等暫時性錯誤：拋錯讓呼叫端中止重試，不可誤判為帳本不存在而誤綁/新建
    const err = new Error(`驗證試算表存取失敗（HTTP ${res.status}），請稍後再試`) as Error & {
      status?: number
    }
    err.status = res.status
    throw err
  }
  const data = (await res.json().catch(() => ({}))) as { properties?: { title?: string } }
  return { spreadsheetId, spreadsheetTitle: data.properties?.title || 'SyncPenny 帳本' }
}

export async function listExistingSyncPennySpreadsheets(
  accessToken: string,
  title = 'SyncPenny 帳本',
): Promise<Array<{ spreadsheetId: string; spreadsheetTitle: string }>> {
  const escapedTitle = title.replace(/'/g, "\\'")
  const query = `name='${escapedTitle}' and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`
  const url = `${DRIVE_FILES_API}?q=${encodeURIComponent(query)}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=10`
  const res = await googleFetch(url, { headers: { Authorization: `Bearer ${accessToken}` } })
  const data = await parseGoogleResponse<{
    files?: Array<{ id?: string; name?: string }>
  }>(res)
  return (data.files ?? [])
    .filter((f) => f.id)
    .map((f) => ({ spreadsheetId: f.id!, spreadsheetTitle: f.name || title }))
}

export const SHEET_HEADERS = [
  'ID',
  '日期',
  '類型',
  '分類',
  '金額',
  '帳戶',
  '轉入帳戶',
  '備註',
  '建立時間',
  '關聯單號',
  '幣別',
  '轉入幣別',
  '匯率',
  '轉入金額',
  '虛擬帳戶',
  '轉入虛擬帳戶',
]

export const ACCOUNT_HEADERS = [
  'ID',
  '帳戶名稱',
  '帳戶類別',
  '帳戶類型',
  '起始金額',
  '幣別',
  '封存',
  '備註',
  '舊依附實體帳戶ID',
  '排序',
]

export const CATEGORY_HEADERS = [
  'ID',
  '分類名稱',
  '上層分類',
  '交易類型',
  '封存',
  '排序',
]

export const CLOUD_INVOICE_HEADERS = [
  '發票號碼','日期','時間','期別','分類ID','分類','金額','幣別','賣方統編','店家','賣方分類','品項','中獎狀態','中獎金額','入帳狀態','入帳交易ID','實體帳戶','虛擬帳戶','備註','抓取時間',
]

export const RECURRING_HEADERS = [
  'ID',
  '類型',
  '分類',
  '金額',
  '帳戶',
  '轉入帳戶',
  '每月日期',
  '備註',
  '上次入帳月份',
  '啟用',
  '匯率',
  '虛擬帳戶',
  '轉入虛擬帳戶',
  '手續費',
]

async function parseGoogleResponse<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; status?: string }
  }
  if (!res.ok) {
    const msg = data.error?.message || `Google Sheets API 錯誤 (${res.status})`
    throw new Error(msg)
  }
  return data as T
}

export async function findExistingSyncPennySpreadsheet(
  accessToken: string,
  title = 'SyncPenny 帳本',
): Promise<{ spreadsheetId: string; spreadsheetTitle: string } | null> {
  const escapedTitle = title.replace(/'/g, "\\'")
  const query = `name='${escapedTitle}' and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`
  const url = `${DRIVE_FILES_API}?q=${encodeURIComponent(query)}&fields=files(id,name)&orderBy=modifiedTime desc&pageSize=1`

  const res = await googleFetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  })

  const data = await parseGoogleResponse<{
    files?: Array<{ id?: string; name?: string }>
  }>(res)

  const file = data.files?.[0]
  if (!file?.id) return null
  return {
    spreadsheetId: file.id,
    spreadsheetTitle: file.name || title,
  }
}

export async function findOrCreateSyncPennySpreadsheet(
  accessToken: string,
  title = 'SyncPenny 帳本',
  preferredSpreadsheetId = '',
  sheetName = 'Transactions',
  accountsSheetName = 'Accounts',
  categoriesSheetName = 'Categories',
  recurringSheetName = 'Recurring',
  summarySheetName = 'Summary',
): Promise<{
  spreadsheetId: string
  spreadsheetTitle: string
  sheetName: string
  accountsSheetName: string
  categoriesSheetName: string
  recurringSheetName: string
  summarySheetName: string
  created: boolean
  accounts?: Account[]
  categories?: CategoryItem[]
}> {
  // 先以已存的絕對 ID 綁定（改名/同名不受影響），存取失敗才用名稱搜尋
  const existing =
    (preferredSpreadsheetId.trim()
      ? await verifySpreadsheetAccess(accessToken, preferredSpreadsheetId.trim())
      : null) ?? (await findExistingSyncPennySpreadsheet(accessToken, title))
  if (existing) {
    await ensureSheetTabExists(accessToken, existing.spreadsheetId, accountsSheetName)
    await ensureSheetTabExists(accessToken, existing.spreadsheetId, categoriesSheetName)
    await ensureSheetTabExists(accessToken, existing.spreadsheetId, recurringSheetName)
    await ensureSheetTabExists(accessToken, existing.spreadsheetId, summarySheetName)
    await ensureSheetTabExists(accessToken, existing.spreadsheetId, 'CloudInvoices')
    await writeHeaderRow(accessToken, existing.spreadsheetId, 'CloudInvoices', CLOUD_INVOICE_HEADERS)
    await writeHeaderRow(accessToken, existing.spreadsheetId, sheetName, SHEET_HEADERS)
    await writeHeaderRow(accessToken, existing.spreadsheetId, recurringSheetName, RECURRING_HEADERS)
    return {
      spreadsheetId: existing.spreadsheetId,
      spreadsheetTitle: existing.spreadsheetTitle,
      sheetName,
      accountsSheetName,
      categoriesSheetName,
      recurringSheetName,
      summarySheetName,
      created: false,
    }
  }

  const created = await createSyncPennySpreadsheet(
    accessToken,
    title,
    sheetName,
    accountsSheetName,
    categoriesSheetName,
    recurringSheetName,
    summarySheetName,
  )
  return { ...created, created: true }
}

export async function createSyncPennySpreadsheet(
  accessToken: string,
  title = 'SyncPenny 帳本',
  sheetName = 'Transactions',
  accountsSheetName = 'Accounts',
  categoriesSheetName = 'Categories',
  recurringSheetName = 'Recurring',
  summarySheetName = 'Summary',
  initialAccounts: Account[] = createDefaultAccounts(),
  initialCategories: CategoryItem[] = createDefaultCategories(),
): Promise<{
  spreadsheetId: string
  spreadsheetTitle: string
  sheetName: string
  accountsSheetName: string
  categoriesSheetName: string
  recurringSheetName: string
  summarySheetName: string
  accounts: Account[]
  categories: CategoryItem[]
}> {
  const res = await googleFetch(SHEETS_API_BASE, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: { title },
      sheets: [
        { properties: { title: sheetName } },
        { properties: { title: accountsSheetName } },
        { properties: { title: categoriesSheetName } },
        { properties: { title: recurringSheetName } },
        { properties: { title: summarySheetName } },
        { properties: { title: 'CloudInvoices' } },
      ],
    }),
  })

  const created = await parseGoogleResponse<{
    spreadsheetId: string
    properties?: { title?: string }
  }>(res)

  await writeHeaderRow(accessToken, created.spreadsheetId, sheetName, SHEET_HEADERS)
  await writeHeaderRow(accessToken, created.spreadsheetId, recurringSheetName, RECURRING_HEADERS)
  await writeHeaderRow(accessToken, created.spreadsheetId, 'CloudInvoices', CLOUD_INVOICE_HEADERS)
  await syncAccountsToSheet(
    accessToken,
    created.spreadsheetId,
    accountsSheetName,
    initialAccounts,
  )
  await syncCategoriesToSheet(
    accessToken,
    created.spreadsheetId,
    categoriesSheetName,
    initialCategories,
  )

  return {
    spreadsheetId: created.spreadsheetId,
    spreadsheetTitle: created.properties?.title || title,
    sheetName,
    accountsSheetName,
    categoriesSheetName,
    recurringSheetName,
    summarySheetName,
    accounts: initialAccounts,
    categories: initialCategories,
  }
}

const ensuredTabsCache = new Map<string, Promise<boolean>>()

/** 確保分頁存在（session 內快取，避免每次 pull 重複查 metadata）。回傳是否為本次新建。 */
async function ensureSheetTabExistsInternal(
  accessToken: string,
  spreadsheetId: string,
  tabName: string,
): Promise<boolean> {
  const cacheKey = `${spreadsheetId}::${tabName}`
  const cached = ensuredTabsCache.get(cacheKey)
  if (cached) return cached
  const task = (async (): Promise<boolean> => {
    const metaRes = await googleFetch(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.title`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    )
    const meta = await parseGoogleResponse<{
      sheets?: Array<{ properties?: { title?: string } }>
    }>(metaRes)
    if (meta.sheets?.some((sh) => sh.properties?.title === tabName)) return false
    const addRes = await googleFetch(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          requests: [{ addSheet: { properties: { title: tabName } } }],
        }),
      },
    )
    await parseGoogleResponse(addRes)
    return true
  })()
  ensuredTabsCache.set(cacheKey, task)
  try {
    return await task
  } catch (err) {
    ensuredTabsCache.delete(cacheKey)
    throw err
  }
}

export async function ensureSheetTabExists(
  accessToken: string,
  spreadsheetId: string,
  tabName: string,
): Promise<void> {
  await ensureSheetTabExistsInternal(accessToken, spreadsheetId, tabName)
}

/**
 * 一次確保多個分頁存在：metadata 只查一次、缺的分頁一次 batchUpdate 補齊。
 * session 快取命中時零請求。回傳本次新建的分頁名稱集合（新建旗標只回報一次）。
 */
export async function ensureSheetTabsExist(
  accessToken: string,
  spreadsheetId: string,
  tabNames: string[],
): Promise<Set<string>> {
  const created = new Set<string>()
  const uncached: string[] = []
  for (const tabName of tabNames) {
    const cached = ensuredTabsCache.get(`${spreadsheetId}::${tabName}`)
    if (!cached) {
      uncached.push(tabName)
    } else if (await cached) {
      created.add(tabName)
      ensuredTabsCache.set(`${spreadsheetId}::${tabName}`, Promise.resolve(false))
    }
  }
  if (uncached.length === 0) return created
  const metaRes = await googleFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.title`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  )
  const meta = await parseGoogleResponse<{
    sheets?: Array<{ properties?: { title?: string } }>
  }>(metaRes)
  const existingTitles = new Set((meta.sheets ?? []).map((sh) => sh.properties?.title))
  const toCreate = uncached.filter((tabName) => !existingTitles.has(tabName))
  if (toCreate.length > 0) {
    const addRes = await googleFetch(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          requests: toCreate.map((tabName) => ({
            addSheet: { properties: { title: tabName } },
          })),
        }),
      },
    )
    await parseGoogleResponse(addRes)
    for (const tabName of toCreate) created.add(tabName)
  }
  for (const tabName of uncached) {
    ensuredTabsCache.set(`${spreadsheetId}::${tabName}`, Promise.resolve(false))
  }
  return created
}

export async function writeHeaderRow(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  headers: string[],
): Promise<void> {
  const lastCol = headers.length <= 26 ? String.fromCharCode(64 + headers.length) : 'Z'
  const range = `${sheetName}!A1:${lastCol}1`
  const res = await googleFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        range,
        majorDimension: 'ROWS',
        values: [headers],
      }),
    },
  )

  await parseGoogleResponse(res)
}

export async function syncAccountsToSheet(
  accessToken: string,
  spreadsheetId: string,
  accountsSheetName: string,
  accounts: Account[],
): Promise<void> {
  await ensureSheetTabExists(accessToken, spreadsheetId, accountsSheetName)

  const rows = [
    ACCOUNT_HEADERS,
    ...accounts.map((acc) => [
      acc.id,
      acc.name,
      acc.kind === 'virtual' ? '虛擬' : '實體',
      acc.type === 'liability' ? '負債' : '資產',
      acc.kind === 'virtual' ? 0 : acc.initialBalance,
      acc.kind === 'virtual' ? '' : acc.currency,
      acc.isArchived ? 'TRUE' : 'FALSE',
      acc.note,
      acc.legacyParentId || '',
      acc.sortOrder ?? '',
    ]),
  ]

  await writeWholeSheet(accessToken, spreadsheetId, accountsSheetName, rows, ACCOUNT_HEADERS.length)
}

function parseAccounts(rows: string[][]): Account[] {
  if (rows.length === 0) return []

  const isTypeMarker = (val?: string) =>
    val === '資產' ||
    val === '負債' ||
    val === '正項' ||
    val === '負項' ||
    val === 'asset' ||
    val === 'liability'
  const parseTypeMarker = (val?: string): AccountType =>
    val === '負債' || val === '負項' || val === 'liability' ? 'liability' : 'asset'

  return rows
    .filter((row) => row.length >= 2 && row[0]?.trim())
    .map((row): Account => {
      if (isTypeMarker(row[3])) {
        // 偵測新 8 欄 (col 4 為數字期初餘額) 或舊 9 欄 (col 4 為 cash/bank/credit)
        const isNineCol = row[4] === 'cash' || row[4] === 'bank' || row[4] === 'ewallet' || row[4] === 'credit'
        const kindCell = row[2]?.trim() || ''
        const isVirtual = kindCell === '虛擬' || (kindCell !== '' && kindCell !== '實體')
        return {
          id: row[0].trim(),
          name: row[1]?.trim() || '未命名帳戶',
          kind: isVirtual ? 'virtual' : 'physical',
          legacyParentId:
            row[8]?.trim() ||
            (kindCell !== '虛擬' && kindCell !== '實體' ? kindCell : ''),
          type: parseTypeMarker(row[3]),
          initialBalance: isVirtual ? 0 : parseSheetNumber(isNineCol ? row[5] : row[4]) || 0,
          currency: isVirtual ? '' : (isNineCol ? row[6] : row[5])?.trim() || 'TWD',
          isArchived: String(isNineCol ? row[7] : row[6]).toUpperCase() === 'TRUE',
          note: (isNineCol ? row[8] : row[7]) || '',
          sortOrder: row[9] !== undefined && row[9] !== '' ? Number(row[9]) : undefined,
        }
      }

      const hasPolarityCol = isTypeMarker(row[2])
      const rawLegacyType = hasPolarityCol ? row[3] : row[2]
      const type: AccountType = hasPolarityCol
        ? parseTypeMarker(row[2])
        : rawLegacyType === 'credit'
          ? 'liability'
          : 'asset'

      return {
        id: row[0].trim(),
        name: row[1]?.trim() || '未命名帳戶',
        kind: 'physical',
        legacyParentId: '',
        type,
        initialBalance: parseSheetNumber(hasPolarityCol ? row[4] : row[3]) || 0,
        currency: (hasPolarityCol ? row[5] : row[4])?.trim() || 'TWD',
        isArchived: String(hasPolarityCol ? row[6] : row[5]).toUpperCase() === 'TRUE',
        note: (hasPolarityCol ? row[7] : row[6]) || '',
      }
    })
}

export async function fetchAccountsFromSheet(
  accessToken: string,
  spreadsheetId: string,
  accountsSheetName: string,
): Promise<Account[]> {
  await ensureSheetTabExists(accessToken, spreadsheetId, accountsSheetName)
  return parseAccounts(await getValues(accessToken, spreadsheetId, `${accountsSheetName}!A2:J`))
}

function transactionToRow(tx: Transaction): Array<string | number> {
  const isTransfer = tx.type === 'transfer'
  return [
    tx.id,
    tx.date,
    tx.type === 'expense' ? '支出' : tx.type === 'income' ? '收入' : '轉帳',
    tx.category,
    tx.amount,
    tx.accountId,
    tx.toAccountId || '',
    tx.note,
    tx.createdAt,
    tx.relatedId || '',
    tx.currency || '',
    isTransfer ? tx.toCurrency || '' : '',
    isTransfer ? tx.exchangeRate ?? 1 : '',
    isTransfer ? txToAmount(tx) : '',
    tx.virtualAccountId || '',
    isTransfer ? tx.toVirtualAccountId || '' : '',
  ]
}

export async function appendTransactionsToSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  transactions: Transaction[],
): Promise<void> {
  if (transactions.length === 0) return

  // 冪等：append 前查遠端既有 ID，已存在的不重複寫入（回應遺失重試不雙計）
  const existingIds = new Set((await getValues(accessToken, spreadsheetId, `${sheetName}!A2:A`)).map((r) => r[0]))
  const fresh = transactions.filter((t) => !existingIds.has(t.id))
  if (fresh.length === 0) return

  const range = `${sheetName}!A:P`
  const values = fresh.map(transactionToRow)

  const res = await googleFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        range,
        majorDimension: 'ROWS',
        values,
      }),
    },
  )

  await parseGoogleResponse(res)
}

/**
 * 批次更新交易：ID 欄只讀一次、values:batchUpdate 一次寫入。
 * 回傳與 txs 等長的 boolean 陣列（false = 遠端找不到該 ID）。
 */
export async function updateTransactionsInSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  txs: Transaction[],
): Promise<boolean[]> {
  if (txs.length === 0) return []
  const rows = await getValues(accessToken, spreadsheetId, `${sheetName}!A2:A`)
  const rowById = new Map<string, number>()
  rows.forEach((r, i) => {
    if (r[0] && !rowById.has(r[0])) rowById.set(r[0], i + 2)
  })
  const results = txs.map((tx) => rowById.has(tx.id))
  const updates = txs
    .filter((tx) => rowById.has(tx.id))
    .map((tx) => ({
      range: `${sheetName}!A${rowById.get(tx.id)}:P${rowById.get(tx.id)}`,
      majorDimension: 'ROWS',
      values: [transactionToRow(tx)],
    }))
  if (updates.length > 0) {
    await parseGoogleResponse(
      await googleFetch(
        `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ valueInputOption: 'RAW', data: updates }),
        },
      ),
    )
  }
  return results
}

export async function updateTransactionInSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  tx: Transaction,
): Promise<boolean> {
  const [ok] = await updateTransactionsInSheet(accessToken, spreadsheetId, sheetName, [tx])
  return ok
}

/** 依 ID 刪除試算表中的交易列（可一次刪多筆，例如轉帳連同手續費） */
export async function deleteTransactionsFromSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  txIds: string[],
): Promise<number> {
  if (txIds.length === 0) return 0
  const rows = await getValues(accessToken, spreadsheetId, `${sheetName}!A2:A`)
  const rowNumbers = rows
    .map((r, i) => (txIds.includes(r[0]) ? i + 2 : -1))
    .filter((n) => n > 0)
    .sort((a, b) => b - a)
  if (rowNumbers.length === 0) return 0

  const metaRes = await googleFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}?fields=sheets(properties(title,sheetId))`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  )
  const meta = await parseGoogleResponse<{
    sheets?: Array<{ properties?: { title?: string; sheetId?: number } }>
  }>(metaRes)
  const sheetId = meta.sheets?.find((sh) => sh.properties?.title === sheetName)?.properties
    ?.sheetId
  if (sheetId === undefined) throw new Error(`找不到分頁「${sheetName}」`)

  await parseGoogleResponse(
    await googleFetch(`${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requests: rowNumbers.map((rowNumber) => ({
          deleteDimension: {
            range: {
              sheetId,
              dimension: 'ROWS',
              startIndex: rowNumber - 1,
              endIndex: rowNumber,
            },
          },
        })),
      }),
    }),
  )
  return rowNumbers.length
}

function parseTransactions(rows: string[][]): Transaction[] {

  return rows
    .filter((row) => row.length >= 5)
    .map((row): Transaction => {
      const rawType = row[2] ?? ''
      const type: TransactionType =
        rawType === '收入' || rawType === 'income'
          ? 'income'
          : rawType === '轉帳' || rawType === 'transfer'
            ? 'transfer'
            : 'expense'
      const hasNineOrMoreCols = row.length >= 9
      return {
        id: row[0] || '',
        date: parseSheetDate(row[1]),
        type,
        category: row[3] || '其他',
        amount: parseSheetNumber(row[4]) || 0,
        accountId: row[5] || '',
        toAccountId: hasNineOrMoreCols ? row[6] || '' : '',
        note: hasNineOrMoreCols ? row[7] || '' : row[6] || '',
        createdAt: parseSheetDateTime(hasNineOrMoreCols ? row[8] : row[7]),
        relatedId: row[9] || '',
        synced: true,
        syncState: 'synced',
        virtualAccountId: row[14]?.trim() || '',
        toVirtualAccountId: row[15]?.trim() || '',
        currency: row[10]?.trim() || '',
        toCurrency: row[11]?.trim() || '',
        exchangeRate:
          parseSheetNumber(row[12]) > 0 ? parseSheetNumber(row[12]) : undefined,
        toAmount:
          row[13] !== undefined && row[13] !== '' && Number.isFinite(parseSheetNumber(row[13]))
            ? parseSheetNumber(row[13])
            : undefined,
      }
    })
}

export async function fetchTransactionsFromSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
): Promise<Transaction[]> {
  return parseTransactions(await getValues(accessToken, spreadsheetId, `${sheetName}!A2:P`))
}

export async function syncCategoriesToSheet(
  accessToken: string,
  spreadsheetId: string,
  categoriesSheetName: string,
  categories: CategoryItem[],
): Promise<void> {
  await ensureSheetTabExists(accessToken, spreadsheetId, categoriesSheetName)

  const rows = [
    CATEGORY_HEADERS,
    ...categories.map((cat) => [
      cat.id,
      cat.name,
      cat.parentId || '',
      cat.txType === 'income' ? '收入' : cat.txType === 'transfer' ? '轉帳' : '支出',
      cat.isArchived ? 'TRUE' : 'FALSE',
      cat.sortOrder,
    ]),
  ]

  await writeWholeSheet(accessToken, spreadsheetId, categoriesSheetName, rows, CATEGORY_HEADERS.length)
}

function parseCategories(rows: string[][]): CategoryItem[] {
  if (rows.length === 0) return []

  const isTxTypeMarker = (val?: string) =>
    val === '支出' ||
    val === '收入' ||
    val === '轉帳' ||
    val === 'expense' ||
    val === 'income' ||
    val === 'transfer'

  return rows
    .filter((row) => row.length >= 2 && row[0]?.trim() && row[1]?.trim())
    .map((row, idx): CategoryItem => {
      const hasParentCol = isTxTypeMarker(row[3])
      const rawType = (hasParentCol ? row[3] : row[2]) ?? ''
      const txType: TransactionType =
        rawType === '收入' || rawType === 'income'
          ? 'income'
          : rawType === '轉帳' || rawType === 'transfer'
            ? 'transfer'
            : 'expense'
      return {
        id: row[0].trim(),
        name: row[1].trim(),
        parentId: hasParentCol ? row[2]?.trim() || '' : '',
        txType,
        isArchived: String(hasParentCol ? row[4] : row[3]).toUpperCase() === 'TRUE',
        sortOrder: Number(hasParentCol ? row[5] : row[4]) || idx + 1,
      }
    })
}

export async function fetchCategoriesFromSheet(
  accessToken: string,
  spreadsheetId: string,
  categoriesSheetName: string,
): Promise<CategoryItem[]> {
  await ensureSheetTabExists(accessToken, spreadsheetId, categoriesSheetName)
  return parseCategories(await getValues(accessToken, spreadsheetId, `${categoriesSheetName}!A2:F`))
}

export async function renameCategoryInTransactionsSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  txType: TransactionType,
  oldName: string,
  newName: string,
): Promise<number> {
  const rows = await getValues(accessToken, spreadsheetId, `${sheetName}!C2:D`)

  const matchesType = (rawType: string | undefined): boolean => {
    if (txType === 'income') return rawType === '收入' || rawType === 'income'
    if (txType === 'transfer') return rawType === '轉帳' || rawType === 'transfer'
    return rawType === '支出' || rawType === 'expense'
  }

  const updates: Array<{ range: string; values: [[string]] }> = []
  rows.forEach((row, index) => {
    if (matchesType(row[0]) && row[1] === oldName) {
      const sheetRowNumber = index + 2
      updates.push({
        range: `${sheetName}!D${sheetRowNumber}`,
        values: [[newName]],
      })
    }
  })

  if (updates.length === 0) return 0

  await parseGoogleResponse(
    await googleFetch(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: updates,
        }),
      },
    ),
  )

  return updates.length
}

export async function syncRecurringToSheet(
  accessToken: string,
  spreadsheetId: string,
  recurringSheetName: string,
  rules: RecurringRule[],
): Promise<void> {
  await ensureSheetTabExists(accessToken, spreadsheetId, recurringSheetName)

  const rows = [
    RECURRING_HEADERS,
    ...rules.map((rule) => [
      rule.id,
      rule.txType === 'income' ? '收入' : rule.txType === 'transfer' ? '轉帳' : '支出',
      rule.txType === 'transfer' ? '轉帳' : rule.category,
      rule.amount,
      rule.accountId,
      rule.toAccountId || '',
      rule.dayOfMonth ?? '',
      rule.note || '',
      rule.lastPostedMonth || '',
      rule.isActive ? 'TRUE' : 'FALSE',
      rule.txType === 'transfer' ? rule.exchangeRate ?? 1 : '',
      rule.virtualAccountId || '',
      rule.txType === 'transfer' ? rule.toVirtualAccountId || '' : '',
      rule.txType === 'transfer' && rule.fee && rule.fee > 0 ? rule.fee : '',
    ]),
  ]

  await writeWholeSheet(accessToken, spreadsheetId, recurringSheetName, rows, RECURRING_HEADERS.length)
}


function parseRecurring(rows: string[][]): RecurringRule[] {
  if (rows.length === 0) return []

  return rows
    .filter((row) => row.length >= 4 && row[0]?.trim())
    .map((row): RecurringRule => {
      const rawType = row[1] ?? ''
      const txType: TransactionType =
        rawType === '收入' || rawType === 'income'
          ? 'income'
          : rawType === '轉帳' || rawType === 'transfer'
            ? 'transfer'
            : 'expense'
      const rawDay = row[6]?.trim()
      const parsedDayNum = rawDay ? Math.floor(Number(rawDay)) : NaN
      const parsedDay =
        Number.isFinite(parsedDayNum) && parsedDayNum >= 1 && parsedDayNum <= 31
          ? parsedDayNum
          : null
      return {
        id: row[0].trim(),
        txType,
        category: row[2]?.trim() || (txType === 'transfer' ? '轉帳' : '其他'),
        amount: parseSheetNumber(row[3]) || 0,
        accountId: row[4]?.trim() || '',
        toAccountId: row[5]?.trim() || '',
        dayOfMonth: parsedDay,
        note: row[7] || '',
        lastPostedMonth: normalizeLastPostedMonth(row[8]),
        isActive: String(row[9] ?? 'TRUE').toUpperCase() !== 'FALSE',
        exchangeRate:
          parseSheetNumber(row[10]) > 0 ? parseSheetNumber(row[10]) : undefined,
        virtualAccountId: row[11]?.trim() || '',
        toVirtualAccountId: row[12]?.trim() || '',
        fee: parseSheetNumber(row[13]) > 0 ? parseSheetNumber(row[13]) : undefined,
      }
    })
}

export async function fetchRecurringFromSheet(
  accessToken: string,
  spreadsheetId: string,
  recurringSheetName: string,
): Promise<RecurringRule[]> {
  const recurringTabCreated = await ensureSheetTabExistsInternal(
    accessToken,
    spreadsheetId,
    recurringSheetName,
  )
  if (recurringTabCreated) {
    await writeHeaderRow(accessToken, spreadsheetId, recurringSheetName, RECURRING_HEADERS)
    ensuredTabsCache.set(`${spreadsheetId}::${recurringSheetName}`, Promise.resolve(false))
  }
  return parseRecurring(await getValues(accessToken, spreadsheetId, `${recurringSheetName}!A2:N`))
}

/**
 * 把帳戶餘額與分類總額彙總寫到 Summary 分頁（項目 11）。
 * 這張表是唯讀彙總，隨交易/帳戶/分類變動更新，方便直接在試算表查總額。
 */
export async function syncSummaryToSheet(
  accessToken: string,
  spreadsheetId: string,
  summarySheetName: string,
  accounts: Account[],
  aggregates: Aggregates,
  transactions: Transaction[] = [],
): Promise<void> {
  await ensureSheetTabExists(accessToken, spreadsheetId, summarySheetName)

  const now = formatTaipeiDateTime(new Date())
  const rows: Array<Array<string | number>> = [
    ['SyncPenny 彙總表', '更新時間', now],
    [],
    ['幣別彙總', '幣別', '資產', '負債', '淨資產'],
    ...aggregates.byCurrency.map((c) => ['', c.currency, c.assets, c.liabilities, c.netWorth]),
    [],
    ['帳戶餘額', '帳戶ID', '帳戶名稱', '帳戶類別', '類型', '幣別', '餘額', '封存'],
    ...accounts.map((acc) => [
      '',
      acc.id,
      acc.name,
      acc.kind === 'virtual' ? '虛擬' : '實體',
      acc.type === 'liability' ? '負債' : '資產',
      acc.kind === 'virtual' ? '依交易實體帳戶' : acc.currency || 'TWD',
      (acc.type === 'liability' ? -1 : 1) * (aggregates.accountBalances.get(acc.id) ?? 0),
      acc.isArchived ? 'TRUE' : 'FALSE',
    ]),
    [],
    ['虛擬帳戶總額（跨實體，依交易標籤）', '虛擬帳戶ID', '虛擬帳戶', '幣別', '餘額', '筆數'],
    ...(() => {
      const totals = new Map<string, { name: string; currency: string; balance: number; count: number }>()
      for (const pair of aggregates.pairTotals) {
        if (!pair.virtualId) continue
        const key = `${pair.virtualId}::${pair.currency}`
        const entry = totals.get(key) || {
          name: accounts.find((a) => a.id === pair.virtualId)?.name || pair.virtualId,
          currency: pair.currency,
          balance: 0,
          count: 0,
        }
        entry.balance +=
          (accounts.find((a) => a.id === pair.virtualId)?.type === 'liability' ? -1 : 1) *
          pair.balance
        entry.count += pair.count
        totals.set(key, entry)
      }
      return Array.from(totals.entries()).map(([key, t]) => [
        '',
        key.split('::')[0],
        t.name,
        t.currency,
        t.balance,
        t.count,
      ])
    })(),
    [],
    ['實體×虛擬分配（依交易標籤）', '實體帳戶ID', '實體帳戶', '虛擬帳戶ID', '虛擬帳戶', '幣別', '餘額', '筆數'],
    ...aggregates.pairTotals.map((pair) => [
      '',
      pair.physicalId,
      accounts.find((a) => a.id === pair.physicalId)?.name || pair.physicalId,
      pair.virtualId,
      pair.virtualId
        ? accounts.find((a) => a.id === pair.virtualId)?.name || pair.virtualId
        : '無（未分配）',
      pair.currency,
      pair.balance,
      pair.count,
    ]),
    [],
    ['分類總額', '類型', '分類', '幣別', '總額', '筆數'],
    ...aggregates.categoryTotals.map((c) => [
      '',
      c.txType === 'income' ? '收入' : '支出',
      c.category,
      c.currency,
      c.total,
      c.count,
    ]),
    [],
    // 月/年度結餘登錄：供試算表查閱與未來分年度封存依據（分析頁仍以交易現算為準）
    ['月度結餘', '年月', '幣別', '收入', '支出', '結餘', '筆數'],
    ...periodBalances(transactions, accounts, 'month').map((b) => [
      '',
      b.period,
      b.currency,
      b.income,
      b.expense,
      b.balance,
      b.count,
    ]),
    [],
    ['年度結餘', '年度', '幣別', '收入', '支出', '結餘', '筆數'],
    ...periodBalances(transactions, accounts, 'year').map((b) => [
      '',
      b.period,
      b.currency,
      b.income,
      b.expense,
      b.balance,
      b.count,
    ]),
  ]

  await writeWholeSheet(accessToken, spreadsheetId, summarySheetName, rows, 8)
}


function cloudInvoiceToRow(inv: CloudInvoice): Array<string | number> {
  return [
    inv.invoiceNumber, inv.date, inv.time, inv.period, inv.categoryId, inv.category,
    inv.amount, inv.currency, inv.sellerTaxId, inv.sellerName, inv.sellerCategory,
    inv.items, inv.prizeStatus, inv.prizeAmount, inv.posted ? '已入帳' : '未入帳',
    inv.postedTxId, inv.accountId, inv.virtualAccountId, inv.note, inv.fetchedAt,
  ]
}

function parseCloudInvoices(rows: string[][]): CloudInvoice[] {
  return rows
    .filter((row) => row[0])
    .map((row): CloudInvoice => ({
      invoiceNumber: row[0] || '',
      date: parseSheetDate(row[1]),
      time: row[2] || '',
      period: row[3] || '',
      categoryId: row[4] || 'CAT-EXP-8DXL-64',
      category: row[5] || '載具匯入',
      amount: parseSheetNumber(row[6]) || 0,
      currency: row[7] || 'TWD',
      sellerTaxId: row[8] || '',
      sellerName: row[9] || '',
      sellerCategory: row[10] || '',
      items: row[11] || '',
      prizeStatus: row[12] || '',
      prizeAmount: parseSheetNumber(row[13]) || 0,
      posted: row[14] === '已入帳',
      postedTxId: row[15] || '',
      accountId: row[16] || '',
      virtualAccountId: row[17] || '',
      note: row[18] || '',
      fetchedAt: parseSheetDateTime(row[19]),
    }))
}

export async function fetchCloudInvoicesFromSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
): Promise<CloudInvoice[]> {
  await ensureSheetTabExists(accessToken, spreadsheetId, sheetName)
  return parseCloudInvoices(await getValues(accessToken, spreadsheetId, `${sheetName}!A2:T`))
}

export async function updateCloudInvoiceInSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  inv: CloudInvoice,
): Promise<boolean> {
  const idRows = await getValues(accessToken, spreadsheetId, `${sheetName}!A2:A`)
  const rowIndex = idRows.findIndex((r) => r[0] === inv.invoiceNumber)
  if (rowIndex === -1) return false
  const rowNumber = rowIndex + 2
  const updateRange = `${sheetName}!A${rowNumber}:T${rowNumber}`
  await parseGoogleResponse(
    await googleFetch(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(updateRange)}?valueInputOption=RAW`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ range: updateRange, majorDimension: 'ROWS', values: [cloudInvoiceToRow(inv)] }),
      },
    ),
  )
  return true
}

export const APP_CONFIG_TAB = 'AppConfig'
export const APP_CONFIG_HEADERS = ['設定鍵', '設定值']

/**
 * 讀取 AppConfig 分頁的鍵值設定。
 * 讀取失敗（配額/網路/分頁不存在）直接拋錯，不回空物件——
 * 避免呼叫端把失敗當「沒有設定」而整表覆寫清掉其他鍵。
 * 分頁存在但無資料列時回傳 {}。
 */
export async function fetchAppConfigFromSheet(
  accessToken: string,
  spreadsheetId: string,
): Promise<Record<string, string>> {
  return parseAppConfigRows(
    await getValues(accessToken, spreadsheetId, `${APP_CONFIG_TAB}!A2:B100`),
  )
}

function parseAppConfigRows(rows: string[][]): Record<string, string> {
  const result: Record<string, string> = {}
  for (const row of rows) {
    if (row[0]) result[row[0]] = row[1] || ''
  }
  return result
}

/** 將鍵值設定合併寫入 AppConfig 分頁（保留既有其他鍵）。 */
export async function syncAppConfigToSheet(
  accessToken: string,
  spreadsheetId: string,
  entries: Record<string, string>,
): Promise<void> {
  await ensureSheetTabExists(accessToken, spreadsheetId, APP_CONFIG_TAB)
  const existing = await fetchAppConfigFromSheet(accessToken, spreadsheetId)
  const merged = { ...existing, ...entries }
  const rows = Object.entries(merged).map(([key, value]) => [key, value])
  await writeWholeSheet(accessToken, spreadsheetId, APP_CONFIG_TAB, [APP_CONFIG_HEADERS, ...rows], 2)
}

export interface SheetTabNames {
  sheetName: string
  accountsSheetName: string
  categoriesSheetName: string
  recurringSheetName: string
  summarySheetName: string
  cloudInvoicesSheetName: string
}

export interface PulledSheetData {
  transactions: Transaction[]
  accounts: Account[]
  categories: CategoryItem[]
  recurring: RecurringRule[]
  summaryRows: string[][]
  cloudInvoices: CloudInvoice[]
  appConfig: Record<string, string>
}

/**
 * pull 專用：先確保七個分頁存在（session 快取、缺頁一次補齊），
 * 再以單一 values:batchGet 讀回全部範圍，解析結果與個別 fetch 相同。
 * 任一請求失敗整體拋錯（不回部分資料），呼叫端不做 merge。
 */
export async function fetchAllSheetData(
  accessToken: string,
  spreadsheetId: string,
  names: SheetTabNames,
): Promise<PulledSheetData> {
  const created = await ensureSheetTabsExist(accessToken, spreadsheetId, [
    names.sheetName,
    names.accountsSheetName,
    names.categoriesSheetName,
    names.recurringSheetName,
    names.summarySheetName,
    names.cloudInvoicesSheetName,
    APP_CONFIG_TAB,
  ])
  if (created.has(names.recurringSheetName)) {
    await writeHeaderRow(accessToken, spreadsheetId, names.recurringSheetName, RECURRING_HEADERS)
  }
  const [txRows, accountRows, categoryRows, recurringRows, summaryRows, invoiceRows, appConfigRows] =
    await batchGetValues(accessToken, spreadsheetId, [
      `${names.sheetName}!A2:P`,
      `${names.accountsSheetName}!A2:J`,
      `${names.categoriesSheetName}!A2:F`,
      `${names.recurringSheetName}!A2:N`,
      `${names.summarySheetName}!A1:H`,
      `${names.cloudInvoicesSheetName}!A2:T`,
      `${APP_CONFIG_TAB}!A2:B100`,
    ])
  return {
    transactions: parseTransactions(txRows),
    accounts: parseAccounts(accountRows),
    categories: parseCategories(categoryRows),
    recurring: parseRecurring(recurringRows),
    summaryRows,
    cloudInvoices: parseCloudInvoices(invoiceRows),
    appConfig: parseAppConfigRows(appConfigRows),
  }
}


// ── 家庭通知帳目（共享試算表） ──────────────────────────────
export const FAMILY_MEMBERS_TAB = 'FamilyMembers'
export const FAMILY_REQUESTS_TAB = 'FamilyRequests'
export const FAMILY_MEMBER_HEADERS = ['成員ID', '暱稱', '加入時間', '啟用', '帳本試算表ID']
export const FAMILY_REQUEST_HEADERS = [
  '通知ID', '發出人ID', '發出人', '接收人ID', '接收人', '日期', '類型', '金額',
  '幣別', '備註', '狀態', '發出時間', '處理時間', '入帳交易ID', '更新時間', '來源交易ID',
]

/** 確保家庭共享表的兩個分頁與表頭存在 */
export async function ensureFamilyTabs(accessToken: string, spreadsheetId: string): Promise<void> {
  await ensureSheetTabsExist(accessToken, spreadsheetId, [
    FAMILY_MEMBERS_TAB,
    FAMILY_REQUESTS_TAB,
  ])
  // 表頭每次確保（舊表補上帳本試算表ID欄），只寫第一列不動資料
  await writeHeaderRow(accessToken, spreadsheetId, FAMILY_MEMBERS_TAB, FAMILY_MEMBER_HEADERS)
  await writeHeaderRow(accessToken, spreadsheetId, FAMILY_REQUESTS_TAB, FAMILY_REQUEST_HEADERS)
}

/** 建立家庭共享試算表（由建立者 App 建立，之後分享編輯權限給家人） */
export async function createFamilySpreadsheet(
  accessToken: string,
  title = 'SyncPenny 家庭通知',
): Promise<{ spreadsheetId: string; spreadsheetTitle: string }> {
  const res = await googleFetch(SHEETS_API_BASE, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      properties: { title },
      sheets: [
        { properties: { title: FAMILY_MEMBERS_TAB } },
        { properties: { title: FAMILY_REQUESTS_TAB } },
      ],
    }),
  })
  const created = await parseGoogleResponse<{ spreadsheetId: string; properties?: { title?: string } }>(res)
  await writeHeaderRow(accessToken, created.spreadsheetId, FAMILY_MEMBERS_TAB, FAMILY_MEMBER_HEADERS)
  await writeHeaderRow(accessToken, created.spreadsheetId, FAMILY_REQUESTS_TAB, FAMILY_REQUEST_HEADERS)
  return { spreadsheetId: created.spreadsheetId, spreadsheetTitle: created.properties?.title || title }
}

/**
 * 檢查目前帳號對該檔案的權限：必須有編輯權限（canEdit）才可使用家庭通知。
 * 透過 Drive API capabilities 判斷；查不到或無編輯權限回傳 canEdit=false。
 */
export async function checkSpreadsheetEditAccess(
  accessToken: string,
  spreadsheetId: string,
): Promise<{ title: string; canEdit: boolean }> {
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(spreadsheetId)}?fields=name,capabilities(canEdit)`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  )
  if (res.status === 404 || res.status === 403) return { title: '', canEdit: false }
  const data = await parseGoogleResponse<{
    name?: string
    capabilities?: { canEdit?: boolean }
  }>(res)
  return { title: data.name || '', canEdit: data.capabilities?.canEdit === true }
}

function parseFamilyMembers(rows: string[][]): FamilyMember[] {
  return rows
    .filter((row) => row[0]?.trim())
    .map((row): FamilyMember => ({
      memberId: row[0].trim(),
      displayName: row[1]?.trim() || '',
      joinedAt: parseSheetDateTime(row[2]),
      isActive: String(row[3] ?? 'TRUE').toUpperCase() !== 'FALSE',
      ledgerSpreadsheetId: row[4]?.trim() || '',
    }))
}

const FAMILY_STATUSES: FamilyRequestStatus[] = [
  'pending', 'processing', 'accepted', 'rejected', 'cancelled',
]

function parseFamilyRequests(rows: string[][]): FamilyRequest[] {
  return rows
    .filter((row) => row[0]?.trim())
    .map((row): FamilyRequest => ({
      requestId: row[0].trim(),
      senderId: row[1]?.trim() || '',
      senderName: row[2] || '',
      recipientId: row[3]?.trim() || '',
      recipientName: row[4] || '',
      date: parseSheetDate(row[5]),
      type: row[6] === '收入' || row[6] === 'income' ? 'income' : 'expense',
      amount: parseSheetNumber(row[7]) || 0,
      currency: row[8]?.trim() || 'TWD',
      note: row[9] || '',
      status: FAMILY_STATUSES.includes(row[10]?.trim() as FamilyRequestStatus)
        ? (row[10].trim() as FamilyRequestStatus)
        : 'pending',
      createdAt: parseSheetDateTime(row[11]),
      handledAt: parseSheetDateTime(row[12]),
      acceptedTxId: row[13]?.trim() || '',
      updatedAt: parseSheetDateTime(row[14]),
      sourceTxId: row[15]?.trim() || '',
    }))
}

function familyRequestToRow(req: FamilyRequest): Array<string | number> {
  return [
    req.requestId, req.senderId, req.senderName, req.recipientId, req.recipientName,
    req.date, req.type === 'income' ? '收入' : '支出', req.amount, req.currency,
    req.note, req.status, req.createdAt, req.handledAt, req.acceptedTxId, req.updatedAt,
    req.sourceTxId,
  ]
}

export async function fetchFamilyData(
  accessToken: string,
  spreadsheetId: string,
): Promise<{ members: FamilyMember[]; requests: FamilyRequest[] }> {
  await ensureFamilyTabs(accessToken, spreadsheetId)
  const [memberRows, requestRows] = await batchGetValues(accessToken, spreadsheetId, [
    `${FAMILY_MEMBERS_TAB}!A2:E`,
    `${FAMILY_REQUESTS_TAB}!A2:P`,
  ])
  return { members: parseFamilyMembers(memberRows), requests: parseFamilyRequests(requestRows) }
}

async function appendRows(
  accessToken: string,
  spreadsheetId: string,
  tabName: string,
  lastCol: string,
  values: Array<Array<string | number>>,
): Promise<void> {
  const range = `${tabName}!A:${lastCol}`
  await parseGoogleResponse(
    await googleFetch(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ range, majorDimension: 'ROWS', values }),
      },
    ),
  )
}

export async function appendFamilyMember(
  accessToken: string,
  spreadsheetId: string,
  member: FamilyMember,
): Promise<void> {
  await appendRows(accessToken, spreadsheetId, FAMILY_MEMBERS_TAB, 'E', [[
    member.memberId, member.displayName, member.joinedAt,
    member.isActive ? 'TRUE' : 'FALSE', member.ledgerSpreadsheetId,
  ]])
}

export async function appendFamilyRequest(
  accessToken: string,
  spreadsheetId: string,
  req: FamilyRequest,
): Promise<void> {
  // 冪等：同 requestId 已存在不重複寫入
  const ids = await getValues(accessToken, spreadsheetId, `${FAMILY_REQUESTS_TAB}!A2:A`)
  if (ids.some((r) => r[0] === req.requestId)) return
  await appendRows(accessToken, spreadsheetId, FAMILY_REQUESTS_TAB, 'P', [familyRequestToRow(req)])
}

/** 即時重讀單筆通知（競態檢查用），找不到回 null */
export async function fetchFamilyRequest(
  accessToken: string,
  spreadsheetId: string,
  requestId: string,
): Promise<FamilyRequest | null> {
  const rows = await getValues(accessToken, spreadsheetId, `${FAMILY_REQUESTS_TAB}!A2:P`)
  return parseFamilyRequests(rows).find((r) => r.requestId === requestId) ?? null
}

/** 更新單筆通知整列；找不到回 false */
export async function updateFamilyRequest(
  accessToken: string,
  spreadsheetId: string,
  req: FamilyRequest,
): Promise<boolean> {
  const idRows = await getValues(accessToken, spreadsheetId, `${FAMILY_REQUESTS_TAB}!A2:A`)
  const idx = idRows.findIndex((r) => r[0] === req.requestId)
  if (idx === -1) return false
  const rowNumber = idx + 2
  const range = `${FAMILY_REQUESTS_TAB}!A${rowNumber}:P${rowNumber}`
  await parseGoogleResponse(
    await googleFetch(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ range, majorDimension: 'ROWS', values: [familyRequestToRow(req)] }),
      },
    ),
  )
  return true
}

/** 批次刪除通知列（500 天清理）：以 deleteDimension 一次刪除，列號由大到小避免位移 */
export async function deleteFamilyRequests(
  accessToken: string,
  spreadsheetId: string,
  requestIds: string[],
): Promise<void> {
  if (requestIds.length === 0) return
  const metaRes = await googleFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title)`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  )
  const meta = await parseGoogleResponse<{
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>
  }>(metaRes)
  const sheetId = meta.sheets?.find((sh) => sh.properties?.title === FAMILY_REQUESTS_TAB)
    ?.properties?.sheetId
  if (sheetId === undefined) return
  const idRows = await getValues(accessToken, spreadsheetId, `${FAMILY_REQUESTS_TAB}!A2:A`)
  const target = new Set(requestIds)
  const rowIndexes = idRows
    .map((r, i) => (target.has(r[0]) ? i + 1 : -1)) // 0-based，含表頭偏移
    .filter((i) => i >= 0)
    .sort((a, b) => b - a)
  if (rowIndexes.length === 0) return
  await parseGoogleResponse(
    await googleFetch(`${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: rowIndexes.map((startIndex) => ({
          deleteDimension: {
            range: { sheetId, dimension: 'ROWS', startIndex, endIndex: startIndex + 1 },
          },
        })),
      }),
    }),
  )
}


/** 更新成員整列（改暱稱、補綁帳本 ID 用）；找不到回 false */
export async function updateFamilyMember(
  accessToken: string,
  spreadsheetId: string,
  member: FamilyMember,
): Promise<boolean> {
  const idRows = await getValues(accessToken, spreadsheetId, `${FAMILY_MEMBERS_TAB}!A2:A`)
  const idx = idRows.findIndex((r) => r[0] === member.memberId)
  if (idx === -1) return false
  const rowNumber = idx + 2
  const range = `${FAMILY_MEMBERS_TAB}!A${rowNumber}:E${rowNumber}`
  await parseGoogleResponse(
    await googleFetch(
      `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          range,
          majorDimension: 'ROWS',
          values: [[
            member.memberId, member.displayName, member.joinedAt,
            member.isActive ? 'TRUE' : 'FALSE', member.ledgerSpreadsheetId,
          ]],
        }),
      },
    ),
  )
  return true
}
