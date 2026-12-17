// レシピ研究所 E4-4: 実データHome（Dexie読み取り専用表示）
// 正は承認済み詳細設計 v1.5.1 第7.3節（Home）、第7.5節（同期状態表示）、
// 第4.4節手順7〜8（マスタ・初回同期失敗時の表示）、実装準備計画 v1.7 E4-4。
//
// - 最近更新したレシピ／お気に入り／最近の調理記録をDexieから表示する。
// - カードは読み取り専用。クリックでモック詳細へ遷移させない（E5／E8で接続）。
// - ローカルデータがある場合は即時表示し、同期状態を併記する（UI-E4-05）。
// - ローカルデータがない状態で同期失敗した場合は、空状態と同期エラーを
//   区別して表示し、再試行できるようにする（UI-E4-06）。
// - 表示名NULLは画面上でのみ「未設定」と表示する（2026-12-17承認A。
//   DBの自動補完・自動更新は行わない）。

import { useSyncExternalStore } from 'react'
import { useAuth } from '../auth/authContext'
import { useUserData } from '../data/userDataContext'
import { useDexieQuery, type HomeRecipe } from '../data/repository'
import { formatDate, OverallRatingText } from '../ui'

function RecipeCard({ recipe, showCookingCount }: { recipe: HomeRecipe; showCookingCount?: boolean }) {
  const meta = [
    recipe.genreLabel,
    recipe.dishTypeLabel,
    ...recipe.methodLabels,
  ]
    .filter(Boolean)
    .join('・')
  return (
    <div className="card">
      <div className="card-main">
        <div className="card-title">
          {recipe.title}
          {recipe.isFavorite ? (
            <span className="home-favorite" aria-label="お気に入り">
              {' ★'}
            </span>
          ) : null}
        </div>
        <div className="card-meta">
          {meta ? `${meta} ／ ` : ''}
          {recipe.researchStatusLabel}
          {showCookingCount
            ? ` ／ 調理回数 ${recipe.cookingCount}回`
            : ` ／ 更新 ${formatDate(recipe.updatedAt)}`}
        </div>
      </div>
    </div>
  )
}

export function Home() {
  const { phase, retrySync, signOut, online } = useAuth()
  const userData = useUserData()
  const { repository, syncController, profile, readOnly, dataStatus } = userData

  const homeData = useDexieQuery(
    userData.uid,
    userData.generation,
    () => repository.getHomeData(),
    [userData.uid, userData.generation, repository],
  )
  const syncState = useSyncExternalStore(
    syncController.subscribe,
    syncController.getState,
    syncController.getState,
  )

  const displayName = profile?.displayName ?? '未設定'
  const syncing = phase === 'initialSyncing' || syncState.status === 'syncing'
  const syncFailed = syncState.status === 'failed'
  const masterFailed = dataStatus.masterError !== null

  let syncStatusText: string
  if (!online && !readOnly) {
    // 認証確認済みのままオフラインになった場合（UI-E4-08）。
    // 既存データは表示し、同期操作は無効化する。
    syncStatusText = 'オフラインです。保存済みのデータを表示しています。'
  } else if (readOnly) {
    syncStatusText = 'オフラインのため認証確認待ちです。読み取り専用で表示しています。'
  } else if (syncing) {
    syncStatusText = '同期中…'
  } else if (syncFailed) {
    syncStatusText = syncState.error?.message ?? '同期に失敗しました。もう一度お試しください。'
  } else if (masterFailed) {
    syncStatusText =
      dataStatus.masterSource === 'local'
        ? '分類データを取得できませんでした。保存済みの分類で表示しています。'
        : '分類データを取得できませんでした。標準の分類で表示しています。'
  } else if (syncState.status === 'success') {
    syncStatusText = '同期済み'
  } else {
    syncStatusText = '未同期'
  }

  const showRetry = online && !readOnly && (syncFailed || masterFailed) && !syncing

  return (
    <div className="page home-page">
      <h1 className="page-title">レシピ研究所</h1>
      <p className="home-profile">表示名：{displayName}</p>

      <div
        className={`auth-banner home-sync-status${syncFailed ? ' home-sync-error' : ''}`}
        role={syncFailed ? 'alert' : 'status'}
        aria-live="polite"
      >
        {syncing ? <span className="spinner spinner-dark" aria-hidden="true" /> : null}
        {syncStatusText}
        {showRetry ? (
          <button
            type="button"
            className="home-retry-button"
            onClick={() => void retrySync()}
          >
            もう一度同期する
          </button>
        ) : null}
      </div>

      {homeData === undefined ? (
        // ローカルデータがない初回だけスケルトンを表示する（第7.3節）。
        <div className="home-skeleton" role="status" aria-label="読み込み中">
          <div className="home-skeleton-bar" />
          <div className="home-skeleton-bar" />
          <div className="home-skeleton-bar" />
        </div>
      ) : (
        <>
          <section className="home-section">
            <div className="section-head">
              <h2>最近更新したレシピ</h2>
            </div>
            {homeData.recent.length === 0 && (
              <p className="muted">
                {syncFailed
                  ? '表示できるレシピがありません（同期できていないため、サーバーにデータがあるかは未確認です）'
                  : 'まだレシピがありません'}
              </p>
            )}
            {homeData.recent.map((recipe) => (
              <RecipeCard key={recipe.id} recipe={recipe} />
            ))}
          </section>

          <section className="home-section">
            <div className="section-head">
              <h2>お気に入り</h2>
            </div>
            {homeData.favorites.length === 0 && (
              <p className="muted">お気に入りのレシピはまだありません</p>
            )}
            {homeData.favorites.map((recipe) => (
              <RecipeCard key={recipe.id} recipe={recipe} showCookingCount />
            ))}
          </section>

          <section className="home-section">
            <div className="section-head">
              <h2>最近の調理記録</h2>
            </div>
            {homeData.recentRecords.length === 0 && (
              <p className="muted">調理記録はまだありません</p>
            )}
            {homeData.recentRecords.map((record) => (
              <div key={record.id} className="card">
                <div className="card-main">
                  <div className="card-title">{record.title}</div>
                  <div className="card-meta">
                    {formatDate(record.cookedAt)}
                    {record.versionNo !== null ? ` ／ v${record.versionNo}` : ''}
                    {' ／ '}
                    <OverallRatingText
                      auto={record.ratingOverallAuto}
                      manual={record.ratingOverallManual}
                    />
                  </div>
                </div>
              </div>
            ))}
          </section>
        </>
      )}

      <button
        type="button"
        className="login-button login-button-secondary home-logout-button"
        onClick={() => void signOut()}
      >
        ログアウト
      </button>
    </div>
  )
}
