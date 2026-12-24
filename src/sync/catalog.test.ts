import { beforeEach, describe, expect, it } from 'vitest'
import type { Sale } from '../domain/types'
import { buildCatalog, describeChanges, type LocalData, type RawCatalog, type RawItem } from './catalog'

const row = (over: Partial<RawItem>): RawItem =>
  ({ row: 2, id: 'a', event: 'C109', name: '本A', kind: '単品', price: '500', broughtIn: '30', sellable: 'する', parts: '', cover: '', ...over })
const empty: LocalData = { products: [], events: [], eventItems: [], sales: [] }

let raw: RawCatalog
beforeEach(() => {
  raw = {
    events: [{ row: 2, id: 'e', name: 'C109', date: '2026-12-29' }],
    items: [
      row({}), row({ row: 3, id: 'b', name: 'TeaMIX2', price: '1,000', broughtIn: '２０' }),
      row({ row: 4, id: 's', name: 'セット', kind: 'セット（在庫共有）', price: '1400', broughtIn: '', parts: '本A×1、TeaMIX2' }),
      row({ row: 5, id: 'i', name: '袋', kind: 'セット（袋詰め済み）', price: '1300', broughtIn: '5', parts: '本A x 2, TeaMIX2*1' }),
    ],
    covers: [{ id: 'f1', name: '本A.PNG', updated: 't1' }],
  }
})
const saleOf = (productId: string, qty: number, eventId = 'e'): Sale => ({
  id: 's1', eventId, at: '2026-12-29T03:00:00.000Z', total: 0, received: 0, change: 0,
  lines: [{ productId, name: productId, kind: 'single', unitPrice: 0, qty, components: [] }],
})
const errorsWith = (...items: RawItem[]) => buildCatalog({ ...raw, items }, empty).errors.join()

describe('頒布物の読み込み', () => {
  it('価格、搬入数、セット内容を読む', () => {
    const { errors, catalog } = buildCatalog(raw, empty)
    expect(errors).toEqual([])
    expect(catalog.eventItems).toEqual([
      { eventId: 'e', productId: 'a', price: 500, broughtIn: 30, sellable: true },
      { eventId: 'e', productId: 'b', price: 1000, broughtIn: 20, sellable: true },
      { eventId: 'e', productId: 's', price: 1400, broughtIn: 0, sellable: true },
      { eventId: 'e', productId: 'i', price: 1300, broughtIn: 5, sellable: true },
    ])
    expect(catalog.products.map((p) => p.components)).toEqual([
      [], [], [{ productId: 'a', qty: 1 }, { productId: 'b', qty: 1 }], [{ productId: 'a', qty: 2 }, { productId: 'b', qty: 1 }],
    ])
    expect(catalog.products.map((p) => p.createdAt)).toEqual([...catalog.products.map((p) => p.createdAt)].sort())
  })
  it('単品販売しない品は価格が空でもよい', () => {
    const { errors, catalog } = buildCatalog({ ...raw, items: [row({ sellable: 'しない', price: '' })] }, empty)
    expect(errors).toEqual([])
    expect(catalog.eventItems[0]).toMatchObject({ sellable: false, price: 0 })
  })
  it('誤りを行番号つきで知らせる', () => {
    expect(errorsWith(row({ price: '五百' }))).toMatch('2行目「本A」：価格')
    expect(errorsWith(row({ broughtIn: '' }))).toMatch('搬入数')
    expect(errorsWith(row({ event: 'C999' }))).toMatch('イベント「C999」')
    expect(errorsWith(row({ kind: '？' }))).toMatch('種類')
    expect(errorsWith(row({}), row({ row: 3 }))).toMatch('重複')
    expect(errorsWith(row({}), row({ row: 3, name: '写した行' }))).toMatch('商品IDを空に')
    expect(errorsWith(row({}), row({ row: 3, id: 'z' }))).toMatch('同じ商品名')
    expect(errorsWith(raw.items[0]!, raw.items[2]!)).toMatch('「TeaMIX2」')
    expect(errorsWith(row({ kind: 'セット（袋詰め済み）', parts: '' }))).toMatch('セット内容')
    expect(errorsWith()).toMatch('商品がありません')
    expect(buildCatalog({ ...raw, events: [{ row: 2, id: 'e', name: 'C109', date: '年末' }] }, empty).errors.join()).toMatch('開催日')
  })
  it('売れた数より少ない搬入数と、記録のある品の種類変更を拒否する', () => {
    expect(buildCatalog(raw, { ...empty, sales: [saleOf('a', 31)] }).errors.join()).toMatch('31点売れて')
    expect(buildCatalog(raw, { ...empty, sales: [saleOf('i', 1)] }).errors.join()).toMatch('種類は変えられません')
  })
  it('一覧から消えた商品は候補から外すが、会計の記録があるものは残す', () => {
    const local: LocalData = {
      products: ['x', 'y'].map((id) => ({ id, name: id, kind: 'single', components: [], hidden: false, createdAt: '2026' })),
      events: [{ id: 'old', name: '前回', date: '2026-08-01', showStock: true, hidden: false }, { id: 'gone', name: '中止', date: '2026-08-01', showStock: true, hidden: false }],
      eventItems: ['x', 'y'].map((productId) => ({ eventId: 'old', productId, price: 1, broughtIn: 9, sellable: true })),
      sales: [saleOf('x', 1, 'old')],
    }
    const { catalog } = buildCatalog(raw, local)
    expect(catalog.events.map((e) => [e.id, e.hidden])).toEqual([['e', false], ['old', true]])
    expect(catalog.products.filter((p) => p.hidden).map((p) => p.id)).toEqual(['x'])
    expect(catalog.eventItems.filter((i) => i.eventId === 'old').map((i) => i.productId)).toEqual(['x'])
  })
  it('当日の会計がある品を一覧から消すと知らせる', () => {
    const local = { ...empty, sales: [saleOf('zz', 1)] }
    expect(buildCatalog(raw, local).errors.join()).toMatch('「zz」は会計の記録があるため')
  })
})

