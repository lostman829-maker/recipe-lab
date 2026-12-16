// レシピ研究所 E4-3: UserDataProvider（uid単位データの提供）
// 正は承認済み詳細設計 v1.5.1 第6.2節、実装準備計画 v1.7 E4-3。
// E4-3時点では uid／generation／profile／db／readOnly／
// profileVerified を提供する。repository・syncController・
// writeCommands は E4-4〜E4-6 で追加する（未接続のものを本番機能
// として表示しない）。Context値はuidごとに作り直し、別ユーザーの
// 参照を再利用しない（App側で key={uid} 再マウントする）。

import type { ReactNode } from 'react'
import type { UserData } from '../auth/authOrchestrator'
import { UserDataContext } from './userDataContext'

export function UserDataProvider({
  value,
  children,
}: {
  value: UserData
  children: ReactNode
}) {
  return <UserDataContext.Provider value={value}>{children}</UserDataContext.Provider>
}
