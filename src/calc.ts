export function evaluateArithmetic(raw: string): number | null {
  const expr = raw.replace(/×/g, '*').replace(/÷/g, '/').replace(/\s+/g, '')
  if (!expr) return null

  let pos = 0

  const parseExpression = (): number | null => {
    let left = parseTerm()
    if (left === null) return null

    while (pos < expr.length && (expr[pos] === '+' || expr[pos] === '-')) {
      const op = expr[pos++]
      const right = parseTerm()
      if (right === null) return null
      left = op === '+' ? left + right : left - right
    }
    return left
  }

  const parseTerm = (): number | null => {
    let left = parseFactor()
    if (left === null) return null

    while (pos < expr.length && (expr[pos] === '*' || expr[pos] === '/')) {
      const op = expr[pos++]
      const right = parseFactor()
      if (right === null) return null
      if (op === '/') {
        if (right === 0) return null
        left /= right
      } else {
        left *= right
      }
    }
    return left
  }

  const parseFactor = (): number | null => {
    if (pos < expr.length && (expr[pos] === '+' || expr[pos] === '-')) {
      const sign = expr[pos++]
      const val = parseFactor()
      if (val === null) return null
      return sign === '-' ? -val : val
    }

    const start = pos
    let hasDot = false
    while (pos < expr.length) {
      const ch = expr[pos]
      if (ch >= '0' && ch <= '9') {
        pos += 1
      } else if (ch === '.' && !hasDot) {
        hasDot = true
        pos += 1
      } else {
        break
      }
    }
    if (pos === start) return null
    const num = Number(expr.slice(start, pos))
    return Number.isFinite(num) ? num : null
  }

  const result = parseExpression()
  if (result === null || pos !== expr.length || !Number.isFinite(result)) {
    return null
  }
  return Math.round(result * 100) / 100
}