describe('表紙', () => {
  it('拡張子や大文字小文字が違っても探し、変わったものだけ読み直す', () => {
    raw.items[0]!.cover = '本a'
    const first = buildCatalog(raw, empty)
    expect(first.covers).toEqual([{ productId: 'a', fileId: 'f1', coverKey: 'f1:t1', name: '本A' }])
    const saved = first.catalog.products.map((p) => (p.id === 'a' ? { ...p, image: 'data:image/png;base64,', coverKey: 'f1:t1' } : p))
    const again = buildCatalog(raw, { ...empty, products: saved })
    expect(again.covers).toEqual([])
    expect(again.catalog.products[0]?.image).toBe('data:image/png;base64,')
    raw.covers[0]!.updated = 't2'
    expect(buildCatalog(raw, { ...empty, products: saved }).covers).toHaveLength(1)
  })
  it('見つからない表紙は警告にとどめる', () => {
    raw.items[0]!.cover = 'ない.png'
    const built = buildCatalog(raw, empty)
    expect(built.errors).toEqual([])
    expect(built.warnings.join()).toMatch('ない.png')
  })
})

describe('変更点', () => {
  it('追加、価格、搬入数、削除を示し、変更がなければ空にする', () => {
    const before = buildCatalog(raw, empty).catalog
    expect(describeChanges(before, before)).toEqual([])
    raw.items[0] = row({ price: '600', broughtIn: '25' })
    raw.items.splice(3, 1, row({ row: 9, id: 'n', name: '新刊', price: '800', broughtIn: '10' }))
    expect(describeChanges(before, buildCatalog(raw, empty).catalog)).toEqual([
      'C109「本A」：価格 500円→600円、搬入数 30→25', 'C109「新刊」を追加（800円、搬入数10）', 'C109「袋」を外す',
    ])
  })
})
