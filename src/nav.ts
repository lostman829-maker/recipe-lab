export type View =
  | { name: 'home' }
  | { name: 'recipes' }
  | { name: 'records' }
  | { name: 'settings' }
  | { name: 'recipeDetail'; recipeId: string }
  | { name: 'recipeNew' }
  | { name: 'recipeEdit'; recipeId: string }
  | { name: 'versionHistory'; recipeId: string }
  | { name: 'recordNew'; recipeId: string }
  | { name: 'recordDetail'; recordId: string }
  | { name: 'recordEdit'; recordId: string }

export type TabName = 'home' | 'recipes' | 'records' | 'settings'

export function tabOf(view: View): TabName {
  switch (view.name) {
    case 'home':
      return 'home'
    case 'recipes':
    case 'recipeDetail':
    case 'recipeNew':
    case 'recipeEdit':
    case 'versionHistory':
      return 'recipes'
    case 'records':
    case 'recordNew':
    case 'recordDetail':
    case 'recordEdit':
      return 'records'
    case 'settings':
      return 'settings'
  }
}
