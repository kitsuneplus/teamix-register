import { expect, it } from 'vitest'
import { buildSale, stockRows } from './calc'
import type { Product, SaleContext } from './types'

const product = (id: string, kind: Product['kind'] = 'single', components: Product['components'] = []): Product =>
  ({ id, name: id, kind, components, hidden: false, createdAt: '' })
const parts = ['本', 'アクスタ', 'アクキー'].map((productId) => ({ productId, qty: 1 }))
const item = (productId: string, price: number, broughtIn: number, sellable = true) => ({ eventId: 'e', productId, price, broughtIn, sellable })
const context = (): SaleContext => ({
  eventId: 'e', sales: [],
  products: [product('本'), product('アクスタ'), product('アクキー'), product('セット', 'sharedSet', parts)],
  items: [item('本', 500, 100), item('アクスタ', 0, 27, false), item('アクキー', 0, 27, false), item('セット', 2000, 0)],
})
const short = (ctx: SaleContext) => stockRows(ctx).map((r) => [r.name, r.sold, r.left, r.revenue, r.setOnly])

it('売れる前から、商品ごとの残りを出す', () => {
  expect(short(context())).toEqual([['本', 0, 100, 0, false], ['アクスタ', 0, 27, 0, true], ['アクキー', 0, 27, 0, true], ['セット', 0, 27, 0, false]])
})

it('セットの分を構成品の残りから引き、取消は数えない', () => {
  const ctx = context()
  ctx.sales = [buildSale(ctx, { 本: 2, セット: 1 }, 3000, '1', '2026-12-29T01:00:00.000Z')]
  expect(short(ctx)).toEqual([['本', 2, 97, 1000, false], ['アクスタ', 1, 26, 0, true], ['アクキー', 1, 26, 0, true], ['セット', 1, 26, 2000, false]])
  ctx.sales = [{ ...ctx.sales[0]!, canceledAt: '2026-12-29T02:00:00.000Z' }]
  expect(short(ctx)[0]).toEqual(['本', 0, 100, 0, false])
})

it('イベントから外した商品も、売れていれば残す', () => {
  const ctx = context()
  ctx.sales = [buildSale(ctx, { 本: 1 }, 500, '1', '2026-12-29T01:00:00.000Z')]
  ctx.items = ctx.items.filter((i) => i.productId !== '本')
  expect(short(ctx).at(-1)).toEqual(['本', 1, null, 500, false])
})
