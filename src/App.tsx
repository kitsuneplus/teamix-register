import { useEffect, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import logo from './assets/logo-navy.png'
import { unsavedSales, useStore } from './store'
import { AskProvider } from './ui/common'
import { Events } from './ui/Events'
import { Products } from './ui/Products'
import { Register } from './ui/Register'
import { Sales } from './ui/Sales'
import { Settings } from './ui/Settings'
import { ReviewModal, Status, SyncButton, syncLabel, UpdateBanner } from './ui/SheetSync'

const TABS = [['register', 'レジ'], ['sales', '売上'], ['products', '商品'], ['events', 'イベント'], ['settings', '設定']] as const
type Tab = (typeof TABS)[number][0]

export function App() {
  const store = useStore()
  const { data, error } = store
  const [tab, setTab] = useState<Tab>('register')
  const [logoFailed, setLogoFailed] = useState(false)
  const { needRefresh: [updateReady], updateServiceWorker } = useRegisterSW()

  useEffect(() => { navigator.storage?.persist?.().catch(() => {}) }, [])

  const applyUpdate = async () => {
    // 初めて開いた画面では部品側が再読込しないため、新しい版が有効になったら自分で読み直す
    const waiting = (await navigator.serviceWorker.getRegistration())?.waiting
    if (!waiting) return window.location.reload()
    waiting.addEventListener('statechange', () => { if (waiting.state === 'activated') window.location.reload() })
    await updateServiceWorker(true)
  }

  const event = data?.events.find((e) => e.id === data.currentEventId)
  const [label, detail] = syncLabel(store)
  const viewer = data?.syncConfig?.role === 'viewer'
  const alerts = data && !viewer && !(data.syncConfig && store.pending === 0) ? unsavedSales(data) : 0

  return (
    <AskProvider>
      <div className="app">
        <header className="top">
          {logoFailed ? <strong className="logo-text">TeaMIX</strong> : <img className="logo" src={logo} alt="TeaMIX" onError={() => setLogoFailed(true)} />}
          <span className="top-event">{event?.name}</span>
          <span className="offline">{label}<small>{detail}</small></span>
        </header>
        {error && <p className="error" role="alert">{error}<button type="button" onClick={store.clearError}>閉じる</button></p>}
        <UpdateBanner store={store} />
        <main>
          {!data ? <p className="empty">読み込み中</p>
            : tab === 'sales' ? <Sales store={store} data={data} />
            : tab === 'products' ? <Products store={store} data={data} />
            : tab === 'events' ? <Events store={store} data={data} />
            : tab === 'settings' ? <Settings store={store} data={data} updateReady={updateReady} applyUpdate={applyUpdate} />
            : viewer && event ? <Status store={store} data={data} event={event} />
            : viewer ? <p className="empty">{store.sync.error ?? '共有シートを読み込んでいます'}</p>
            : event ? <Register key={event.id} store={store} data={data} event={event} />
            : data.syncConfig ? <div className="empty"><p>頒布物をまだ読み込んでいません。「同期する」を押し、内容を確かめて反映してください。</p><SyncButton store={store} /></div>
            : (
              <div className="empty">
                <p>「商品」で頒布物を登録し、「イベント」で価格と搬入数を決めると会計を始められます。</p>
                {data.products.length === 0 && data.events.length === 0 && <button type="button" onClick={store.loadSample}>架空データで試す</button>}
              </div>
            )}
        </main>
        <nav className="tabs" aria-label="画面の切替">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
              {id === 'register' && viewer ? '状況' : label}
              {id === 'settings' && (alerts > 0 || updateReady) && <span className="dot" role="img" aria-label="バックアップまたは更新があります" />}
            </button>
          ))}
        </nav>
        <ReviewModal key={store.review?.kind} store={store} />
      </div>
    </AskProvider>
  )
}
