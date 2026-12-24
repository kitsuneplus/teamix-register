import { describe, expect, it } from 'vitest'
import { availableToAdd, buildSale, remaining, workTotals, yearTotals } from './calc'
import { parseCount } from './number'
import type { SaleContext } from './types'

const end = '2026-12-31T14:59:59.999Z'
const midnight = '2026-12-31T15:00:00.000Z'

function context(): SaleContext {
  const base = { hidden: false, createdAt: '2026-12-01T00:00:00.000Z' }
  const item = (productId: string, price: number, broughtIn: number, sellable = true) =>
    ({ eventId: 'e', productId, price, broughtIn, sellable })
  return {
    eventId: 'e',
    products: [
      { ...base, id: 'a', name: '本A', kind: 'single', components: [] },
      { ...base, id: 'b', name: '本B', kind: 'single', components: [] },
      { ...base, id: 's', name: '三冊組', kind: 'sharedSet', components: [
        { productId: 'a', qty: 2 }, { productId: 'b', qty: 1 },
      ] },
      { ...base, id: 't', name: '二冊組', kind: 'sharedSet', components: [
        { productId: 'a', qty: 1 }, { productId: 'b', qty: 1 },
      ] },
    ],
    items: [item('a', 500, 5), item('b', 0, 3, false), item('s', 1200, 0), item('t', 800, 0)],
    sales: [],
  }
}

describe('二種類の共有セット', () => {
  it('単品販売しない本Bも構成品として使い、両方の在庫をちょうど使い切れる', () => {
    const ctx = context()
    expect(availableToAdd(ctx, {}, 'b')).toBe(0)
    expect(availableToAdd(ctx, { s: 2 }, 't')).toBe(1)
    ctx.sales.push(buildSale(ctx, { s: 2, t: 1 }, 3200, '1', end))
    expect(Object.fromEntries(remaining(ctx))).toEqual({ a: 0, b: 0 })
    expect(workTotals(ctx.sales).get('a')?.qty).toBe(5)
  })

  it('本Aが二冊余っていても本Bを使い切ると三冊組を追加できない', () => {
    const ctx = context()
    expect(availableToAdd(ctx, { t: 3 }, 's')).toBe(0)
    expect(() => buildSale(ctx, { t: 3, s: 1 }, 3600, '1', end)).toThrow('在庫')
  })

  it('先の会計だけ取り消すと後の二冊組が使った各一冊は戻らない', () => {
    const ctx = context()
    const first = buildSale(ctx, { s: 2 }, 2400, '1', end)
    ctx.sales.push(first)
    const second = buildSale(ctx, { t: 1 }, 800, '2', midnight)
    ctx.sales = [{ ...first, canceledAt: '2026-12-31T15:01:00.000Z' }, second]
    expect(Object.fromEntries(remaining(ctx))).toEqual({ a: 4, b: 2 })
    expect(availableToAdd(ctx, {}, 's')).toBe(2)
    expect(workTotals(ctx.sales).get('a')?.qty).toBe(1)
  })

  it('年明けの取消は前年の会計だけを除外し、新年の売上から差し引かない', () => {
    const ctx = context()
    const sales = [
      buildSale(ctx, { a: 1 }, 500, '1', '2026-12-31T14:59:00.000Z'),
      { ...buildSale(ctx, { s: 1 }, 1200, '2', end), canceledAt: midnight },
      buildSale(ctx, { t: 1 }, 800, '3', midnight),
    ]
    expect(yearTotals(sales)).toEqual([
      { year: 2027, total: 800, count: 1 },
      { year: 2026, total: 500, count: 1 },
    ])
  })
})

describe('金額と冊数の入力', () => {
  it('全角の桁区切りと半角数字が混ざった金額を読める', () => {
    expect(parseCount('１，5００')).toBe(1500)
  })

  it('全角のゼロと未入力を区別する', () => {
    expect(parseCount('０')).toBe(0)
    expect(parseCount('　')).toBeNull()
  })

  it('全角で入力した小数や負数を冊数として受け付けない', () => {
    expect(parseCount('１．５')).toBeNull()
    expect(parseCount('－１')).toBeNull()
  })
})
