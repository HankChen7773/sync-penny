import { generateTransactionId, type TxIdKind } from '../id'
import type { Account, RecurringRule, Transaction } from '../types'
import { getScheduledDateForMonth } from './date'
import { feeTxId } from './fee'
import { round2 } from './format'

export interface RecurringPostingPlan {
  /** 本次要新增入帳的交易（含手續費附屬紀錄） */
  newTxs: Transaction[]
  /** 每條規則推進後的水位月份（只含有變動者） */
  watermarkByRuleId: Map<string, string>
  /** 套用水位後的規則清單 */
  nextRules: RecurringRule[]
}

export interface PlanRecurringPostingOptions {
  /** 交易 ID 產生器（測試注入用），預設 generateTransactionId */
  idGen?: (dateStr: string, kind: TxIdKind) => string
  /** 新交易 createdAt（台灣時間字串，由呼叫端以 formatTaipeiDateTime 產生） */
  nowIso?: string
}

/**
 * 固定排程補登規劃（純函式，無副作用）：
 * 逐月補登，水位只推進到最後一個確認處理完的月份（已到期且入帳/已存在）；
 * 當月未到期停在前一個月；積壓超過 24 個月先補 24 個月，下次開啟續補。
 * 手動觸發規則（dayOfMonth 為 null）與暫停規則不處理。
 */
export function planRecurringPosting(
  rulesList: RecurringRule[],
  txList: Transaction[],
  todayStr: string,
  accounts: Account[],
  options: PlanRecurringPostingOptions = {},
): RecurringPostingPlan {
  const idGen = options.idGen ?? generateTransactionId
  const nowIso = options.nowIso ?? ''
  const currentMonth = todayStr.slice(0, 7)

  const newTxs: Transaction[] = []
  const watermarkByRuleId = new Map<string, string>()
  const nextMonthOf = (monthStr: string) => {
    let [yy, mm] = monthStr.split('-').map(Number)
    mm += 1
    if (mm > 12) {
      mm = 1
      yy += 1
    }
    return `${yy}-${String(mm).padStart(2, '0')}`
  }

  for (const rule of rulesList) {
    if (!rule.isActive) continue
    if (!rule.dayOfMonth) continue
    if (rule.amount <= 0 || !rule.accountId) continue
    if (
      rule.txType === 'transfer' &&
      (!rule.toAccountId ||
        (rule.toAccountId === rule.accountId &&
          (rule.toVirtualAccountId || '') === (rule.virtualAccountId || '')))
    ) {
      continue
    }
    let postMonth = rule.lastPostedMonth ? nextMonthOf(rule.lastPostedMonth) : currentMonth
    let processedMonth = rule.lastPostedMonth || ''
    for (let guard = 0; guard < 24 && postMonth <= currentMonth; guard++) {
      const scheduledDate = getScheduledDateForMonth(postMonth, rule.dayOfMonth)
      if (scheduledDate > todayStr) break
      const alreadyPosted =
        txList.some((tx) => tx.relatedId === rule.id && tx.date.startsWith(postMonth)) ||
        newTxs.some((tx) => tx.relatedId === rule.id && tx.date.startsWith(postMonth))
      if (!alreadyPosted) {
        const txKind: TxIdKind =
          rule.txType === 'income' ? 'INC' : rule.txType === 'transfer' ? 'TRF' : 'EXP'
        const ruleRate =
          rule.txType === 'transfer' && rule.exchangeRate && rule.exchangeRate > 0
            ? rule.exchangeRate
            : 1
        const mainTx: Transaction = {
          id: idGen(scheduledDate, txKind),
          date: scheduledDate,
          type: rule.txType,
          category: rule.txType === 'transfer' ? '轉帳' : rule.category,
          amount: rule.amount,
          accountId: rule.accountId,
          virtualAccountId: rule.virtualAccountId || '',
          toAccountId: rule.txType === 'transfer' ? rule.toAccountId || '' : '',
          toVirtualAccountId: rule.txType === 'transfer' ? rule.toVirtualAccountId || '' : '',
          note: rule.note ? `[固定] ${rule.note}` : '[固定收支]',
          createdAt: nowIso,
          relatedId: rule.id,
          synced: false,
          currency: accounts.find((a) => a.id === rule.accountId)?.currency || 'TWD',
          toCurrency:
            rule.txType === 'transfer'
              ? accounts.find((a) => a.id === rule.toAccountId)?.currency || ''
              : '',
          exchangeRate: rule.txType === 'transfer' ? ruleRate : undefined,
          toAmount:
            rule.txType === 'transfer'
              ? Math.round(rule.amount * ruleRate * 100) / 100
              : undefined,
          syncState: 'pendingCreate',
        }
        newTxs.push(mainTx)
        if (rule.txType === 'transfer' && rule.fee && rule.fee > 0) {
          newTxs.push({
            id: feeTxId(mainTx.id),
            date: scheduledDate,
            type: 'expense',
            category: '手續費',
            amount: round2(rule.fee),
            accountId: rule.accountId,
            virtualAccountId: rule.virtualAccountId || '',
            toAccountId: '',
            toVirtualAccountId: '',
            note: `轉帳至 ${accounts.find((a) => a.id === rule.toAccountId)?.name || rule.toAccountId} 手續費`,
            createdAt: nowIso,
            relatedId: mainTx.id,
            synced: false,
            syncState: 'pendingCreate',
            currency: accounts.find((a) => a.id === rule.accountId)?.currency || 'TWD',
          })
        }
      }
      processedMonth = postMonth
      postMonth = nextMonthOf(postMonth)
    }
    if (processedMonth && processedMonth !== rule.lastPostedMonth) {
      watermarkByRuleId.set(rule.id, processedMonth)
    }
  }

  const nextRules = rulesList.map((r) =>
    watermarkByRuleId.has(r.id) ? { ...r, lastPostedMonth: watermarkByRuleId.get(r.id)! } : r,
  )
  return { newTxs, watermarkByRuleId, nextRules }
}
