import { useState, type FormEvent } from 'react'
import type { Store } from '../store'
import { isGasUrl } from '../sync/sync'
import { useAsk } from './common'

/** 送信状態の短い表示。シートで確認できていない会計があれば「同期済み」とは言わない。 */
export function syncLabel(store: Store): [string, string] {
  if (!store.data?.syncConfig) return ['未接続', '端末に保存']
  if (store.pending === 0) return store.data.sales.length > 0 ? ['同期済み', 'シートに記録'] : ['接続済み', '会計待ち']
  return store.sync.sending ? ['送信中', `残り${store.pending}件`] : [`未送信${store.pending}件`, '端末に保存済み']
}

/** 接続中だけ表示する、手動の同期ボタンと状態。 */
export function SyncButton({ store }: { store: Store }) {
  if (!store.data?.syncConfig) return null
  return (
    <div className="sync-now">
      <p role="status">{syncLabel(store).join('、')}</p>
      <button type="button" disabled={store.sync.sending} onClick={store.syncNow}>同期する</button>
      {store.sync.error && store.pending > 0 && <p className="message">送信できませんでした。{store.sync.error}。会計は端末に残っており、自動でも送り直します。</p>}
    </div>
  )
}

export function SheetSync({ store }: { store: Store }) {
  const ask = useAsk()
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const config = store.data?.syncConfig

  const connect = async (e: FormEvent) => {
    e.preventDefault()
    const next = { url: url.trim(), key: key.trim() }
    if (!isGasUrl(next.url)) return setMessage('URLは「https://script.google.com/macros/s/」で始まり「/exec」で終わるものを貼り付けてください。')
    if (!next.key) return setMessage('秘密キーを貼り付けてください。')
    setBusy(true)
    setMessage('接続を確認しています…')
    const error = await store.connectSheet(next)
    setBusy(false)
    setMessage(error ? `接続できませんでした。${error}` : '接続しました。')
    if (!error) {
      setUrl('')
      setKey('')
    }
  }

  const disconnect = async () => {
    const ok = await ask({
      title: '連携の解除',
      body: `シートへの送信を止めます。端末とシートの記録は消えません。${store.pending > 0 ? `未送信の会計が${store.pending}件あります。` : ''}`,
      ok: '連携を解除',
    })
    if (ok && await store.disconnectSheet()) setMessage('連携を解除しました。会計はこれまでどおり端末に保存されます。')
  }

  return (
    <>
      <h2>Googleスプレッドシート</h2>
      {message && <p className="message" role="status">{message}</p>}
      {config ? (
        <>
          <SyncButton store={store} />
          <button type="button" className="danger wide" onClick={disconnect}>連携を解除</button>
        </>
      ) : (
        <form className="sync-form" onSubmit={connect}>
          <p className="hint">接続すると、会計を端末に保存した後、自動でシートにも記録します。</p>
          <label className="field">ウェブアプリのURL<input inputMode="url" autoComplete="off" autoCapitalize="off" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
          <label className="field">秘密キー<input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} /></label>
          <button className="wide" disabled={busy}>接続する</button>
        </form>
      )}
    </>
  )
}
