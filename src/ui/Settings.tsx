import { useEffect, useState } from 'react'
import { parseBackup } from '../db/backup'
import type { AppData } from '../db/db'
import { unsavedSales, type Store } from '../store'
import { formatTime, useAsk } from './common'
import { SheetSync } from './SheetSync'

const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

/** 保存できたらtrue。共有画面を閉じた場合はfalse。 */
async function deliver(file: File): Promise<boolean> {
  // iPhoneのホーム画面アプリでは共有メニューから「ファイルに保存」する
  if (isIos && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return true
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return false
      throw e
    }
  }
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return true
}

export function Settings({ store, data, updateReady, applyUpdate }: {
  store: Store; data: AppData; updateReady: boolean; applyUpdate: () => void
}) {
  const ask = useAsk()
  const [message, setMessage] = useState('')
  const [persisted, setPersisted] = useState<boolean | null>(null)
  const [offline, setOffline] = useState(false)
  const unsaved = unsavedSales(data)
  const viewer = data.syncConfig?.role === 'viewer'

  useEffect(() => {
    navigator.storage?.persisted?.().then(setPersisted).catch(() => setPersisted(null))
    navigator.serviceWorker?.ready.then(() => setOffline(true)).catch(() => {})
  }, [])

  const backup = async () => {
    const at = new Date().toISOString()
    try {
      const content = JSON.stringify(await store.createBackup(at))
      const stamp = new Date().toLocaleString('sv-SE').replace(/[-:]/g, '').replace(' ', '-')
      const delivered = await deliver(new File([content], `teamix-backup-${stamp}.json`, { type: 'application/json' }))
      if (!delivered) return
      // 書き出しを始めただけでは保存できたと分からないので、本人の確認を待つ
      const found = await ask({ title: 'ファイルの確認', body: '保存先に、今の時刻のバックアップファイルがありますか？', ok: 'ファイルを確認した' })
      if (!found) setMessage('ファイルを確認できるまで、バックアップ済みにはしません。')
      else if (await store.markBackup(at)) setMessage('バックアップを記録しました。')
    } catch (e) {
      setMessage(`バックアップを書き出せませんでした（${e instanceof Error ? e.message : String(e)}）`)
    }
  }

  const restore = async (file: File | undefined) => {
    if (!file) return
    try {
      const content = parseBackup(await file.text())
      const ok = await ask({
        title: 'バックアップの復元',
        body: `${formatTime(content.exportedAt)}のデータ（商品${content.products.length}件、イベント${content.events.length}件、会計${content.sales.length}件）に置き換えます。今の端末のデータ（会計${data.sales.length}件）は消えます。`,
        ok: '置き換えて復元',
      })
      if (ok && await store.restore(content)) setMessage('復元しました。')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e))
    }
  }

  const erase = async () => {
    const ok = await ask({
      title: '全データの削除',
      body: `商品、イベント、会計${data.sales.length}件をこの端末から削除します。元に戻せません。${data.syncConfig ? '共有シートの記録は消えません。' : ''}${unsaved > 0 ? `バックアップしていない会計が${unsaved}件あります。` : ''}`,
      ok: 'すべて削除',
    })
    if (ok && await store.clearAll()) setMessage('すべて削除しました。')
  }

  return (
    <div className="page">
      <h1>設定</h1>
      {message && <p className="message" role="status">{message}</p>}

      <SheetSync store={store} />

      {!viewer && <>
      <h2>バックアップ</h2>
      <p>{data.lastBackupAt ? `最後の書き出し：${formatTime(data.lastBackupAt)}` : 'まだ書き出していません。'}{unsaved > 0 && `　バックアップしていない会計：${unsaved}件`}</p>
      <p className="hint">イベント当日は、昼と終了後に書き出してください。</p>
      <button type="button" className="primary wide" onClick={backup}>バックアップを書き出す</button>
      {data.syncConfig ? <p className="hint">バックアップからの復元は、共有シートの接続を解除してから行えます。</p> : <label className="field">バックアップから復元
        <input type="file" accept=".json,application/json" onChange={(e) => { restore(e.target.files?.[0]); e.target.value = '' }} />
      </label>}

      </>}

      <h2>端末の状態</h2>
      <ul className="status">
        <li>オフライン起動：{offline ? '準備完了' : '準備できていません'}</li>
        <li>保存データの保護：{persisted ? '有効' : '未設定（ホーム画面に追加してください）'}</li>
      </ul>
      {updateReady && <button type="button" className="primary wide" onClick={applyUpdate}>新しい版に更新</button>}

      {!viewer && <h2>試用と初期化</h2>}
      {viewer ? null : !data.syncConfig && data.products.length === 0 && data.events.length === 0 && data.sales.length === 0
        ? <button type="button" className="wide" onClick={store.loadSample}>架空データで試す</button>
        : <button type="button" className="danger wide" onClick={erase}>全データを削除</button>}
      <p className="hint">TeaMIX Register {__APP_VERSION__}</p>
    </div>
  )
}
