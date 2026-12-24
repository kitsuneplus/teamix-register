import { describe, expect, it } from 'vitest'
import type { Sale } from '../domain/types'
import { buildCatalog, type RawCatalog, type RawItem } from './catalog'

const book: RawItem = {
  row: 2, id: 'a', event: '冬', name: '本A', kind: '単品', price: '500',
  broughtIn: '4', sellable: 'する', parts: '', cover: '',
}
const set: RawItem = {
  ...book, row: 3, id: 's', name: '二冊組', kind: 'セット（在庫共有）',
  price: '900', broughtIn: '', parts: '本A×2',
}
const sale: Sale = {
  id: '1', eventId: 'e', at: '2026-12-29T03:00:00.000Z', total: 1800, received: 1800, change: 0,
  lines: [{
    productId: 's', name: '二冊組', kind: 'sharedSet', unitPrice: 900, qty: 2,
    components: [{ productId: 'a', name: '本A', qty: 2 }],
  }],
}

function read(items: RawItem[], sales: Sale[] = [], covers: RawCatalog['covers'] = []) {
  return buildCatalog({
    events: [{ row: 2, id: 'e', name: '冬', date: '2026-12-29' }], items, covers,
  }, { products: [], events: [], eventItems: [], sales })
}

describe('会計後の頒布物の読み込み', () => {
  it('共有セットで売れた四冊と搬入数が等しければ受け付ける', () => {
    expect(read([book, set], [sale]).errors).toEqual([])
  })

  it('構成を一冊に変えても会計時に四冊売れていれば搬入三冊の行を指摘する', () => {
    const result = read([{ ...book, broughtIn: '3' }, { ...set, parts: '本A×1' }], [sale])
    expect(result.errors.join()).toMatch(/2行目「本A」.*搬入数/)
  })

  it('二組とも取り消した後は構成品の搬入数をゼロに修正できる', () => {
    const canceled = { ...sale, canceledAt: '2026-12-29T03:01:00.000Z' }
    expect(read([{ ...book, broughtIn: '０' }, set], [canceled]).errors).toEqual([])
  })

  it('販売済みの共有セットを同名の別IDで登録し直しても元の商品の削除を知らせる', () => {
    const result = read([book, { ...set, id: 'new' }], [sale])
    expect(result.errors.join()).toMatch(/二冊組.*会計/)
  })
})

describe('表紙ファイル名', () => {
  it('ガをカと結合濁点で保存した表紙も同じ商品に対応付ける', () => {
    const result = read([{ ...book, cover: 'ガイド.png' }], [], [
      { id: 'other', name: 'カイド.png', updated: '1' },
      { id: 'target', name: 'カ\u3099イド.png', updated: '1' },
    ])
    expect(result.errors).toEqual([])
    expect(result.covers).toMatchObject([{ productId: 'a', fileId: 'target' }])
  })
})
