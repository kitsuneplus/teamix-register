import { useState } from 'react'
import type { AppData } from '../db/db'
import { eventSummary, stockRows, workTotals, yearTotals } from '../domain/calc'
import { canSell, type Store } from '../store'
import { formatTime, useAsk, yen } from './common'
import { SyncButton } from './SheetSync'

const RECENT = 5

export function Sales({ store, data }: { store: Store; data: AppData }) {
  const ask = useAsk()
  const [eventId, setEventId] = useState(data.currentEventId ?? data.events[0]?.id ?? '')
  const [showAll, setShowAll] = useState(false)
  const summary = eventSummary(data.sales, eventId)
  const stock = stockRows({ eventId, products: data.products, items: data.eventItems, sales: data.sales })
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
      {data.events.length > 1 && (
        <label className="field">イベント
          <select value={eventId} onChange={(e) => { setEventId(e.target.value); setShowAll(false) }}>
            {data.events.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </label>
      )}
      <p className="headline"><strong>{yen(summary.total)}</strong><span>{summary.count}会計</span></p>

      {stock.length > 0 && (
        <table className="stock">
          <thead><tr><th>商品</th><th>頒布</th><th>残り</th><th>売上</th></tr></thead>
          <tbody>
            {stock.map((r) => (
              <tr key={r.productId} className={r.setOnly ? 'set-only' : ''}>
                <td>{r.name}{r.setOnly && <small>セットのみ</small>}</td>
                <td>{r.sold}</td>
                <td className={r.left === null ? '' : r.left <= 0 ? 'out' : 'left'}>{r.left ?? '―'}</td>
                <td>{r.setOnly ? '―' : yen(r.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>会計の記録</h2>
      {sales.length === 0 && <p className="hint">まだ会計がありません。</p>}
      <ul className="cards sales">
        {(showAll ? sales : sales.slice(0, RECENT)).map((s) => (
          <li key={s.id} className={s.canceledAt ? 'canceled' : ''}>
            <div className="card-main">
              <p className="sale-head"><strong>{yen(s.total)}</strong><span className="sub">{formatTime(s.at)}{s.by && data.syncConfig && `　${s.by}さん`}</span></p>
              {s.lines.map((l) => <p key={l.productId}>{l.name}×{l.qty}</p>)}
              {s.change > 0 && <p className="sub">預かり {yen(s.received)}、釣り銭 {yen(s.change)}</p>}
            </div>
            {s.canceledAt ? <span className="tag">取消済み</span> : canSell(data) && <button type="button" onClick={() => cancel(s.id, s.total)}>取消</button>}
          </li>
        ))}
      </ul>
      {sales.length > RECENT && (
        <button type="button" onClick={() => setShowAll(!showAll)}>{showAll ? '新しい5件だけ表示' : `すべて表示（${sales.length}件）`}</button>
      )}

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
          <tbody>{works.map(([id, w]) => <tr key={id}><td>{nameOf(id, w.name)}</td><td>{w.qty}点</td></tr>)}</tbody>
        </table>
      )}
    </div>
  )
}
