import { soldStock } from '../domain/calc'
import { parseCount } from '../domain/number'
import type { Component, EventInfo, EventItem, Product, ProductKind, Sale } from '../domain/types'

/** シートの値。検査前なのですべて文字列。 */
export interface RawItem {
  row: number; id: string; event: string; name: string; kind: string; price: string
  broughtIn: string; sellable: string; parts: string; cover: string
}
export interface RawCatalog {
  events: { row: number; id: string; name: string; date: string }[]
  items: RawItem[]
  covers: { id: string; name: string; updated: string }[]
}
export interface Catalog { products: Product[]; events: EventInfo[]; eventItems: EventItem[] }
export type LocalData = Catalog & { sales: Sale[] }
export interface CoverTask { productId: string; fileId: string; coverKey: string; name: string }
export interface BuiltCatalog { errors: string[]; warnings: string[]; catalog: Catalog; covers: CoverTask[] }

const KINDS: Record<string, ProductKind> = { '': 'single', 単品: 'single', 'セット（在庫共有）': 'sharedSet', 'セット（袋詰め済み）': 'independentSet' }

const fileKey = (name: string) => name.normalize('NFC').trim().toLowerCase()
const withoutExtension = (name: string) => name.replace(/\.[^.]+$/, '')

/** 「本A×1、本B×2」を読む。商品名そのものと一致すれば1つとみなす。 */
function parseParts(text: string, names: Set<string>): { name: string; qty: number }[] {
  return text.split(/[、,，\n]/).map((s) => s.trim()).filter(Boolean).map((part) => {
    if (names.has(part)) return { name: part, qty: 1 }
    const match = /^(.+?)(?:\s*[×✕＊*]\s*|\s+[xXｘ]\s*)([0-9０-９]+)$/.exec(part)
    return match ? { name: match[1]!.trim(), qty: parseCount(match[2]!) ?? 0 } : { name: part, qty: 1 }
  })
}

/** シートの一覧を検査し、アプリのデータに変換する。errorsがあれば反映しない。 */
export function buildCatalog(raw: RawCatalog, local: LocalData): BuiltCatalog {
  const errors: string[] = []
  const warnings: string[] = []
  const events = new Map<string, EventInfo>()
  const eventByName = new Map<string, EventInfo>()
  for (const e of raw.events) {
    const where = `「イベント」${e.row}行目「${e.name}」`
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date.replaceAll('/', '-')) || Number.isNaN(Date.parse(e.date.replaceAll('/', '-')))) errors.push(`${where}：開催日を日付で入力してください`)
    if (eventByName.has(e.name)) errors.push(`${where}：同じ名前のイベントがあります`)
    else if (events.has(e.id)) errors.push(`${where}：行を写した場合は、イベントIDを空にしてください`)
    const event = { id: e.id, name: e.name, date: e.date.replaceAll('/', '-'), showStock: local.events.find((x) => x.id === e.id)?.showStock ?? true, hidden: false }
    events.set(e.id, event)
    eventByName.set(e.name, event)
  }
  if (raw.items.length === 0) errors.push('「頒布物」に商品がありません')

  const names = new Set(raw.items.map((i) => i.name))
  const idByName = new Map<string, string>()
  const products = new Map<string, Product>()
  const eventItems: EventItem[] = []
  const covers = new Map<string, CoverTask>()
  const coverFiles = new Map<string, RawCatalog['covers'][number]>()
  for (const file of raw.covers) {
    if (!coverFiles.has(fileKey(withoutExtension(file.name)))) coverFiles.set(fileKey(withoutExtension(file.name)), file)
    coverFiles.set(fileKey(file.name), file)
  }
  for (const item of raw.items) if (!idByName.has(item.name)) idByName.set(item.name, item.id)

  for (const item of raw.items) {
    const fail = (text: string) => { errors.push(`「頒布物」${item.row}行目「${item.name}」：${text}`) }
    const event = eventByName.get(item.event)
    if (!event) fail(`イベント「${item.event}」が「イベント」シートにありません`)
    const kind = KINDS[item.kind]
    if (!kind) { fail(`種類「${item.kind}」は使えません`); continue }
    if (idByName.get(item.name) !== item.id) fail('同じ商品名に違う商品IDが付いています')

    const components: Component[] = []
    if (kind !== 'single') {
      const parts = parseParts(item.parts, names)
      if (parts.length === 0) fail('セット内容を入力してください')
      for (const part of parts) {
        const source = raw.items.find((i) => i.name === part.name)
        if (!source || KINDS[source.kind] !== 'single') fail(`セット内容の「${part.name}」が単品の商品にありません`)
        else if (part.qty === 0) fail(`セット内容の「${part.name}」の数を確認してください`)
        else if (components.some((c) => c.productId === source.id)) fail(`セット内容に「${part.name}」が重複しています`)
        else components.push({ productId: source.id, qty: part.qty })
        if (kind === 'sharedSet' && source && !raw.items.some((i) => i.name === part.name && i.event === item.event)) fail(`「${part.name}」を同じイベントにも登録してください`)
      }
    }

    const known = products.get(item.id)
    if (known && known.name !== item.name) fail('ほかの商品と同じ商品IDです。行を写した場合は、商品IDを空にしてください')
    else if (known && (known.kind !== kind || JSON.stringify(known.components) !== JSON.stringify(components))) fail('イベントごとに種類やセット内容を変えることはできません')
    const saved = local.products.find((p) => p.id === item.id)
    if (!known) {
      products.set(item.id, {
        id: item.id, name: item.name, kind, components, hidden: false, createdAt: `sheet-${String(item.row).padStart(5, '0')}`,
        ...(saved?.image ? { image: saved.image } : {}), ...(saved?.coverKey ? { coverKey: saved.coverKey } : {}),
      })
    }
    if (item.cover) {
      const file = coverFiles.get(fileKey(item.cover))
      if (!file) warnings.push(`「${item.name}」の表紙「${item.cover}」が「表紙」フォルダに見つかりません`)
      else if (saved?.coverKey !== `${file.id}:${file.updated}` || !saved.image) covers.set(item.id, { productId: item.id, fileId: file.id, coverKey: `${file.id}:${file.updated}`, name: item.name })
    }

    const sellable = kind !== 'single' || item.sellable !== 'しない'
    const price = parseCount(item.price) ?? (sellable || item.price ? null : 0)
    const broughtIn = kind === 'sharedSet' ? 0 : parseCount(item.broughtIn)
    if (price === null) fail('価格を0以上の整数で入力してください')
    if (broughtIn === null) fail('搬入数を0以上の整数で入力してください')
    if (!event || price === null || broughtIn === null) continue
    if (eventItems.some((i) => i.eventId === event.id && i.productId === item.id)) fail('同じイベントに重複しています')
    const sold = soldStock(local.sales, event.id).get(item.id) ?? 0
    if (kind !== 'sharedSet' && sold > broughtIn) fail(`すでに${sold}点売れています。搬入数はそれ以上にしてください`)
    eventItems.push({ eventId: event.id, productId: item.id, price, broughtIn, sellable })
  }

  // 会計の記録があるものは、一覧から消えても集計のために残す
  const recorded = new Map<string, Set<string>>()
  for (const sale of local.sales) {
    const used = recorded.get(sale.eventId) ?? new Set<string>()
    for (const line of sale.lines) {
      used.add(line.productId)
      if (products.has(line.productId) && products.get(line.productId)!.kind !== line.kind) errors.push(`「${line.name}」は会計の記録があるため、種類は変えられません`)
      if (events.has(sale.eventId) && !eventItems.some((i) => i.eventId === sale.eventId && i.productId === line.productId)) errors.push(`「${line.name}」は会計の記録があるため、一覧から外せません`)
    }
    recorded.set(sale.eventId, used)
  }
  for (const event of local.events) if (!events.has(event.id) && recorded.has(event.id)) events.set(event.id, { ...event, hidden: true })
  for (const item of local.eventItems) {
    if (!eventByName.has(events.get(item.eventId)?.name ?? '') && recorded.get(item.eventId)?.has(item.productId)) eventItems.push(item)
  }
  const usedIds = new Set([...recorded.values()].flatMap((s) => [...s]))
  for (const product of local.products) if (!products.has(product.id) && usedIds.has(product.id)) products.set(product.id, { ...product, hidden: true })

  return { errors: [...new Set(errors)], warnings, catalog: { products: [...products.values()], events: [...events.values()], eventItems }, covers: [...covers.values()] }
}

