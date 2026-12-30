import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  batchGetValues,
  fetchAccountsFromSheet,
  fetchAppConfigFromSheet,
  fetchCategoriesFromSheet,
  fetchCloudInvoicesFromSheet,
  fetchRecurringFromSheet,
  fetchTransactionsFromSheet,
  formatTaipeiDateTime,
} from '../google/sheets'

/**
 * parse* 函式未 export，經公開 fetch* 函式 + mock 全域 fetch 測試解析行為。
 * mock 依 URL 路由：metadata 回分頁清單（ensure 通過、不新建），
 * values 回測試指定的 rows。spreadsheetId 每測唯一，避免 ensuredTabsCache 跨測污染。
 */
let sheetSeq = 0
let rowsByRange: Record<string, unknown[][]>
let errorStatus: number | null

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  sheetSeq += 1
  rowsByRange = {}
  errorStatus = null
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = decodeURIComponent(String(input))
      if (errorStatus) return jsonResponse({ error: { message: 'boom' } }, errorStatus)
      if (url.includes('fields=sheets.properties.title')) {
        const titles = ['Transactions', 'Accounts', 'Categories', 'Recurring', 'CloudInvoices', 'AppConfig']
        return jsonResponse({ sheets: titles.map((title) => ({ properties: { title } })) })
      }
      const range = Object.keys(rowsByRange).find((r) => url.includes(r))
      return jsonResponse({ values: range ? rowsByRange[range] : [] })
    }),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const sid = () => `sheet-${sheetSeq}`

describe('parseTransactions（經 fetchTransactionsFromSheet）', () => {
  it('正常支出/收入/轉帳列（16 欄、中文類型）', async () => {
    rowsByRange['Transactions!A2:P'] = [
      ['TX-1', '2026-12-01', '支出', '午餐', '120', 'cash', '', '備註', '2026-12-01 12:00:00', '', 'TWD', '', '', '', 'virt-a', ''],
      ['TX-2', '2026-12-02', 'income', '月薪', 50000, 'cash', '', '', '2026-12-02 09:00:00', '', 'TWD', '', '', '', '', ''],
      ['TX-3', '2026-12-03', '轉帳', '轉帳', '32000', 'cash', 'bank-usd', '', '2026-12-03 10:00:00', '', 'TWD', 'USD', '0.03125', '1000', '', 'virt-a'],
    ]
    const txs = await fetchTransactionsFromSheet('tok', sid(), 'Transactions')
    expect(txs).toHaveLength(3)
    expect(txs[0]).toMatchObject({
      id: 'TX-1', type: 'expense', category: '午餐', amount: 120,
      accountId: 'cash', virtualAccountId: 'virt-a', synced: true, syncState: 'synced',
    })
    expect(txs[1]).toMatchObject({ type: 'income', amount: 50000 })
    expect(txs[2]).toMatchObject({
      type: 'transfer', toAccountId: 'bank-usd', toCurrency: 'USD',
      exchangeRate: 0.03125, toAmount: 1000, toVirtualAccountId: 'virt-a',
    })
  })

  it('空分頁回空陣列；欄位不足 5 欄的列被濾掉', async () => {
    rowsByRange['Transactions!A2:P'] = []
    expect(await fetchTransactionsFromSheet('tok', sid(), 'Transactions')).toEqual([])

    rowsByRange['Transactions!A2:P'] = [['TX-x', '2026-01-01', '支出']]
    expect(await fetchTransactionsFromSheet('tok', sid(), 'Transactions')).toEqual([])
  })

  it('異常金額轉 0、未知類型當支出、分類空值補「其他」', async () => {
    rowsByRange['Transactions!A2:P'] = [
      ['TX-1', '2026-12-01', '???', '', 'abc', 'cash'],
      ['TX-2', '2026-12-01', '支出', '午餐', '1,000', 'cash'],
    ]
    const txs = await fetchTransactionsFromSheet('tok', sid(), 'Transactions')
    expect(txs[0]).toMatchObject({ type: 'expense', category: '其他', amount: 0 })
    // 千分位字串容忍解析
    expect(txs[1].amount).toBe(1000)
  })

  it('日期序列號換算 yyyy-MM-dd；一般日期字串原樣保留', async () => {
    rowsByRange['Transactions!A2:P'] = [
      // 46000 = 1899-12-30 + 46000 天 = 2025-12-09；createdAt 46023.5 = 2026-01-01 12:00:00
      ['TX-1', '46000', '支出', '午餐', '100', 'cash', '', '', '46023.5'],
      ['TX-2', '2026-12-01', '支出', '午餐', '100', 'cash', '', '', '2026-12-01 12:00:00'],
      ['TX-3', 46000, '支出', '午餐', '1,234.5', 'cash', 'bank', '', '', '', 'TWD', 'USD', '0.03125', '1,000'],
    ]
    const txs = await fetchTransactionsFromSheet('tok', sid(), 'Transactions')
    expect(txs[0].date).toBe('2025-12-09')
    expect(txs[0].createdAt).toBe('2026-01-01 12:00:00')
    expect(txs[1].date).toBe('2026-12-01')
    expect(txs[1].createdAt).toBe('2026-12-01 12:00:00')
    expect(txs[2].date).toBe('2025-12-09')
    expect(txs[2].amount).toBe(1234.5)
    expect(txs[2].toAmount).toBe(1000)
  })
})

