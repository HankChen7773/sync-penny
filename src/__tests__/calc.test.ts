import { describe, expect, it } from 'vitest'
import { evaluateArithmetic } from '../calc'

describe('evaluateArithmetic', () => {
  it('四則運算與優先序、×÷ 符號、空白忽略', () => {
    expect(evaluateArithmetic('100+50')).toBe(150)
    expect(evaluateArithmetic('100 + 50 × 2')).toBe(200)
    expect(evaluateArithmetic('100÷4')).toBe(25)
    expect(evaluateArithmetic('-50+20')).toBe(-30)
    expect(evaluateArithmetic('1.5*2')).toBe(3)
  })

  it('結果四捨五入到分', () => {
    expect(evaluateArithmetic('100/3')).toBe(33.33)
  })

  it('異常輸入回 null：空字串、除以零、尾隨運算子、非法字元', () => {
    expect(evaluateArithmetic('')).toBeNull()
    expect(evaluateArithmetic('100/0')).toBeNull()
    expect(evaluateArithmetic('100+')).toBeNull()
    expect(evaluateArithmetic('100a')).toBeNull()
    expect(evaluateArithmetic('(100+50)')).toBeNull()
  })
})
