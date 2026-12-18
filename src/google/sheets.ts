import type { Transaction, TransactionType } from '../types'

const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets'
const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files'

export const SHEET_HEADERS = [
  'ID',
  '日期',
  '類型',
  '分類',
  '金額',
  '付款方式',
  '備註',
  '建立時間',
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

  const res = await fetch(url, {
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
  sheetName = 'Transactions',
): Promise<{
  spreadsheetId: string
  spreadsheetTitle: string
  sheetName: string
  created: boolean
}> {
  const existing = await findExistingSyncPennySpreadsheet(accessToken, title)
  if (existing) {
    return {
      spreadsheetId: existing.spreadsheetId,
      spreadsheetTitle: existing.spreadsheetTitle,
      sheetName,
      created: false,
    }
  }

  const created = await createSyncPennySpreadsheet(accessToken, title, sheetName)
  return { ...created, created: true }
}

export async function createSyncPennySpreadsheet(
  accessToken: string,
  title = 'SyncPenny 帳本',
  sheetName = 'Transactions',
): Promise<{ spreadsheetId: string; spreadsheetTitle: string; sheetName: string }> {
  const res = await fetch(SHEETS_API_BASE, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: { title },
      sheets: [{ properties: { title: sheetName } }],
    }),
  })

  const created = await parseGoogleResponse<{
    spreadsheetId: string
    properties?: { title?: string }
  }>(res)

  await writeHeaderRow(accessToken, created.spreadsheetId, sheetName)

  return {
    spreadsheetId: created.spreadsheetId,
    spreadsheetTitle: created.properties?.title || title,
    sheetName,
  }
}

export async function writeHeaderRow(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
): Promise<void> {
  const range = `${sheetName}!A1:H1`
  const res = await fetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        range,
        majorDimension: 'ROWS',
        values: [SHEET_HEADERS],
      }),
    },
  )

  await parseGoogleResponse(res)
}

export async function verifySpreadsheetAccess(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
): Promise<{ spreadsheetTitle: string }> {
  const res = await fetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties.title`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  )

  const meta = await parseGoogleResponse<{
    properties?: { title?: string }
    sheets?: Array<{ properties?: { title?: string } }>
  }>(res)

  const hasSheet = meta.sheets?.some((s) => s.properties?.title === sheetName)
  if (!hasSheet) {
    throw new Error(`找不到工作表「${sheetName}」，請確認工作表名稱是否正確`)
  }

  return {
    spreadsheetTitle: meta.properties?.title || 'Google 試算表',
  }
}

export async function appendTransactionsToSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
  transactions: Transaction[],
): Promise<void> {
  if (transactions.length === 0) return

  const range = `${sheetName}!A:H`
  const values = transactions.map((tx) => [
    tx.id,
    tx.date,
    tx.type === 'expense' ? '支出' : '收入',
    tx.category,
    tx.amount,
    tx.paymentMethod,
    tx.note,
    tx.createdAt,
  ])

  const res = await fetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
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

export async function fetchTransactionsFromSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetName: string,
): Promise<Transaction[]> {
  const range = `${sheetName}!A2:H`
  const res = await fetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  )

  const data = await parseGoogleResponse<{ values?: string[][] }>(res)
  const rows = data.values ?? []

  return rows
    .filter((row) => row.length >= 5)
    .map((row): Transaction => {
      const rawType = row[2] ?? ''
      const type: TransactionType = rawType === '收入' || rawType === 'income' ? 'income' : 'expense'
      return {
        id: row[0] || crypto.randomUUID(),
        date: row[1] || '',
        type,
        category: row[3] || '其他',
        amount: Number(row[4]) || 0,
        paymentMethod: row[5] || '現金',
        note: row[6] || '',
        createdAt: row[7] || '',
        synced: true,
      }
    })
}
