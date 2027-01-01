import { describe, expect, it } from 'vitest'
import { unpostedInvoices } from '../lib/invoice'
import type { CloudInvoice, Transaction } from '../types'

const inv = (patch: Partial<CloudInvoice>): CloudInvoice => ({
  invoiceNumber: 'AB12345678',
  date: '2026-12-25',
  time: '',
  period: '',
  categoryId: 'CAT-EXP-8DXL-64',
  category: '載具匯入',
  amount: 100,
  currency: 'TWD',
  sellerTaxId: '',
  sellerName: '',
  sellerCategory: '',
  items: '',
  prizeStatus: '',
  prizeAmount: 0,
  posted: false,
  postedTxId: '',
  accountId: '',
  virtualAccountId: '',
  note: '',
  fetchedAt: '',
  ...patch,
})
const tx = (patch: Partial<Transaction>): Transaction =>
  ({
    id: 'TX-INV-AB12345678',
    date: '2026-12-25',
    type: 'expense',
    category: '餐飲',
    amount: 100,
    accountId: 'cash',
    note: '',
    createdAt: '',
    relatedId: 'AB12345678',
    synced: true,
    syncState: 'synced',
    currency: 'TWD',
    ...patch,
  }) as Transaction

describe('unpostedInvoices 跨年復活防護', () => {
  it('發票表未入帳但交易表已入帳者不顯示', () => {
    expect(unpostedInvoices([inv({})], [tx({})])).toEqual([])
  })
  it('真的未入帳照常顯示；已刪除交易不擋', () => {
    expect(unpostedInvoices([inv({})], [])).toHaveLength(1)
    expect(unpostedInvoices([inv({})], [tx({ syncState: 'pendingDelete' })])).toHaveLength(1)
  })
})
