import type { MasterItem, ResearchStatus } from './types'

// 分類マスタ（設計書 v2.3 第①章 1.2 の確定内容）
// システム提供・ユーザー追加不可

export const GENRES: MasterItem[] = [
  { code: 'washoku', label: '和食', sortOrder: 1 },
  { code: 'yoshoku', label: '洋食', sortOrder: 2 },
  { code: 'italian', label: 'イタリアン', sortOrder: 3 },
  { code: 'french', label: 'フレンチ', sortOrder: 4 },
  { code: 'chuka', label: '中華', sortOrder: 5 },
  { code: 'asian_ethnic', label: 'アジア・エスニック', sortOrder: 6 },
  { code: 'korean', label: '韓国料理', sortOrder: 7 },
  { code: 'other', label: 'その他', sortOrder: 8 },
]

export const DISH_TYPES: MasterItem[] = [
  { code: 'main', label: '主菜', sortOrder: 1 },
  { code: 'side', label: '副菜', sortOrder: 2 },
  { code: 'staple', label: '主食', sortOrder: 3 },
  { code: 'soup', label: 'スープ・汁物', sortOrder: 4 },
  { code: 'sauce', label: 'ソース・ドレッシング', sortOrder: 5 },
  { code: 'appetizer', label: '前菜', sortOrder: 6 },
  { code: 'dessert', label: 'デザート', sortOrder: 7 },
  { code: 'snack', label: '軽食・おつまみ', sortOrder: 8 },
  { code: 'other', label: 'その他', sortOrder: 9 },
]

export const COOKING_METHODS: MasterItem[] = [
  { code: 'grill', label: '焼く', sortOrder: 1 },
  { code: 'oven', label: 'オーブン調理', sortOrder: 2 },
  { code: 'stir_fry', label: '炒める', sortOrder: 3 },
  { code: 'simmer', label: '煮る', sortOrder: 4 },
  { code: 'boil', label: '茹でる', sortOrder: 5 },
  { code: 'deep_fry', label: '揚げる', sortOrder: 6 },
  { code: 'pan_fry', label: '揚げ焼き', sortOrder: 7 },
  { code: 'steam', label: '蒸す', sortOrder: 8 },
  { code: 'microwave', label: '電子レンジ調理', sortOrder: 9 },
  { code: 'no_heat', label: '非加熱', sortOrder: 10 },
  { code: 'other', label: 'その他', sortOrder: 11 },
]

export const RESEARCH_STATUSES: { value: ResearchStatus; label: string }[] = [
  { value: 'researching', label: '研究中' },
  { value: 'established', label: '完成・定番' },
  { value: 'paused', label: '休止' },
]

export function genreLabel(code: string | null): string | null {
  if (!code) return null
  return GENRES.find((g) => g.code === code)?.label ?? code
}

export function dishTypeLabel(code: string | null): string | null {
  if (!code) return null
  return DISH_TYPES.find((g) => g.code === code)?.label ?? code
}

export function methodLabel(code: string): string {
  return COOKING_METHODS.find((g) => g.code === code)?.label ?? code
}

export function researchStatusLabel(status: ResearchStatus): string {
  return RESEARCH_STATUSES.find((s) => s.value === status)?.label ?? status
}
