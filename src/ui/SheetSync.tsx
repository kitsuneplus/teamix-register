import { useState, type FormEvent } from 'react'
import type { AppData } from '../db/db'
import { eventSummary, remaining } from '../domain/calc'
import type { EventInfo } from '../domain/types'
import type { Store } from '../store'
import { holdsDuty, parseConnectCode } from '../sync/sync'
import { formatTime, Modal, useAsk, yen } from './common'

/** 送信状態の短い表示。シートで確認できていない会計があれば「同期済み」とは言わない。 */
export function syncLabel(store: Store): [string, string] {
  const config = store.data?.syncConfig
  if (!config) return ['未接続', '端末に保存']
  if (config.role === 'viewer') {
    const at = store.data?.shared?.lastSyncAt
    return ['閲覧のみ', store.sync.error ? '更新できません' : at ? `${formatTime(at)}時点` : 'まだ売上なし']
  }
  if (store.pending > 0) return store.sync.sending ? ['送信中', `残り${store.pending}件`] : [`未送信${store.pending}件`, '端末に保存済み']
  return store.data!.sales.length > 0 ? ['同期済み', 'シートに記録'] : ['接続済み', '会計待ち']
}

/** 接続中だけ表示する、手動の同期ボタンと状態。 */
export function SyncButton({ store }: { store: Store }) {
  const config = store.data?.syncConfig
  if (!config) return null
  return (
    <div className="sync-now">
      <p role="status">{syncLabel(store).join('、')}</p>
      <button type="button" disabled={store.busy || store.sync.sending} onClick={store.syncNow}>{store.busy ? '同期中…' : '同期する'}</button>
      {store.sync.error && (config.role === 'viewer' || store.pending > 0) && (
        <p className="message">{store.sync.error}。{config.role === 'viewer' ? '前回の内容を表示しています。' : '会計は端末に残っており、自動でも送り直します。'}</p>
      )}
    </div>
  )
}

/** 同期の結果。頒布物の変更は、確認してから反映する。 */
export function ReviewModal({ store }: { store: Store }) {
  const { review } = store
  if (!review) return null
  const warnings = 'warnings' in review ? review.warnings ?? [] : []
  const lines = (review.kind === 'errors' ? review.errors : review.changes) ?? []
  const title = { notice: '同期', errors: '頒布物の一覧を直してください', changes: '頒布物の変更' }[review.kind]
  return (
    <Modal title={title} onClose={store.closeReview}>
      {review.kind === 'notice' && <p>{review.text}</p>}
      {review.kind === 'errors' && <p>共有シートの次の誤りを直してください。直すまで、頒布物の変更は反映されず、新しく会計を始めることもできません。</p>}
      {lines.length > 0 && <ul className="review">{lines.map((line) => <li key={line}>{line}</li>)}</ul>}
      {warnings.length > 0 && <ul className="review warn">{warnings.map((line) => <li key={line}>{line}</li>)}</ul>}
      {review.kind === 'changes' && <button type="button" className="primary wide" disabled={store.busy} onClick={() => store.applyReview(review.raw, review.from)}>{store.busy ? '反映中…' : 'この内容を反映'}</button>}
    </Modal>
  )
}

/** 会計担当でない端末のレジ画面。 */
export function DutyPanel({ store, data }: { store: Store; data: AppData }) {
  const ask = useAsk()
  const holder = data.shared?.holder
  const other = holder && holder.device !== data.syncConfig?.device ? holder : null
  const takeOver = async () => {
    const ok = await ask({
      title: '会計の引き継ぎ',
      body: `${other?.name}さんの端末が故障した場合などに使います。その端末にだけ残っている会計は、残数に含まれません。相手の端末で会計を続けていないか確認してください。`,
      ok: '引き継いで始める',
    })
    if (ok) await store.startRegister(true)
  }
  return (
    <div className="empty">
      {other
        ? <p>{other.name}さんが会計中です（{formatTime(other.since)}から）。交代するときは、相手の端末の「設定」で「会計を終える」を押してもらってください。</p>
        : <p>会計を始めると、共有シートの売上と残数を引き継ぎます。始めた後は圏外でも会計できます。</p>}
      <button type="button" className="primary" disabled={store.busy} onClick={() => store.startRegister()}>{store.busy ? '確認中…' : '会計を始める'}</button>
      {other && <button type="button" className="danger" disabled={store.busy} onClick={takeOver}>相手の端末が使えないので引き継ぐ</button>}
    </div>
  )
}

