import { describe, expect, it } from 'vitest'
import {
  createDefaultAccounts,
  createDefaultCategories,
  generateAccountId,
  generateCategoryId,
  generateRecurringId,
  generateTransactionId,
  session_id,
} from '../id'

describe('session_id', () => {
  it('八碼、只用無歧義字元集（無 I/O/0/1）', () => {
    expect(session_id).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/)
  })
})

describe('ID 產生格式', () => {
  it('交易 ID：TX-<kind>-<YYYYMMDD>-<session>-<流水號>', () => {
    for (const kind of ['EXP', 'INC', 'TRF', 'FEE'] as const) {
      const id = generateTransactionId('2026-12-30', kind)
      expect(id).toMatch(new RegExp(`^TX-${kind}-20261230-${session_id}-\\d+$`))
    }
  })

  it('帳戶/分類/排程 ID 前綴與 session 碼', () => {
    expect(generateAccountId()).toMatch(new RegExp(`^ACC-${session_id}-\\d+$`))
    expect(generateCategoryId('expense')).toMatch(new RegExp(`^CAT-EXP-${session_id}-\\d+$`))
    expect(generateCategoryId('income')).toMatch(new RegExp(`^CAT-INC-${session_id}-\\d+$`))
    expect(generateRecurringId()).toMatch(new RegExp(`^REC-${session_id}-\\d+$`))
  })

  it('流水號跨種類共用且單調遞增', () => {
    const suffix = (id: string) => Number(id.split('-').at(-1))
    const a = suffix(generateTransactionId('2026-01-01', 'EXP'))
    const b = suffix(generateAccountId())
    const c = suffix(generateRecurringId())
    expect(b).toBe(a + 1)
    expect(c).toBe(b + 1)
  })

  it('大量產生不重複', () => {
    const ids = new Set<string>()
    for (let i = 0; i < 1000; i += 1) {
      ids.add(generateTransactionId('2026-12-30', 'EXP'))
      ids.add(generateAccountId())
    }
    expect(ids.size).toBe(2000)
  })
})

describe('預設資料', () => {
  it('createDefaultAccounts：一筆實體資產現金錢包，ID 唯一', () => {
    const accounts = createDefaultAccounts()
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({
      name: '現金錢包',
      kind: 'physical',
      type: 'asset',
      initialBalance: 0,
      currency: 'TWD',
      isArchived: false,
    })
  })

  it('createDefaultCategories：母子結構完整、ID 唯一、子分類 parentId 指向母分類', () => {
    const cats = createDefaultCategories()
    expect(new Set(cats.map((c) => c.id)).size).toBe(cats.length)
    const parents = cats.filter((c) => !c.parentId)
    const children = cats.filter((c) => c.parentId)
    expect(parents.length).toBeGreaterThan(0)
    expect(children.length).toBeGreaterThan(parents.length)
    const parentIds = new Set(parents.map((c) => c.id))
    for (const child of children) {
      expect(parentIds.has(child.parentId!)).toBe(true)
      const parent = parents.find((c) => c.id === child.parentId)!
      expect(child.txType).toBe(parent.txType)
    }
    expect(cats.every((c) => !c.isArchived && c.sortOrder > 0)).toBe(true)
  })
})