describe('parseAccounts（經 fetchAccountsFromSheet）', () => {
  it('新格式實體/虛擬/封存，TRUE/FALSE 與布林儲存格皆可', async () => {
    rowsByRange['Accounts!A2:J'] = [
      ['cash', '現金', '實體', '資產', '1000', 'TWD', 'FALSE', '', '', '0'],
      ['card', '信用卡', '實體', '負債', 300, 'TWD', true, '備註', '', '1'],
      ['virt', '旅遊', '虛擬', '資產', '999', 'USD', 'TRUE', '', 'cash', '2'],
    ]
    const accounts = await fetchAccountsFromSheet('tok', sid(), 'Accounts')
    expect(accounts[0]).toMatchObject({
      id: 'cash', kind: 'physical', type: 'asset', initialBalance: 1000, isArchived: false, sortOrder: 0,
    })
    expect(accounts[1]).toMatchObject({ type: 'liability', initialBalance: 300, isArchived: true })
    // 虛擬帳戶起始金額強制 0、幣別清空
    expect(accounts[2]).toMatchObject({
      kind: 'virtual', initialBalance: 0, currency: '', isArchived: true, legacyParentId: 'cash',
    })
  })

  it('空分頁回空陣列；無 ID 列濾掉；異常起始金額轉 0', async () => {
    rowsByRange['Accounts!A2:J'] = []
    expect(await fetchAccountsFromSheet('tok', sid(), 'Accounts')).toEqual([])

    rowsByRange['Accounts!A2:J'] = [
      ['', '無ID', '實體', '資產', '100', 'TWD', 'FALSE'],
      ['cash', '現金', '實體', '資產', 'abc', 'TWD', 'FALSE'],
    ]
    const accounts = await fetchAccountsFromSheet('tok', sid(), 'Accounts')
    expect(accounts).toHaveLength(1)
    expect(accounts[0].initialBalance).toBe(0)
  })
})

describe('parseCategories（經 fetchCategoriesFromSheet）', () => {
  it('母子分類、封存布林、排序', async () => {
    rowsByRange['Categories!A2:F'] = [
      ['CAT-P', '餐飲', '', '支出', 'FALSE', '1'],
      ['CAT-C', '午餐', 'CAT-P', '支出', false, '2'],
      ['CAT-I', '月薪', '', '收入', 'TRUE', '1'],
    ]
    const cats = await fetchCategoriesFromSheet('tok', sid(), 'Categories')
    expect(cats[0]).toMatchObject({ id: 'CAT-P', parentId: '', txType: 'expense', isArchived: false })
    expect(cats[1]).toMatchObject({ id: 'CAT-C', parentId: 'CAT-P', isArchived: false, sortOrder: 2 })
    expect(cats[2]).toMatchObject({ txType: 'income', isArchived: true })
  })

  it('空分頁回空陣列；排序異常退回列序', async () => {
    rowsByRange['Categories!A2:F'] = []
    expect(await fetchCategoriesFromSheet('tok', sid(), 'Categories')).toEqual([])

    rowsByRange['Categories!A2:F'] = [['CAT-1', '餐飲', '', '支出', 'FALSE', 'abc']]
    const [cat] = await fetchCategoriesFromSheet('tok', sid(), 'Categories')
    expect(cat.sortOrder).toBe(1)
  })
})

describe('parseRecurring（經 fetchRecurringFromSheet）', () => {
  it('正常排程與手動觸發（每月日期空白 = null）', async () => {
    rowsByRange['Recurring!A2:N'] = [
      ['REC-1', '支出', '房租', '15000', 'cash', '', '1', '', '2026-11', 'TRUE', '', '', '', ''],
      ['REC-2', '轉帳', '轉帳', '1000', 'cash', 'bank', '', '', '', 'FALSE', '1', 'virt-a', 'virt-b', '15'],
    ]
    const rules = await fetchRecurringFromSheet('tok', sid(), 'Recurring')
    expect(rules[0]).toMatchObject({
      id: 'REC-1', txType: 'expense', amount: 15000, dayOfMonth: 1,
      lastPostedMonth: '2026-11', isActive: true,
    })
    expect(rules[1]).toMatchObject({
      txType: 'transfer', dayOfMonth: null, isActive: false,
      virtualAccountId: 'virt-a', toVirtualAccountId: 'virt-b', fee: 15,
    })
  })

  it('每月日期超界/異常一律 null；啟用欄空白視為啟用；空分頁回空陣列', async () => {
    rowsByRange['Recurring!A2:N'] = [
      ['REC-1', '支出', '房租', '100', 'cash', '', '32'],
      ['REC-2', '支出', '房租', '100', 'cash', '', '0'],
      ['REC-3', '支出', '房租', 'abc', 'cash', '', '15.9', '', '', ''],
    ]
    const rules = await fetchRecurringFromSheet('tok', sid(), 'Recurring')
    expect(rules[0].dayOfMonth).toBeNull()
    expect(rules[1].dayOfMonth).toBeNull()
    expect(rules[2]).toMatchObject({ dayOfMonth: 15, amount: 0, isActive: true })

    rowsByRange['Recurring!A2:N'] = []
    expect(await fetchRecurringFromSheet('tok', sid(), 'Recurring')).toEqual([])
  })
})

