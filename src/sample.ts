import type { Backup } from './db/backup'
import type { Component, Product, ProductKind } from './domain/types'

const cover = (title: string, background: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 420"><rect width="300" height="420" fill="${background}"/>` +
    `<circle cx="150" cy="170" r="80" fill="#fff" opacity=".25"/><text x="150" y="340" font-size="34" fill="#fff" text-anchor="middle" font-family="sans-serif">${title}</text></svg>`,
  )}`

/** 操作確認用の架空データ。 */
export function sampleData(): Backup {
  const now = new Date().toISOString()
  const product = (n: number, name: string, kind: ProductKind, color: string, components: Component[] = []): Product => ({
    id: `sample-${n}`, name, kind, components, hidden: false, image: cover(name, color), createdAt: `2026-01-0${n}T00:00:00.000Z`,
  })
  const pair = [{ productId: 'sample-1', qty: 1 }, { productId: 'sample-2', qty: 1 }]
  const item = (n: number, price: number, broughtIn: number) =>
    ({ eventId: 'sample-event', productId: `sample-${n}`, price, broughtIn, sellable: true })
  return {
    app: 'teamix-register', version: 1, exportedAt: now,
    products: [
      product(1, '架空の本A', 'single', '#7A4E6D'),
      product(2, '架空の本B', 'single', '#2F6F73'),
      product(3, 'A+Bセット', 'sharedSet', '#8A5A2B', pair),
      product(4, '袋詰めセット', 'independentSet', '#4A5FA5', pair),
    ],
    events: [{ id: 'sample-event', name: 'C109（架空データ）', date: '2026-12-29', showStock: true, hidden: false }],
    eventItems: [item(1, 500, 30), item(2, 1000, 20), item(3, 1400, 0), item(4, 1300, 5)],
    sales: [],
  }
}
