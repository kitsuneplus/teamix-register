import type { CartQty, Component, EventItem, ProductKind, Sale, SaleContext } from './types'

const add = (map: Map<string, number>, key: string, n: number) => map.set(key, (map.get(key) ?? 0) + n)

/** 1点売ると減る在庫。共有セットは構成品、それ以外は自分自身。 */
function stockUse(productId: string, kind: ProductKind, components: Component[]): Component[] {
  return kind === 'sharedSet' ? components : [{ productId, qty: 1 }]
}

const activeSales = (sales: Sale[], eventId?: string) =>
  sales.filter((s) => !s.canceledAt && (eventId === undefined || s.eventId === eventId))

const findProduct = (ctx: SaleContext, id: string) => ctx.products.find((p) => p.id === id)
const findItem = (ctx: SaleContext, id: string): EventItem | undefined =>
  ctx.items.find((i) => i.eventId === ctx.eventId && i.productId === id)

const cartEntries = (cart: CartQty) => Object.entries(cart).filter(([, qty]) => qty > 0)

/** イベントで売れた在庫数（取消を除く）。 */
export function soldStock(sales: Sale[], eventId: string): Map<string, number> {
  const sold = new Map<string, number>()
  for (const sale of activeSales(sales, eventId))
    for (const line of sale.lines)
      for (const use of stockUse(line.productId, line.kind, line.components)) add(sold, use.productId, use.qty * line.qty)
  return sold
}

/** 単品と独立セットの残数。cartを渡すと、その分も引く。 */
export function remaining(ctx: SaleContext, cart: CartQty = {}): Map<string, number> {
  const sold = soldStock(ctx.sales, ctx.eventId)
  const left = new Map<string, number>()
  for (const item of ctx.items) {
    if (item.eventId !== ctx.eventId || findProduct(ctx, item.productId)?.kind === 'sharedSet') continue
    left.set(item.productId, item.broughtIn - (sold.get(item.productId) ?? 0))
  }
  for (const [id, qty] of cartEntries(cart)) {
    const product = findProduct(ctx, id)
    if (!product) continue
    for (const use of stockUse(id, product.kind, product.components)) add(left, use.productId, -use.qty * qty)
  }
  return left
}

/** カートにあと何点追加できるか。 */
export function availableToAdd(ctx: SaleContext, cart: CartQty, productId: string): number {
  const product = findProduct(ctx, productId)
  if (!product || !findItem(ctx, productId)?.sellable) return 0
  const uses = stockUse(productId, product.kind, product.components)
  if (uses.length === 0) return 0
  const left = remaining(ctx, cart)
  return Math.max(0, Math.min(...uses.map((u) => Math.floor((left.get(u.productId) ?? 0) / u.qty))))
}

/** 今は売れない商品や、在庫を超える数量を除いたカート。 */
export function pruneCart(ctx: SaleContext, cart: CartQty): CartQty {
  const result: CartQty = {}
  for (const [id, qty] of cartEntries(cart)) {
    const allowed = Math.min(qty, availableToAdd(ctx, result, id))
    if (allowed > 0) result[id] = allowed
  }
  return result
}

export function cartTotal(ctx: SaleContext, cart: CartQty): number {
  return cartEntries(cart).reduce((sum, [id, qty]) => sum + (findItem(ctx, id)?.price ?? 0) * qty, 0)
}

/** 釣り銭。不足ならnull。 */
export const changeFor = (total: number, received: number): number | null =>
  received >= total ? received - total : null

