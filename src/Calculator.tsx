import { memo, useState } from 'react'
import { evaluateArithmetic } from './calc'

const KEYS = [
  'C', '÷', '×', '⌫',
  '7', '8', '9', '-',
  '4', '5', '6', '+',
  '1', '2', '3', '=',
  '0', '00', '.', '確定',
] as const

const OPERATORS = new Set(['+', '-', '×', '÷'])

/**
 * 計算機鍵盤（項目 9）。
 *
 * 獨立成元件並把算式 state 留在元件內部：每次按鍵只重繪計算機本身，
 * 不再連帶重繪整個 App（明細列表、帳戶、分類…），按鍵反應明顯變快。
 * 按「確定」才把結果回傳給父層。
 */
export const Calculator = memo(function Calculator({
  initialValue,
  onConfirm,
  onClose,
  onInvalid,
}: {
  initialValue: string
  onConfirm: (value: string) => void
  onClose: () => void
  onInvalid: () => void
}) {
  const [expr, setExpr] = useState(initialValue || '')

  const handleKey = (key: string) => {
    if (key === 'C') {
      setExpr('')
      return
    }
    if (key === '⌫') {
      setExpr((prev) => prev.slice(0, -1))
      return
    }
    if (key === '=') {
      const res = evaluateArithmetic(expr)
      if (res !== null) setExpr(String(res))
      return
    }
    if (key === '確定') {
      const res = evaluateArithmetic(expr || '0')
      if (res === null || res <= 0) {
        onInvalid()
        return
      }
      onConfirm(String(res))
      return
    }
    setExpr((prev) => {
      if (OPERATORS.has(key)) {
        if (!prev) return prev
        const last = prev[prev.length - 1]
        if (OPERATORS.has(last)) return prev.slice(0, -1) + key
      }
      // 避免連續小數點
      if (key === '.') {
        const lastNumber = prev.split(/[+\-×÷]/).pop() || ''
        if (lastNumber.includes('.')) return prev
      }
      return prev + key
    })
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      style={{ zIndex: 60 }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="sheet-modal calc-sheet">
        <div className="sheet-header">
          <h2 className="card-title">計算機輸入金額</h2>
          <button type="button" className="sheet-close-btn" aria-label="關閉" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="calc-display">{expr || '0'}</div>
        <div className="calc-grid">
          {KEYS.map((key) => {
            const isOp = key === '÷' || key === '×' || key === '-' || key === '+' || key === '='
            const isClear = key === 'C' || key === '⌫'
            const isConfirm = key === '確定'
            return (
              <button
                key={key}
                type="button"
                className={`calc-key ${isOp ? 'op' : ''} ${isClear ? 'clear' : ''} ${isConfirm ? 'confirm' : ''}`}
                onClick={() => handleKey(key)}
              >
                {key}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
})
