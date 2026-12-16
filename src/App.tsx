import { useCallback, useState } from 'react'
import { StoreProvider } from './store'
import { tabOf, type TabName, type View } from './nav'
import { Home } from './pages/Home'
import { RecipeList } from './pages/RecipeList'
import { RecipeDetail } from './pages/RecipeDetail'
import { RecipeForm } from './pages/RecipeForm'
import { VersionHistory } from './pages/VersionHistory'
import { RecordList } from './pages/RecordList'
import { RecordForm } from './pages/RecordForm'
import { RecordDetail } from './pages/RecordDetail'
import { Settings } from './pages/Settings'
import { getSupabaseClient } from './data/supabase'
import { CONFIG_ERROR_MESSAGE } from './auth/authState'

const TABS: { name: TabName; label: string; icon: string; view: View }[] = [
  { name: 'home', label: 'Home', icon: '⌂', view: { name: 'home' } },
  { name: 'recipes', label: 'Recipes', icon: '☰', view: { name: 'recipes' } },
  { name: 'records', label: 'Cooking history', icon: '✎', view: { name: 'records' } },
  { name: 'settings', label: 'Settings', icon: '⚙', view: { name: 'settings' } },
]

function Shell() {
  const [history, setHistory] = useState<View[]>([{ name: 'home' }])
  const view = history[history.length - 1]
  const activeTab = tabOf(view)

  const navigate = useCallback((v: View) => {
    setHistory((h) => [...h, v])
    window.scrollTo({ top: 0 })
  }, [])

  const goBack = useCallback(() => {
    setHistory((h) => (h.length > 1 ? h.slice(0, -1) : h))
    window.scrollTo({ top: 0 })
  }, [])

  const goTab = useCallback((v: View) => {
    setHistory([v])
    window.scrollTo({ top: 0 })
  }, [])

  let content: React.ReactNode
  switch (view.name) {
    case 'home':
      content = <Home navigate={navigate} />
      break
    case 'recipes':
      content = <RecipeList navigate={navigate} />
      break
    case 'recipeDetail':
      content = <RecipeDetail recipeId={view.recipeId} navigate={navigate} goBack={goBack} />
      break
    case 'recipeNew':
      content = <RecipeForm navigate={navigate} goBack={goBack} />
      break
    case 'recipeEdit':
      content = <RecipeForm recipeId={view.recipeId} navigate={navigate} goBack={goBack} />
      break
    case 'versionHistory':
      content = <VersionHistory recipeId={view.recipeId} navigate={navigate} goBack={goBack} />
      break
    case 'records':
      content = <RecordList navigate={navigate} />
      break
    case 'recordNew':
      content = <RecordForm recipeId={view.recipeId} navigate={navigate} goBack={goBack} />
      break
    case 'recordDetail':
      content = <RecordDetail recordId={view.recordId} navigate={navigate} goBack={goBack} />
      break
    case 'recordEdit':
      content = <RecordForm recordId={view.recordId} navigate={navigate} goBack={goBack} />
      break
    case 'settings':
      content = <Settings navigate={navigate} />
      break
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-logo">レシピ研究所</div>
        <nav>
          {TABS.map((t) => (
            <button
              key={t.name}
              type="button"
              className={activeTab === t.name ? 'nav-item on' : 'nav-item'}
              onClick={() => goTab(t.view)}
            >
              <span className="nav-icon">{t.icon}</span>
              {t.label}
            </button>
          ))}
        </nav>
      </aside>
      <main className="main">{content}</main>
      <nav className="tabbar">
        {TABS.map((t) => (
          <button
            key={t.name}
            type="button"
            className={activeTab === t.name ? 'tab-item on' : 'tab-item'}
            onClick={() => goTab(t.view)}
          >
            <span className="tab-icon">{t.icon}</span>
            <span className="tab-label">{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}

export default function App() {
  // E4-1: 設定不足時はモック画面へフォールバックせず設定エラーを表示する
  // （AUTH-16）。認証ゲート全体（ログイン画面等）は E4-2〜E4-3 で接続する。
  const supabase = getSupabaseClient()
  if (supabase.status === 'configError') {
    return (
      <div className="app-shell">
        <main className="main">
          <h1 className="page-title">レシピ研究所</h1>
          <p role="alert">{CONFIG_ERROR_MESSAGE}</p>
        </main>
      </div>
    )
  }
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  )
}
