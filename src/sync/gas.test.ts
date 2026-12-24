import { beforeEach, describe, expect, it } from 'vitest'
import code from '../../gas/Code.gs?raw'
import { fakeGas } from './fakeGas'

let gas: ReturnType<typeof fakeGas>
beforeEach(() => { gas = fakeGas(code, [{ name: '店主', role: '会計' }, { name: '交代', role: '会計' }, { name: '売り子', role: '閲覧' }]) })

const sale = (id: string, over: object = {}, event = 'C109') => ({
  event,
  sale: {
    id, eventId: 'e', at: '2026-12-29T03:00:00.000Z', total: 1900, received: 2000, change: 100,
    lines: [
      { productId: 'a', name: 'A', kind: 'single', unitPrice: 500, qty: 1, components: [] },
      { productId: 's', name: 'セット', kind: 'sharedSet', unitPrice: 1400, qty: 1, components: [{ productId: 'a', name: 'A', qty: 1 }, { productId: 'b', name: 'B', qty: 1 }] },
    ],
    ...over,
  },
})
const send = (...sales: object[]) => gas.post('店主', 'sync', { sales })
const column = (sheet: string, index: number) => gas.sheets[sheet]!.rows.slice(1).map((r) => r[index])

describe('キーと役割', () => {
  it('知らないキー、知らない操作を拒否する', () => {
    for (const key of ['x', '', undefined, 1]) expect(JSON.parse(gas.raw(JSON.stringify({ key, action: 'pull' })))).toEqual({ ok: false, error: 'key' })
    expect(gas.post('店主', 'toString').error).toBe('format')
    expect(JSON.parse(gas.raw('{')).ok).toBe(false)
    expect(gas.state.locked).toBe(false)
  })
  it('閲覧の人は読めるが、送信も担当もできない', () => {
    expect(gas.post('売り子', 'hello').data.member).toEqual({ name: '売り子', role: 'viewer' })
    expect(gas.post('売り子', 'pull').ok).toBe(true)
    for (const action of ['sync', 'start', 'end']) expect(gas.post('売り子', action, { sales: [sale('s1').sale], device: 'd', force: true }).error).toBe('role')
    expect(gas.sheets['会計']!.rows).toHaveLength(1)
  })
  it('外した人のキーだけが止まり、ほかの人のキーは変わらない', () => {
    const [removed, kept] = [gas.keyOf('売り子'), gas.keyOf('店主')]
    gas.members.splice(2, 1)
    gas.updateMembers()
    expect(JSON.parse(gas.raw(JSON.stringify({ key: removed, action: 'pull' }))).error).toBe('key')
    expect(gas.keyOf('店主')).toBe(kept)
  })
  it('接続コードをログに出す', () => {
    expect(gas.state.log).toContain(`売り子（閲覧）\nhttps://script.google.com/macros/s/TEST/exec#${gas.keyOf('売り子')}`)
  })
  it('応答にほかの人のキーを含めない', () => {
    expect(JSON.stringify(gas.post('売り子', 'pull'))).not.toContain(gas.keyOf('店主'))
  })
})

