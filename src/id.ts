import {
  type Account,
  type CategoryItem,
  DEFAULT_CATEGORY_GROUPS,
  type TransactionType,
} from './types'

const SESSION_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function createSessionId(): string {
  let result = ''
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  for (let i = 0; i < 4; i += 1) {
    result += SESSION_CHARS[bytes[i] % SESSION_CHARS.length]
  }
  return result
}

// 每次連入服務（每個分頁）於記憶體獨立產生，不跨分頁共用
export const session_id = createSessionId()

let sequenceCounter = 0

function nextSeq(): number {
  sequenceCounter += 1
  return sequenceCounter
}

export type TxIdKind = 'EXP' | 'INC' | 'TRF' | 'FEE'

export function generateTransactionId(dateStr: string, kind: TxIdKind): string {
  const compactDate = dateStr.replace(/-/g, '')
  return `TX-${kind}-${compactDate}-${session_id}-${nextSeq()}`
}

export function generateAccountId(): string {
  return `ACC-${session_id}-${nextSeq()}`
}

export function generateCategoryId(txType: TransactionType): string {
  const code = txType === 'income' ? 'INC' : 'EXP'
  return `CAT-${code}-${session_id}-${nextSeq()}`
}

export function generateRecurringId(): string {
  return `REC-${session_id}-${nextSeq()}`
}

export function createDefaultAccounts(): Account[] {
  return [
    {
      id: generateAccountId(),
      name: '現金錢包',
      kind: 'physical',
      type: 'asset',
      initialBalance: 0,
      currency: 'TWD',
      isArchived: false,
      note: '',
    },
  ]
}

export function createDefaultCategories(): CategoryItem[] {
  const result: CategoryItem[] = []
  const orderByType: Record<string, number> = { expense: 0, income: 0 }
  for (const group of DEFAULT_CATEGORY_GROUPS) {
    const parentId = generateCategoryId(group.txType)
    orderByType[group.txType] += 1
    result.push({
      id: parentId,
      name: group.parent,
      parentId: '',
      txType: group.txType,
      isArchived: false,
      sortOrder: orderByType[group.txType],
    })
    for (const child of group.children) {
      orderByType[group.txType] += 1
      result.push({
        id: generateCategoryId(group.txType),
        name: child,
        parentId,
        txType: group.txType,
        isArchived: false,
        sortOrder: orderByType[group.txType],
      })
    }
  }
  return result
}
