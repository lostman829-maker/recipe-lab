// レシピ研究所 E4-5: Settings（アカウント／同期／ログアウトの実接続）
// 正は承認済み詳細設計 v1.5.1 第7.5節（状態表示）、第3.8節（ログアウト）、
// 実装準備計画 v1.7 E4-5。
//
// - アカウント情報、認証状態、同期状態、手動同期、ログアウト
//   （現在の端末のみ）を実接続する。同期状態のダミー文言は置き換え済み。
// - E9項目（表示名編集、削除済みレシピ復元、ローカルデータ削除）は
//   混ぜず、未接続項目を本番機能として表示しない。
// - 表示名NULLは画面上でのみ「未設定」と表示する（2026-12-17承認A。
//   自動補完・自動更新なし）。
// - 同期状態は第7.5節の区別（同期中／同期済み／未同期／同期失敗／
//   オフライン／認証確認待ち）で表示する。最終同期日時はこの起動で
//   成功した時刻だけを表示し、過去の成功日時を推測表示しない。
// - オフライン時は手動同期を無効化する（UI-E4-08）。

import { useSyncExternalStore } from 'react'
import { useAuth } from '../auth/authContext'
import { useUserData } from '../data/userDataContext'
import { formatDateTime } from '../ui'

export function Settings() {
  const { phase, email, online, manualSync, signOut } = useAuth()
  const userData = useUserData()
  const { profile, readOnly, profileVerified, syncController, dataStatus } =
    userData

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
  if (!profileVerified) {
    syncStatusText = '認証確認待ち（オフラインのため確認できていません）'
  } else if (!online) {
    syncStatusText = 'オフライン（オンラインに戻ると自動で同期します）'
  } else if (syncing) {
    syncStatusText = '同期中…'
  } else if (syncFailed) {
    syncStatusText = `同期失敗（再試行できます）${
      syncState.error ? `：${syncState.error.message}` : ''
    }`
  } else if (masterFailed) {
    syncStatusText =
      dataStatus.masterSource === 'local'
        ? '分類データを取得できませんでした。保存済みの分類で表示しています。'
        : '分類データを取得できませんでした。標準の分類で表示しています。'
  } else if (syncState.status === 'success') {
    syncStatusText = '同期済み'
  } else {
    syncStatusText = '未同期（この起動ではまだ同期できていません）'
  }

  const canManualSync = online && profileVerified && !readOnly && !syncing

  return (
    <div className="page settings-page">
      <h1 className="page-title">設定</h1>

      <section className="detail-section">
        <h2>アカウント</h2>
        <dl className="settings-list">
          <div className="settings-row">
            <dt>表示名</dt>
            <dd>{displayName}</dd>
          </div>
          <div className="settings-row">
            <dt>メールアドレス</dt>
            <dd>{email ?? '—'}</dd>
          </div>
          <div className="settings-row">
            <dt>認証状態</dt>
            <dd>
              {profileVerified
                ? 'ログイン中（認証確認済み）'
                : '認証確認待ち（オフラインのため読み取り専用で表示中）'}
            </dd>
          </div>
        </dl>
      </section>

      <section className="detail-section">
        <h2>同期状態</h2>
        <div
          className={`auth-banner home-sync-status${syncFailed ? ' home-sync-error' : ''}`}
          role={syncFailed ? 'alert' : 'status'}
          aria-live="polite"
        >
          {syncing ? (
            <span className="spinner spinner-dark" aria-hidden="true" />
          ) : null}
          {syncStatusText}
        </div>
        <dl className="settings-list">
          <div className="settings-row">
            <dt>最終同期日時</dt>
            <dd>
              {syncState.lastSuccessAt
                ? formatDateTime(syncState.lastSuccessAt)
                : '—（この起動ではまだ成功していません）'}
            </dd>
          </div>
          {syncState.appliedChanges !== null ? (
            <div className="settings-row">
              <dt>直近の同期で反映した変更</dt>
              <dd>{syncState.appliedChanges}件</dd>
            </div>
          ) : null}
        </dl>
        <div className="action-row">
          <button
            type="button"
            className="primary-btn settings-sync-button"
            disabled={!canManualSync}
            onClick={() => void manualSync()}
          >
            {syncing ? '同期中…' : '今すぐ同期する'}
          </button>
          {!online ? (
            <span className="muted">オフラインのため同期できません</span>
          ) : null}
        </div>
        <p className="muted">
          画面に戻ったとき、オンラインに戻ったときにも自動で同期します。
        </p>
      </section>

      <section className="detail-section">
        <h2>ログアウト</h2>
        <p className="muted">
          この端末だけログアウトします。この端末に保存されたデータと下書きは
          削除されません。
        </p>
        <div className="action-row">
          <button
            type="button"
            className="danger-btn settings-logout-button"
            onClick={() => void signOut()}
          >
            ログアウト
          </button>
        </div>
      </section>
    </div>
  )
}