describe('売上', () => {
  it('会計と明細を書き、再送しても増えず、同じ内容を読み出せる', () => {
    expect(send(sale('s1'), sale('s2')).data.results).toEqual([{ id: 's1', canceled: false }, { id: 's2', canceled: false }])
    send(sale('s1'))
    expect(column('会計', 0)).toEqual(['s1', 's2'])
    expect(column('明細', 0)).toEqual(['s1', 's1', 's2', 's2'])
    expect(gas.sheets['明細']!.rows[2]).toEqual(['s1', 'C109', expect.any(String), 'セット', 'セット（在庫共有）', 1400, 1, 1400, 'A×1、B×1', '有効'])
    const pulled = gas.post('売り子', 'pull').data
    expect(pulled.sales).toEqual([sale('s1').sale, sale('s2').sale])
    expect(pulled.info.lastSyncAt).toEqual(expect.any(String))
  })
  it('取消を反映し、古い送信では戻さない', () => {
    send(sale('s1'), sale('s2'))
    const canceledAt = '2026-12-29T04:00:00.000Z'
    expect(send(sale('s1', { canceledAt })).data.results).toEqual([{ id: 's1', canceled: true, canceledAt }])
    expect(send(sale('s1')).data.results).toEqual([{ id: 's1', canceled: true, canceledAt }])
    expect(column('会計', 6)).toEqual(['取消済み', '有効'])
    expect(column('明細', 9)).toEqual(['取消済み', '取消済み', '有効', '有効'])
    expect(gas.post('店主', 'pull').data.sales[0].canceledAt).toBe(canceledAt)
  })
  it('明細だけ書けて止まっても、再送で重複しない', () => {
    gas.sheets['会計']!.failNextWrite = true
    expect(send(sale('s1')).ok).toBe(false)
    expect(column('明細', 0)).toHaveLength(2)
    expect(send(sale('s1')).ok).toBe(true)
    expect(column('会計', 0)).toHaveLength(1)
    expect(column('明細', 0)).toHaveLength(2)
  })
  it('取消の途中で止まっても、再送でデータまで取消になる', () => {
    send(sale('s1'))
    const canceledAt = '2026-12-29T04:00:00.000Z'
    gas.sheets['会計']!.failNextWrite = true
    expect(send(sale('s1', { canceledAt })).ok).toBe(false)
    // 状態の列だけが書けて止まった行も直す
    gas.sheets['会計']!.rows[1]![6] = '取消済み'
    expect(send(sale('s1', { canceledAt })).data.results).toEqual([{ id: 's1', canceled: true, canceledAt }])
    expect(gas.post('店主', 'pull').data.sales[0].canceledAt).toBe(canceledAt)
    expect(column('明細', 9)).toEqual(['取消済み', '取消済み'])
  })
  it('同じ会計IDで内容が違えば、記録を変えずに知らせる', () => {
    send(sale('s1'))
    expect(send(sale('s1', { received: 5000, change: 3100 })).data.results).toEqual([{ id: 's1', canceled: false, conflict: true }])
    expect(gas.post('店主', 'pull').data.sales).toEqual([sale('s1').sale])
  })
  it('重複や、つじつまの合わない会計が混ざっていれば何も書かない', () => {
    const line = sale('x').sale.lines[0]!
    for (const over of [{ lines: [] }, { total: 1 }, { change: 0 }, { at: 'x' }, { canceledAt: 'x' }, { total: '1900' }, { lines: [{ ...line, qty: 0 }] }, { lines: [{ ...line, unitPrice: '=1' }] }, { total: 500, change: 1500, lines: [{ ...line, kind: ['single'] }] }]) {
      expect(send(sale('ok'), sale('s1', over)).ok).toBe(false)
    }
    expect(send(sale('s1'), sale('s1')).ok).toBe(false)
    expect(send({}).ok).toBe(false)
    expect(gas.sheets['会計']!.rows).toHaveLength(1)
    expect(gas.sheets['明細']!.rows).toHaveLength(1)
  })
  it('数式に見える名前を文字として書く', () => {
    send(sale('s1', {}, '=X()'))
    expect(column('会計', 1)).toEqual(["'=X()"])
  })
})