/** 閲覧の人が見る、イベントの状況。 */
export function Status({ store, data, event }: { store: Store; data: AppData; event: EventInfo }) {
  const summary = eventSummary(data.sales, event.id)
  const left = remaining({ eventId: event.id, products: data.products, items: data.eventItems, sales: data.sales })
  const items = data.products.filter((p) => data.eventItems.some((i) => i.eventId === event.id && i.productId === p.id))
  const holder = data.shared?.holder
  return (
    <div className="page">
      <h1>{event.name}の状況</h1>
      <SyncButton store={store} />
      <p className="headline"><strong>{yen(summary.total)}</strong><span>{summary.count}会計</span></p>
      <p className="hint">{holder ? `会計担当：${holder.name}さん` : '会計担当はいません'}。圏外の間の会計は、電波が戻るまで反映されません。</p>
      <table>
        <thead><tr><th>商品</th><th>販売数</th><th>残数</th></tr></thead>
        <tbody>
          {items.map((p) => (
            <tr key={p.id}><td>{p.name}</td><td>{summary.items.find((i) => i.productId === p.id)?.qty ?? 0}</td><td>{p.kind === 'sharedSet' ? '単品と共有' : left.get(p.id)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function SheetSync({ store }: { store: Store }) {
  const ask = useAsk()
  const [code, setCode] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [message, setMessage] = useState('')
  const config = store.data?.syncConfig

  const connect = async (e: FormEvent) => {
    e.preventDefault()
    const target = parseConnectCode(code)
    if (!target) return setMessage('接続コードの形が違います。受け取った文字を最初から最後まで貼り付けてください。')
    setConnecting(true)
    setMessage('接続を確認しています…')
    const error = await store.connectSheet(target.url, target.key)
    setConnecting(false)
    setMessage(error ? `接続できませんでした。${error}` : '')
    if (!error) {
      setCode('')
      await store.syncNow()
    }
  }

  const disconnect = async () => {
    const ok = await ask({
      title: '接続の解除',
      body: config?.role === 'viewer'
        ? 'この端末に控えた共有データを消して、接続を解除します。シートの記録は消えません。'
        : `シートとの同期を止め、この端末だけで会計する状態に戻します。端末とシートの記録は消えません。${store.pending > 0 ? `未送信の会計が${store.pending}件あります。` : ''}`,
      ok: '接続を解除',
    })
    if (ok && await store.disconnectSheet()) setMessage('接続を解除しました。')
  }

  return (
    <>
      <h2>Googleスプレッドシート</h2>
      {message && <p className="message" role="status">{message}</p>}
      {config ? (
        <>
          <p>{config.name}さん（{config.role === 'viewer' ? '閲覧' : '会計'}）として接続中</p>
          <SyncButton store={store} />
          {holdsDuty(config, store.data?.shared) && <button type="button" className="wide" disabled={store.busy} onClick={store.endRegister}>会計を終える</button>}
          <button type="button" className="danger wide" disabled={store.busy} onClick={disconnect}>接続を解除</button>
        </>
      ) : (
        <form className="sync-form" onSubmit={connect}>
          <p className="hint">接続すると、売上と頒布物を共有シートで管理できます。架空データは消えます。</p>
          <label className="field">接続コード<input type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <button className="wide" disabled={connecting}>接続する</button>
        </form>
      )}
    </>
  )
}