export function buildSale(ctx: SaleContext, cart: CartQty, received: number, saleId: string, at: string): Sale {
  const entries = cartEntries(cart)
  if (entries.length === 0) throw new Error('商品が選ばれていません')
  const allowed = pruneCart(ctx, cart)
  if (entries.some(([id, qty]) => allowed[id] !== qty)) throw new Error('在庫が足りません')
  const total = cartTotal(ctx, cart)
  const change = changeFor(total, received)
  if (change === null) throw new Error('預かり額が足りません')
  return {
    id: saleId, eventId: ctx.eventId, at, total, received, change,
    lines: entries.map(([id, qty]) => {
      const product = findProduct(ctx, id)!
      return {
        productId: id, name: product.name, kind: product.kind, unitPrice: findItem(ctx, id)!.price, qty,
        components: product.components.map((c) => ({ ...c, name: findProduct(ctx, c.productId)?.name ?? '（不明）' })),
      }
    }),
  }
}

export interface ItemSummary { productId: string; name: string; qty: number; revenue: number }

export function eventSummary(sales: Sale[], eventId: string) {
  const active = activeSales(sales, eventId)
  const items = new Map<string, ItemSummary>()
  for (const sale of active)
    for (const line of sale.lines) {
      const row = items.get(line.productId) ?? { productId: line.productId, name: line.name, qty: 0, revenue: 0 }
      row.qty += line.qty
      row.revenue += line.qty * line.unitPrice
      items.set(line.productId, row)
    }
  return { total: active.reduce((sum, s) => sum + s.total, 0), count: active.length, items: [...items.values()] }
}

export interface StockRow { productId: string; name: string; sold: number; left: number | null; revenue: number; setOnly: boolean }

/** イベントの商品ごとの頒布数と残り。売れていない商品も含む。セットのみの品の頒布数は、セットで出た数。イベントから外した商品の残りはnull。 */
export function stockRows(ctx: SaleContext): StockRow[] {
  const sold = new Map(eventSummary(ctx.sales, ctx.eventId).items.map((i) => [i.productId, i]))
  const used = soldStock(ctx.sales, ctx.eventId)
  const left = remaining(ctx)
  const rows: StockRow[] = ctx.products.flatMap((product) => {
    const item = findItem(ctx, product.id)
    if (!item) return []
    const own = sold.get(product.id)
    const setOnly = !item.sellable && !own
    return [{
      productId: product.id, name: product.name, setOnly,
      sold: setOnly ? (used.get(product.id) ?? 0) : (own?.qty ?? 0),
      left: product.kind === 'sharedSet' ? availableToAdd(ctx, {}, product.id) : (left.get(product.id) ?? 0),
      revenue: own?.revenue ?? 0,
    }]
  })
  for (const i of sold.values()) {
    if (!rows.some((r) => r.productId === i.productId)) rows.push({ productId: i.productId, name: findProduct(ctx, i.productId)?.name ?? i.name, setOnly: false, sold: i.qty, left: null, revenue: i.revenue })
  }
  return rows
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000
const jstYear = (iso: string) => new Date(Date.parse(iso) + JST_OFFSET_MS).getUTCFullYear()

/** 日本時間の会計日時で分けた年間売上。新しい年から並べる。 */
export function yearTotals(sales: Sale[]): { year: number; total: number; count: number }[] {
  const years = new Map<number, { year: number; total: number; count: number }>()
  for (const sale of activeSales(sales)) {
    const year = jstYear(sale.at)
    const row = years.get(year) ?? { year, total: 0, count: 0 }
    row.total += sale.total
    row.count += 1
    years.set(year, row)
  }
  return [...years.values()].sort((a, b) => b.year - a.year)
}

/** 作品別の累計頒布数。セットは構成品として数える。 */
export function workTotals(sales: Sale[]): Map<string, { name: string; qty: number }> {
  const works = new Map<string, { name: string; qty: number }>()
  for (const sale of activeSales(sales))
    for (const line of sale.lines) {
      const parts = line.kind === 'single' ? [{ productId: line.productId, name: line.name, qty: 1 }] : line.components
      for (const part of parts) {
        const row = works.get(part.productId) ?? { name: part.name, qty: 0 }
        row.qty += part.qty * line.qty
        works.set(part.productId, row)
      }
    }
  return works
}
