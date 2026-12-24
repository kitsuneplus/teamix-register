import { useState, type FormEvent } from 'react'
import type { AppData } from '../db/db'
import { soldStock } from '../domain/calc'
import type { EventInfo, EventItem } from '../domain/types'
import { newId, type Store } from '../store'
import { KIND_LABEL, Modal, parseCount, useAsk } from './common'

export function Events({ store, data }: { store: Store; data: AppData }) {
  const ask = useAsk()
  const [editing, setEditing] = useState<EventInfo | null>(null)
  const create = () => setEditing({ id: newId(), name: '', date: '', showStock: true, hidden: false })
  const select = async (event: EventInfo) => {
    if (data.cart && !(await ask({ title: 'イベントの切替', body: '入力中の会計は消えます。切り替えますか？', ok: '切り替える' }))) return
    await store.selectEvent(event.id)
  }
  return (
    <div className="page">
      <div className="page-head"><h1>イベント</h1>{!data.syncConfig && <button type="button" className="primary" onClick={create}>イベントを追加</button>}</div>
      {data.syncConfig && <p className="hint">接続中は、共有シートの「イベント」と「頒布物」で編集して「同期する」を押します。</p>}
      {data.events.length === 0 && !data.syncConfig && <p className="hint">イベントを追加して、売る商品と価格、搬入数を登録します。</p>}
      <ul className="cards">
        {data.events.map((e) => {
          const active = e.id === data.currentEventId
          return (
            <li key={e.id} className={e.hidden ? 'canceled' : ''}>
              <div className="card-main">
                <strong>{e.name}</strong> {active && <span className="tag">{data.syncConfig?.role === 'viewer' ? '表示中' : 'レジで使用中'}</span>}
                <p className="sub">{e.date}{e.hidden && '、非表示'}</p>
                <label className="check"><input type="checkbox" checked={e.showStock} onChange={(ev) => store.setShowStock(e, ev.target.checked)} />レジに残数を表示</label>
              </div>
              <div className="card-actions">
                {!active && !e.hidden && <button type="button" onClick={() => select(e)}>{data.syncConfig?.role === 'viewer' ? '状況を見る' : 'レジで使う'}</button>}
                {!data.syncConfig && <button type="button" onClick={() => setEditing(e)}>編集</button>}
              </div>
            </li>
          )
        })}
      </ul>
      {editing && <EventForm key={editing.id} store={store} data={data} initial={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

interface Row { on: boolean; price: string; broughtIn: string; sellable: boolean }

function EventForm({ store, data, initial, onClose }: { store: Store; data: AppData; initial: EventInfo; onClose: () => void }) {
  const saved = new Map(data.eventItems.filter((i) => i.eventId === initial.id).map((i) => [i.productId, i]))
  const products = data.products.filter((p) => !p.hidden || saved.has(p.id))
  const [draft, setDraft] = useState(initial)
  const [rows, setRows] = useState<Record<string, Row>>(() => Object.fromEntries(products.map((p) => {
    const item = saved.get(p.id)
    return [p.id, { on: !!item, price: item ? String(item.price) : '', broughtIn: item ? String(item.broughtIn) : '', sellable: item?.sellable ?? true }]
  })))
  const [message, setMessage] = useState('')

  const exists = data.events.some((e) => e.id === initial.id)
  const sold = soldStock(data.sales, initial.id)
  const recorded = new Set(data.sales.filter((s) => s.eventId === initial.id).flatMap((s) => s.lines.map((l) => l.productId)))
  const update = (id: string, patch: Partial<Row>) => setRows((r) => ({ ...r, [id]: { ...r[id]!, ...patch } }))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const name = draft.name.trim()
    if (!name || !draft.date) return setMessage('イベント名と開催日を入力してください。')
    const items: EventItem[] = []
    for (const p of products) {
      const row = rows[p.id]!
      const soldCount = sold.get(p.id) ?? 0
      if (!row.on) {
        if (soldCount > 0 || recorded.has(p.id)) return setMessage(`「${p.name}」は会計の記録があるため外せません。`)
        continue
      }
      const sellable = p.kind !== 'single' || row.sellable
      const price = sellable ? parseCount(row.price) : (parseCount(row.price) ?? 0)
      if (price === null) return setMessage(`「${p.name}」の価格を0以上の整数で入力してください。`)
      const broughtIn = p.kind === 'sharedSet' ? 0 : parseCount(row.broughtIn)
      if (broughtIn === null) return setMessage(`「${p.name}」の搬入数を0以上の整数で入力してください。`)
      if (p.kind !== 'sharedSet' && broughtIn < soldCount) return setMessage(`「${p.name}」はすでに${soldCount}点売れています。搬入数はそれ以上にしてください。`)
      const missing = p.kind === 'sharedSet' && p.components.find((c) => !rows[c.productId]?.on)
      if (missing) {
        const part = data.products.find((x) => x.id === missing.productId)?.name ?? '構成品'
        return setMessage(`「${p.name}」を売るには「${part}」の搬入登録も必要です。`)
      }
      items.push({ eventId: initial.id, productId: p.id, price, broughtIn, sellable })
    }
    if (await store.saveEvent({ ...draft, name }, items)) onClose()
  }

  return (
    <Modal title={exists ? 'イベントの編集' : 'イベントの追加'} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="field">イベント名<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
        <label className="field">開催日<input type="date" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} /></label>
        <fieldset>
          <legend>持っていく商品</legend>
          {products.length === 0 && <p className="hint">先に「商品」で商品を追加してください。</p>}
          {products.map((p) => {
            const row = rows[p.id]!
            return (
              <div key={p.id} className="event-row">
                <label className="check"><input type="checkbox" checked={row.on} onChange={(e) => update(p.id, { on: e.target.checked })} />
                  <span>{p.name}<small>{KIND_LABEL[p.kind]}</small></span></label>
                {row.on && (
                  <div className="event-inputs">
                    <label className="field">価格（円）<input inputMode="numeric" value={row.price} onChange={(e) => update(p.id, { price: e.target.value })} /></label>
                    {p.kind === 'sharedSet'
                      ? <p className="hint">在庫は単品と共有</p>
                      : <label className="field">搬入数<input inputMode="numeric" value={row.broughtIn} onChange={(e) => update(p.id, { broughtIn: e.target.value })} /></label>}
                    {p.kind === 'single' && <label className="check"><input type="checkbox" checked={row.sellable} onChange={(e) => update(p.id, { sellable: e.target.checked })} />単品でも売る</label>}
                  </div>
                )}
              </div>
            )
          })}
        </fieldset>
        {exists && initial.id !== data.currentEventId && <label className="check"><input type="checkbox" checked={draft.hidden} onChange={(e) => setDraft({ ...draft, hidden: e.target.checked })} />終了したイベントとして非表示にする</label>}
        {message && <p className="message" role="alert">{message}</p>}
        <button className="primary wide">イベントを保存</button>
      </form>
    </Modal>
  )
}