const yen = (n: number) => `${n.toLocaleString('ja-JP')}円`

/** 反映前に見せる変更点。 */
export function describeChanges(before: Catalog, after: Catalog): string[] {
  const lines: string[] = []
  const shown = (c: Catalog) => c.events.filter((e) => !e.hidden)
  for (const event of shown(after)) {
    const old = before.events.find((e) => e.id === event.id && !e.hidden)
    if (!old) lines.push(`イベント「${event.name}」を追加（${event.date}）`)
    else if (old.name !== event.name || old.date !== event.date) lines.push(`イベント「${old.name}」（${old.date}）→「${event.name}」（${event.date}）`)
  }
  for (const product of after.products.filter((p) => !p.hidden)) {
    const old = before.products.find((p) => p.id === product.id)
    if (!old) continue
    if (old.name !== product.name) lines.push(`「${old.name}」→「${product.name}」に名前を変更`)
    if (old.kind !== product.kind || JSON.stringify(old.components) !== JSON.stringify(product.components)) lines.push(`「${product.name}」：種類またはセット内容を変更`)
  }
  const label = (c: Catalog, i: EventItem) => `${c.events.find((e) => e.id === i.eventId)?.name}「${c.products.find((p) => p.id === i.productId)?.name}」`
  const same = (a: EventItem) => (b: EventItem) => a.eventId === b.eventId && a.productId === b.productId
  for (const item of after.eventItems) {
    const old = before.eventItems.find(same(item))
    const stock = after.products.find((p) => p.id === item.productId)?.kind === 'sharedSet' ? '' : `、搬入数${item.broughtIn}`
    if (!old) { lines.push(`${label(after, item)}を追加（${yen(item.price)}${stock}）`); continue }
    const parts: string[] = []
    if (old.price !== item.price) parts.push(`価格 ${yen(old.price)}→${yen(item.price)}`)
    if (old.broughtIn !== item.broughtIn) parts.push(`搬入数 ${old.broughtIn}→${item.broughtIn}`)
    if (old.sellable !== item.sellable) parts.push(item.sellable ? '単品でも売る' : '単品では売らない')
    if (parts.length > 0) lines.push(`${label(after, item)}：${parts.join('、')}`)
  }
  for (const item of before.eventItems) if (!after.eventItems.some(same(item))) lines.push(`${label(before, item)}を外す`)
  for (const event of shown(before)) if (!shown(after).some((e) => e.id === event.id)) lines.push(`イベント「${event.name}」を外す`)
  return lines
}
