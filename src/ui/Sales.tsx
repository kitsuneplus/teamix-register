import { useState } from 'react'
import type { AppData } from '../db/db'
import { eventSummary, workTotals, yearTotals } from '../domain/calc'
import { canSell, type Store } from '../store'
import { formatTime, useAsk, yen } from './common'
import { SyncButton } from './SheetSync'

export function Sales({ store, data }: { store: Store; data: AppData }) {
  const ask = useAsk()
  const [eventId, setEventId] = useState(data.currentEventId ?? data.events[0]?.id ?? '')
  const summary = eventSummary(data.sales, eventId)
  const sales = data.sales.filter((s) => s.eventId === eventId)
  const years = yearTotals(data.sales)
  const works = [...workTotals(data.sales)]
  const nameOf = (id: string, fallback: string) => data.products.find((p) => p.id === id)?.name ?? fallback

  const cancel = async (id: string, total: number) => {
    const ok = await ask({ title: '会計の取消', body: `${yen(total)}の会計を取り消します。在庫と集計は元に戻り、記録は残ります。`, ok: '会計を取り消す' })
    if (ok) await store.cancelSale(id)
  }

  return (
    <div className="page">
      <h1>売上</h1>
      <SyncButton store={store} />
      <label className="field">イベント
        <select value={eventId} onChange={(e) => setEventId(e.target.value)}>
          {data.events.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </label>
      <p className="headline"><strong>{yen(summary.total)}</strong><span>{summary.count}会計</span></p>

      {summary.items.length > 0 && (
        <table>
          <thead><tr><th>商品</th><th>数量</th><th>売上</th></tr></thead>
          <tbody>
            {summary.items.map((i) => <tr key={i.productId}><td>{nameOf(i.productId, i.name)}</td><td>{i.qty}</td><td>{yen(i.revenue)}</td></tr>)}
          </tbody>
        </table>
      )}

      <h2>会計の記録</h2>
      {sales.length === 0 && <p className="hint">まだ会計がありません。</p>}
      <ul className="cards">
        {sales.map((s) => (
          <li key={s.id} className={s.canceledAt ? 'canceled' : ''}>
            <div className="card-main">
              <strong>{yen(s.total)}</strong> <span className="sub">{formatTime(s.at)}</span>
              <p>{s.lines.map((l) => `${l.name}×${l.qty}`).join('、')}</p>
              <p className="sub">預かり {yen(s.received)}、釣り銭 {yen(s.change)}</p>
            </div>
            {s.canceledAt ? <span className="tag">取消済み</span> : canSell(data) && <button type="button" onClick={() => cancel(s.id, s.total)}>取消</button>}
          </li>
        ))}
      </ul>

      <h2>年間売上</h2>
      {years.length === 0 ? <p className="hint">まだ売上がありません。</p> : (
        <table>
          <thead><tr><th>年</th><th>会計数</th><th>売上</th></tr></thead>
          <tbody>{years.map((y) => <tr key={y.year}><td>{y.year}年</td><td>{y.count}</td><td>{yen(y.total)}</td></tr>)}</tbody>
        </table>
      )}

      <h2>作品別の累計頒布数</h2>
      {works.length === 0 ? <p className="hint">まだ頒布がありません。</p> : (
        <table>
          <thead><tr><th>作品</th><th>累計（セット分を含む）</th></tr></thead>
          <tbody>{works.map(([id, w]) => <tr key={id}><td>{nameOf(id, w.name)}</td><td>{w.qty}冊</td></tr>)}</tbody>
        </table>
      )}
    </div>
  )
}