describe('会計担当', () => {
  it('担当中はほかの端末で始められず、終えると売上を引き継げる', () => {
    expect(gas.post('店主', 'start', { device: 'd1' }).data).toMatchObject({ held: false, sales: [] })
    send(sale('s1'))
    const refused = gas.post('交代', 'start', { device: 'd2' }).data
    expect(refused).toMatchObject({ held: true, info: { holder: { name: '店主' } } })
    expect(refused.sales).toBeUndefined()
    expect(gas.post('店主', 'start', { device: 'd1' }).data.held).toBe(false)
    gas.post('交代', 'end', { device: 'd2' })
    expect(gas.post('交代', 'start', { device: 'd2' }).data.held).toBe(true)
    gas.post('店主', 'end', { device: 'd1' })
    expect(gas.post('交代', 'start', { device: 'd2' }).data).toMatchObject({ held: false, sales: [{ id: 's1' }] })
  })
  it('同じ端末の別の画面が開始に失敗しても、先に始めた担当を外さない', () => {
    expect(gas.post('店主', 'start', { device: 'd1', duty: '1' }).data.info.holder.duty).toBe('1')
    expect(gas.post('店主', 'start', { device: 'd1', duty: '2' }).data.info.holder.duty).toBe('1')
    expect(gas.post('店主', 'end', { device: 'd1', duty: '2' }).data.info.holder.duty).toBe('1')
    expect(gas.post('店主', 'end', { device: 'd1', duty: '1' }).data.info.holder).toBeNull()
  })
  it('売上を読めないときは、担当にしない', () => {
    send(sale('s1'))
    gas.sheets['会計']!.rows[1]![10] = '{'
    expect(gas.post('店主', 'start', { device: 'd1' })).toMatchObject({ ok: false, detail: expect.stringContaining('2行目') })
    gas.sheets['会計']!.rows[1]![10] = '{"id":"s1"}'
    expect(gas.post('店主', 'start', { device: 'd1' })).toMatchObject({ ok: false, detail: expect.stringContaining('2行目') })
    gas.sheets['会計']!.rows[1]![10] = ''
    expect(gas.post('店主', 'start', { device: 'd1' })).toMatchObject({ ok: false, detail: expect.stringContaining('2行目') })
    expect(gas.post('店主', 'hello').data.info.holder).toBeNull()
  })
  it('強制的に引き継いだ後も、前の端末の会計を受け取る', () => {
    gas.post('店主', 'start', { device: 'd1' })
    expect(gas.post('交代', 'start', { device: 'd2', force: true }).data.held).toBe(false)
    expect(send(sale('s1')).data).toMatchObject({ results: [{ id: 's1' }], info: { holder: { device: 'd2' } } })
  })
})

describe('頒布物', () => {
  beforeEach(() => {
    gas.sheets['イベント']!.rows.push(['', 'C109', new Date('2026-12-29T00:00:00Z')])
    gas.sheets['頒布物']!.rows.push(['', 'C109', '本A', '単品', 500, 30, 'する', '', 'a.png'], ['', '', '', '単品'], ['', 'C110', '本A', '単品', 600, 10, '', '', ''])
    gas.files.push({ id: 'f1', name: 'a.png', type: 'image/png', base64: 'AAAA' }, { id: 'f2', name: 'memo.txt', type: 'text/plain', base64: 'BBBB' })
  })
  it('空のIDを埋めて保存し、同じ商品名には同じIDを付ける', () => {
    const first = gas.post('売り子', 'catalog').data
    expect(first.events).toEqual([{ row: 2, id: expect.stringMatching(/^p-/), name: 'C109', date: '2026-12-29' }])
    expect(first.items.map((i: { row: number }) => i.row)).toEqual([2, 4])
    expect(first.items[0].id).toBe(first.items[1].id)
    expect(gas.post('店主', 'catalog').data.items).toEqual(first.items)
    expect(first.covers).toEqual([{ id: 'f1', name: 'a.png', updated: expect.any(String) }])
  })
  it('表紙フォルダの画像だけを返す', () => {
    expect(gas.post('売り子', 'cover', { id: 'f1' }).data).toMatchObject({ type: 'image/png', base64: 'AAAA' })
    expect(gas.post('売り子', 'cover', { id: 'f2' }).ok).toBe(false)
    expect(gas.post('売り子', 'cover', { id: 'ほかのファイル' }).ok).toBe(false)
  })
})