describe('parseCloudInvoices（經 fetchCloudInvoicesFromSheet）', () => {
  it('已入帳/未入帳、統編前導零保留、異常金額轉 0', async () => {
    rowsByRange['CloudInvoices!A2:T'] = [
      ['AB12345678', '2026-12-01', '12:00:00', '11512', 'CAT-X', '餐飲', '120', 'TWD', '00123456', '店家', '', '品項', '未中獎', '0', '已入帳', 'TX-1', 'cash', '', '品項。店家', '2026-12-02 00:00:00'],
      ['CD87654321', '2026-12-02', '13:00:00', '11512', '', '', 'abc', '', '', '店家2', '', '', '', 'xyz', '未入帳', '', '', '', '', ''],
      ['', '2026-12-03'],
    ]
    const invoices = await fetchCloudInvoicesFromSheet('tok', sid(), 'CloudInvoices')
    expect(invoices).toHaveLength(2)
    expect(invoices[0]).toMatchObject({
      invoiceNumber: 'AB12345678', amount: 120, sellerTaxId: '00123456',
      posted: true, postedTxId: 'TX-1',
    })
    expect(invoices[1]).toMatchObject({
      amount: 0, prizeAmount: 0, posted: false,
      categoryId: 'CAT-EXP-8DXL-64', category: '載具匯入', currency: 'TWD',
    })
  })

  it('金額千分位與日期/抓取時間序列號換算', async () => {
    rowsByRange['CloudInvoices!A2:T'] = [
      ['AB12345678', '46000', '12:00:00', '11512', '', '', '1,200', 'TWD', '', '店家', '', '', '', '2,000', '未入帳', '', '', '', '', '46023.5'],
    ]
    const [inv] = await fetchCloudInvoicesFromSheet('tok', sid(), 'CloudInvoices')
    expect(inv).toMatchObject({
      date: '2025-12-09', amount: 1200, prizeAmount: 2000, fetchedAt: '2026-01-01 12:00:00',
    })
  })

  it('空分頁回空陣列', async () => {
    rowsByRange['CloudInvoices!A2:T'] = []
    expect(await fetchCloudInvoicesFromSheet('tok', sid(), 'CloudInvoices')).toEqual([])
  })
})

describe('parseAppConfigRows（經 fetchAppConfigFromSheet）', () => {
  it('鍵值對、空鍵跳過、重複鍵後者勝、缺值補空字串', async () => {
    rowsByRange['AppConfig!A2:B100'] = [
      ['invoiceScriptUrl', 'https://example.com/exec'],
      ['', 'ignored'],
      ['invoiceScriptUrl', 'https://example.com/new'],
      ['onlyKey'],
    ]
    expect(await fetchAppConfigFromSheet('tok', sid())).toEqual({
      invoiceScriptUrl: 'https://example.com/new',
      onlyKey: '',
    })
  })

  it('無資料列回空物件；讀取失敗拋錯不回空物件', async () => {
    rowsByRange['AppConfig!A2:B100'] = []
    expect(await fetchAppConfigFromSheet('tok', sid())).toEqual({})

    errorStatus = 400
    await expect(fetchAppConfigFromSheet('tok', sid())).rejects.toThrow()
  })
})

describe('batchGetValues / formatTaipeiDateTime', () => {
  it('數字/布林儲存格正規化為字串；空 ranges 不發請求', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          valueRanges: [{ values: [[123, true, null, 'x']] }, { values: [] }],
        }),
      ),
    )
    expect(await batchGetValues('tok', sid(), ['A!A1:D', 'B!A1'])).toEqual([
      [['123', 'TRUE', '', 'x']],
      [],
    ])
    expect(await batchGetValues('tok', sid(), [])).toEqual([])
  })

  it('formatTaipeiDateTime 輸出台灣時間 YYYY-MM-DD HH:mm:ss', () => {
    // 2026-12-30T00:00:00Z = 台北 2026-12-30 08:00:00
    expect(formatTaipeiDateTime(new Date('2026-12-30T00:00:00Z'))).toBe('2026-12-30 08:00:00')
    expect(formatTaipeiDateTime(new Date('2026-12-30T16:30:05Z'))).toBe('2026-12-31 00:30:05')
  })
})
