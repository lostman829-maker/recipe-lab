// レシピ研究所 E4-3: UserDataContext（型とフック）
import { createContext, useContext } from 'react'
import type { UserData } from '../auth/authOrchestrator'

export type UserDataContextValue = UserData

export const UserDataContext = createContext<UserDataContextValue | null>(null)

export function useUserData(): UserDataContextValue {
  const value = useContext(UserDataContext)
  if (!value) throw new Error('useUserData must be used within UserDataProvider')
  return value
}
