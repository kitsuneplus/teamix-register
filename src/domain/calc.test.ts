import { describe, expect, it } from 'vitest'
import {
  availableToAdd, buildSale, cartTotal, changeFor, eventSummary, pruneCart, remaining, soldStock, workTotals, yearTotals,
} from './calc'
import type { EventItem, Product, ProductKind, Sale, SaleContext } from './types'

const product = (id: string, kind: ProductKind = 'single', components: Product['components'] = []): Product =>
  ({ id, name: id, kind, components, hidden: false, createdAt: '2026-12-01T00:00:00.000Z' })
const item = (productId: string, price: number, broughtIn: number, sellable = true): EventItem =>
  ({ eventId: 'e', productId, price, broughtIn, sellable })

const context = (over: Partial<SaleContext> = {}): SaleContext => ({
  eventId: 'e',
  products: [
    product('A'), product('B'),
    product('S', 'sharedSet', [{ productId: 'A', qty: 1 }, { productId: 'B', qty: 1 }]),
    product('I', 'independentSet', [{ productId: 'A', qty: 1 }, { productId: 'B', qty: 1 }]),
  ],
  items: [item('A', 500, 50), item('B', 1000, 50), item('S', 1400, 0), item('I', 1300, 20)],
  sales: [],
  ...over,
})
const sell = (ctx: SaleContext, cart: Record<string, number>, at = '2026-12-29T03:00:00.000Z'): Sale => {
  const sale = buildSale(ctx, cart, 1_000_000, `s${ctx.sales.length}`, at)
  ctx.sales = [...ctx.sales, sale]
  return sale
}

describe('釣り銭', () => {
  it('1500円に5000円で3500円、1000円では不足', () => {
    expect(changeFor(1500, 5000)).toBe(3500)
    expect(changeFor(1500, 1500)).toBe(0)
    expect(changeFor(1500, 1000)).toBeNull()
  })
  it('不足、空カートでは会計を作れない', () => {
    expect(() => buildSale(context(), { A: 1, B: 1 }, 1000, 's', 't')).toThrow('預かり額')
    expect(() => buildSale(context(), {}, 1000, 's', 't')).toThrow('商品')
  })
  it('会計に合計、預かり、釣り銭を残す', () => {
    expect(buildSale(context(), { A: 1, B: 1 }, 5000, 's', 't')).toMatchObject({ total: 1500, received: 5000, change: 3500 })
  })
})

describe('在庫', () => {
  it('Aが残1ならA単品と共有セットを同時に売れない', () => {
    const ctx = context({ items: [item('A', 500, 1), item('B', 1000, 5), item('S', 1400, 0)] })
    expect(availableToAdd(ctx, {}, 'S')).toBe(1)
    expect(availableToAdd(ctx, { A: 1 }, 'S')).toBe(0)
    expect(availableToAdd(ctx, { S: 1 }, 'A')).toBe(0)
    expect(() => buildSale(ctx, { A: 1, S: 1 }, 9999, 's', 't')).toThrow('在庫')
  })
  it('独立セットは単品在庫を減らさず、取消で戻る', () => {
    const ctx = context()
    const sale = sell(ctx, { I: 2, S: 1 })
    expect(Object.fromEntries(remaining(ctx))).toEqual({ A: 49, B: 49, I: 18 })
    expect(Object.fromEntries(soldStock(ctx.sales, 'e'))).toEqual({ A: 1, B: 1, I: 2 })
    ctx.sales = [{ ...sale, canceledAt: 't' }]
    expect(Object.fromEntries(remaining(ctx))).toEqual({ A: 50, B: 50, I: 20 })
    expect(workTotals(ctx.sales).size).toBe(0)
    expect(eventSummary(ctx.sales, 'e')).toMatchObject({ total: 0, count: 0 })
  })
  it('構成数が2以上なら割り切れる組数だけ売れる', () => {
    const ctx = context({
      products: [product('A'), product('S', 'sharedSet', [{ productId: 'A', qty: 2 }])],
      items: [item('A', 500, 5), item('S', 900, 0)],
    })
    expect(availableToAdd(ctx, {}, 'S')).toBe(2)
  })
  it('構成品が未登録の共有セットは売れない', () => {
    expect(availableToAdd(context({ items: [item('A', 500, 5), item('S', 1400, 0)] }), {}, 'S')).toBe(0)
  })
  it('別イベントの会計は在庫に影響しない', () => {
    const ctx = context()
    sell(ctx, { A: 3 })
    ctx.sales = ctx.sales.map((s) => ({ ...s, eventId: 'other' }))
    expect(remaining(ctx).get('A')).toBe(50)
  })
  it('販売停止や在庫超過の品をカートから除く', () => {
    const ctx = context({ items: [item('A', 500, 5, false), item('B', 1000, 2)] })
    expect(pruneCart(ctx, { A: 1, B: 3, X: 1 })).toEqual({ B: 2 })
  })
})

describe('集計', () => {
  it('A単品20冊とAを含むセット15組で累計35冊、売上はセット価格のみ', () => {
    const ctx = context()
    sell(ctx, { A: 20 })
    sell(ctx, { S: 10, I: 5 })
    expect(workTotals(ctx.sales).get('A')?.qty).toBe(35)
    expect(eventSummary(ctx.sales, 'e').total).toBe(20 * 500 + 10 * 1400 + 5 * 1300)
  })
  it('価格と構成を変えても過去の会計は変わらない', () => {
    const ctx = context()
    sell(ctx, { S: 1 })
    ctx.items = ctx.items.map((i) => ({ ...i, price: 9999 }))
    ctx.products = ctx.products.map((p) => ({ ...p, name: '変更後', components: [] }))
    expect(eventSummary(ctx.sales, 'e').total).toBe(1400)
    expect(workTotals(ctx.sales).get('B')).toEqual({ name: 'B', qty: 1 })
    expect(cartTotal(ctx, { A: 1 })).toBe(9999)
  })
  it('日本時間で年を分ける', () => {
    const ctx = context()
    sell(ctx, { A: 1 }, '2026-12-31T14:59:59.000Z')
    sell(ctx, { B: 1 }, '2026-12-31T15:00:00.000Z')
    expect(yearTotals(ctx.sales)).toEqual([{ year: 2027, total: 1000, count: 1 }, { year: 2026, total: 500, count: 1 }])
  })
})
