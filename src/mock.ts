import type {
  CookingRecord,
  Ingredient,
  Recipe,
  RecipeSnapshot,
  RecipeStep,
  RecipeVersion,
  Tag,
} from './types'
import { computeAutoRating } from './types'
import { dishTypeLabel, genreLabel, methodLabel } from './masters'

// モックデータ（UIプロトタイプ用）
// スナップショットは設計書 第③章 3.1 の構造どおりに作成する。

let seq = 0
function ing(
  name: string,
  amount: number | null,
  unit: string | null,
  amountText: string | null,
  groupName: string | null = null,
): Ingredient {
  seq += 1
  return { id: `ing-${seq}`, name, amount, unit, amountText, groupName, sortOrder: seq }
}

function step(body: string, heat: string | null = null, durationSec: number | null = null): RecipeStep {
  seq += 1
  return { id: `step-${seq}`, body, heat, durationSec, sortOrder: seq }
}

export function buildSnapshot(recipe: Recipe, version: RecipeVersion, capturedAt: string): RecipeSnapshot {
  return {
    schema_version: 1,
    captured_at: capturedAt,
    recipe: {
      id: recipe.id,
      title: recipe.title,
      kind: recipe.kind,
      version_id: version.id,
      version_no: version.versionNo,
      version_note: version.note,
    },
    classification: {
      genre: recipe.genreCode
        ? { code: recipe.genreCode, label: genreLabel(recipe.genreCode) ?? recipe.genreCode }
        : null,
      dish_type: recipe.dishTypeCode
        ? { code: recipe.dishTypeCode, label: dishTypeLabel(recipe.dishTypeCode) ?? recipe.dishTypeCode }
        : null,
      methods: recipe.methodCodes.map((code) => ({ code, label: methodLabel(code) })),
    },
    ingredients: version.ingredients.map((i) => ({
      name: i.name,
      amount: i.amount,
      unit: i.unit,
      amount_text: i.amountText,
      group_name: i.groupName,
      component: null,
    })),
    steps: version.steps.map((s) => ({ body: s.body, heat: s.heat, duration_sec: s.durationSec })),
    components: [],
  }
}

// ---- タグ ----
export const initialTags: Tag[] = [
  { id: 'tag-pasta', name: 'パスタ', deletedAt: null },
  { id: 'tag-teiban', name: '定番候補', deletedAt: null },
  { id: 'tag-jitan', name: '時短', deletedAt: null },
  { id: 'tag-sauce', name: 'ソース', deletedAt: null },
  { id: 'tag-shisaku', name: '試作中', deletedAt: null },
]

// ---- レシピ1: ペペロンチーノ ----
const pepeV1: RecipeVersion = {
  id: 'r1-v1',
  recipeId: 'r1',
  versionNo: 1,
  note: '初版。市販レシピを参考にそのまま',
  createdAt: '2026-10-05T19:00:00+09:00',
  ingredients: [
    ing('スパゲッティ（1.6mm）', 100, 'g', null),
    ing('にんにく', 1, '片', null),
    ing('鷹の爪', 1, '本', null),
    ing('オリーブオイル', 30, 'ml', null),
    ing('塩（茹で湯用）', 10, 'g', null),
    ing('パセリ', null, null, '少々'),
  ],
  steps: [
    step('湯を沸かし、塩を入れてパスタを茹でる', null, 480),
    step('フライパンにオリーブオイルと潰したにんにく、鷹の爪を入れて弱火にかける', '弱火', 180),
    step('茹で汁を加えて乳化させ、茹で上がったパスタを和える', '中火', 60),
    step('パセリを散らして仕上げる'),
  ],
}
const pepeV2: RecipeVersion = {
  id: 'r1-v2',
  recipeId: 'r1',
  versionNo: 2,
  note: '辛いのが苦手なので鷹の爪を抜いた（アーリオ・オーリオとして）。にんにくを2片に増量',
  createdAt: '2026-11-02T19:30:00+09:00',
  ingredients: [
    ing('スパゲッティ（1.6mm）', 100, 'g', null),
    ing('にんにく', 2, '片', null),
    ing('オリーブオイル', 30, 'ml', null),
    ing('塩（茹で湯用）', 10, 'g', null),
    ing('パセリ', null, null, '少々'),
  ],
  steps: [
    step('湯を沸かし、塩を入れてパスタを茹でる', null, 480),
    step('フライパンにオリーブオイルと潰したにんにくを入れて弱火で香りを出す', '弱火', 180),
    step('茹で汁を加えて乳化させ、茹で上がったパスタを和える', '中火', 60),
    step('パセリを散らして仕上げる'),
  ],
}
const pepeV3: RecipeVersion = {
  id: 'r1-v3',
  recipeId: 'r1',
  versionNo: 3,
  note: '茹で湯の塩を8gに減らした。乳化は茹で汁を2回に分けて加える',
  createdAt: '2026-11-20T19:00:00+09:00',
  ingredients: [
    ing('スパゲッティ（1.6mm）', 100, 'g', null),
    ing('にんにく', 2, '片', null),
    ing('オリーブオイル', 30, 'ml', null),
    ing('塩（茹で湯用）', 8, 'g', null),
    ing('パセリ', null, null, '少々'),
  ],
  steps: [
    step('湯を沸かし、塩を入れてパスタを茹でる', null, 480),
    step('フライパンにオリーブオイルと潰したにんにくを入れて弱火で香りを出す', '弱火', 240),
    step('茹で汁をおたま半分加えて乳化させ、パスタを和える。もう半分を加えてさらに和える', '中火', 90),
    step('パセリを散らして仕上げる'),
  ],
}

// ---- レシピ2: トマトとひき肉のパスタ ----
const tomatoV1: RecipeVersion = {
  id: 'r2-v1',
  recipeId: 'r2',
  versionNo: 1,
  note: '初版。豚ひき肉を使用',
  createdAt: '2026-09-14T18:30:00+09:00',
  ingredients: [
    ing('スパゲッティ（1.8mm）', 100, 'g', null),
    ing('豚ひき肉', 80, 'g', null),
    ing('トマト缶（カット）', 200, 'g', null),
    ing('玉ねぎ', 0.5, '個', null),
    ing('にんにく', 1, '片', null),
    ing('オリーブオイル', 15, 'ml', null),
    ing('塩', null, null, '適量'),
    ing('粉チーズ', null, null, '適量'),
  ],
  steps: [
    step('玉ねぎとにんにくをみじん切りにする'),
    step('オリーブオイルで玉ねぎを炒め、ひき肉を加えて焼き付ける', '中火', 300),
    step('トマト缶を加えて煮詰める', '弱火', 600),
    step('茹でたパスタと和え、粉チーズをかける'),
  ],
}
const tomatoV2: RecipeVersion = {
  id: 'r2-v2',
  recipeId: 'r2',
  versionNo: 2,
  note: '合いびき肉に変更。煮込み時間を15分に延ばした',
  createdAt: '2026-11-10T18:45:00+09:00',
  ingredients: [
    ing('スパゲッティ（1.8mm）', 100, 'g', null),
    ing('合いびき肉', 80, 'g', null),
    ing('トマト缶（カット）', 200, 'g', null),
    ing('玉ねぎ', 0.5, '個', null),
    ing('にんにく', 1, '片', null),
    ing('オリーブオイル', 15, 'ml', null),
    ing('塩', null, null, '適量'),
    ing('粉チーズ', null, null, '適量'),
  ],
  steps: [
    step('玉ねぎとにんにくをみじん切りにする'),
    step('オリーブオイルで玉ねぎを炒め、ひき肉を加えて焼き付ける', '中火', 300),
    step('トマト缶を加えて煮詰める', '弱火', 900),
    step('茹でたパスタと和え、粉チーズをかける'),
  ],
}

// ---- レシピ3: カルボナーラ ----
const carboV1: RecipeVersion = {
  id: 'r3-v1',
  recipeId: 'r3',
  versionNo: 1,
  note: '初版。全卵1個で作る方式',
  createdAt: '2026-10-18T19:15:00+09:00',
  ingredients: [
    ing('スパゲッティ（1.8mm）', 100, 'g', null),
    ing('ベーコン', 40, 'g', null),
    ing('卵', 1, '個', null),
    ing('粉チーズ', 20, 'g', null),
    ing('黒こしょう', null, null, '適量'),
  ],
  steps: [
    step('ベーコンを弱火でじっくり炒める', '弱火', 300),
    step('卵と粉チーズを混ぜておく'),
    step('火を止めてパスタとベーコンを入れ、卵液を和える', null, 60),
    step('黒こしょうをたっぷりかける'),
  ],
}
const carboV2: RecipeVersion = {
  id: 'r3-v2',
  recipeId: 'r3',
  versionNo: 2,
  note: '卵黄1個＋全卵1個に変更。チーズはパルミジャーノに',
  createdAt: '2026-11-25T19:20:00+09:00',
  ingredients: [
    ing('スパゲッティ（1.8mm）', 100, 'g', null),
    ing('ベーコン', 40, 'g', null),
    ing('卵', 1, '個', null),
    ing('卵黄', 1, '個', null),
    ing('パルミジャーノ・レッジャーノ', 25, 'g', null),
    ing('黒こしょう', null, null, '適量'),
  ],
  steps: [
    step('ベーコンを弱火でじっくり炒める', '弱火', 300),
    step('卵・卵黄とすりおろしたチーズを混ぜておく'),
    step('火を止めてパスタとベーコンを入れ、卵液を和える。固まりそうなら茹で汁を足す', null, 60),
    step('黒こしょうをたっぷりかける'),
  ],
}

// ---- レシピ4: 和風きのこパスタ ----
const kinokoV1: RecipeVersion = {
  id: 'r4-v1',
  recipeId: 'r4',
  versionNo: 1,
  note: '初版',
  createdAt: '2026-09-28T19:00:00+09:00',
  ingredients: [
    ing('スパゲッティ（1.6mm）', 100, 'g', null),
    ing('しめじ', 0.5, 'パック', null),
    ing('まいたけ', 0.5, 'パック', null),
    ing('バター', 10, 'g', null),
    ing('しょうゆ', 15, 'ml', null),
    ing('大葉', 3, '枚', null),
  ],
  steps: [
    step('きのこ類をほぐしておく'),
    step('バターできのこを炒める', '中火', 240),
    step('茹でたパスタとしょうゆを加えて和える', '中火', 60),
    step('刻んだ大葉をのせる'),
  ],
}

// ---- レシピ5: 基本のトマトソース ----
const sauceV1: RecipeVersion = {
  id: 'r5-v1',
  recipeId: 'r5',
  versionNo: 1,
  note: '初版。にんにくと玉ねぎのみ',
  createdAt: '2026-08-30T17:00:00+09:00',
  ingredients: [
    ing('トマト缶（ホール）', 400, 'g', null, 'ソース'),
    ing('玉ねぎ', 0.5, '個', null, 'ソース'),
    ing('にんにく', 1, '片', null, 'ソース'),
    ing('オリーブオイル', 30, 'ml', null, 'ソース'),
    ing('塩', 3, 'g', null, 'ソース'),
  ],
  steps: [
    step('にんにくと玉ねぎを弱火で炒める', '弱火', 420),
    step('トマト缶を手で潰しながら加える', null, null),
    step('塩を加えて煮詰める', '弱火', 1200),
  ],
}
const sauceV2: RecipeVersion = {
  id: 'r5-v2',
  recipeId: 'r5',
  versionNo: 2,
  note: '砂糖をひとつまみ追加して酸味を丸くした',
  createdAt: '2026-10-25T17:30:00+09:00',
  ingredients: [
    ing('トマト缶（ホール）', 400, 'g', null, 'ソース'),
    ing('玉ねぎ', 0.5, '個', null, 'ソース'),
    ing('にんにく', 1, '片', null, 'ソース'),
    ing('オリーブオイル', 30, 'ml', null, 'ソース'),
    ing('塩', 3, 'g', null, 'ソース'),
    ing('砂糖', null, null, 'ひとつまみ', 'ソース'),
  ],
  steps: [
    step('にんにくと玉ねぎを弱火で炒める', '弱火', 420),
    step('トマト缶を手で潰しながら加え、砂糖を入れる', null, null),
    step('塩を加えて煮詰める', '弱火', 1200),
  ],
}

// ---- レシピ6: 試作ジェノベーゼ（削除済み） ----
const genoV1: RecipeVersion = {
  id: 'r6-v1',
  recipeId: 'r6',
  versionNo: 1,
  note: '初版。バジルの香りが弱かった',
  createdAt: '2026-08-15T18:00:00+09:00',
  ingredients: [
    ing('スパゲッティ（1.6mm）', 100, 'g', null),
    ing('バジル', 20, 'g', null),
    ing('松の実', 10, 'g', null),
    ing('オリーブオイル', 40, 'ml', null),
    ing('粉チーズ', 15, 'g', null),
  ],
  steps: [step('材料をミキサーで攪拌する'), step('茹でたパスタと和える')],
}

export const initialRecipes: Recipe[] = [
  {
    id: 'r1',
    title: 'ペペロンチーノ（鷹の爪なし）',
    kind: 'single',
    genreCode: 'italian',
    dishTypeCode: 'main',
    methodCodes: ['boil', 'stir_fry'],
    researchStatus: 'researching',
    currentVersionId: 'r1-v3',
    isFavorite: true,
    memo: '塩分量と乳化の安定が研究テーマ',
    tagIds: ['tag-pasta', 'tag-teiban'],
    createdAt: '2026-10-05T19:00:00+09:00',
    updatedAt: '2026-12-03T20:10:00+09:00',
    revision: 6,
    deletedAt: null,
  },
  {
    id: 'r2',
    title: 'トマトとひき肉のパスタ',
    kind: 'single',
    genreCode: 'italian',
    dishTypeCode: 'main',
    methodCodes: ['boil', 'simmer', 'stir_fry'],
    researchStatus: 'established',
    currentVersionId: 'r2-v2',
    isFavorite: true,
    memo: null,
    tagIds: ['tag-pasta', 'tag-teiban'],
    createdAt: '2026-09-14T18:30:00+09:00',
    updatedAt: '2026-11-28T20:00:00+09:00',
    revision: 4,
    deletedAt: null,
  },
  {
    id: 'r3',
    title: 'カルボナーラ',
    kind: 'single',
    genreCode: 'italian',
    dishTypeCode: 'main',
    methodCodes: ['boil', 'pan_fry'],
    researchStatus: 'researching',
    currentVersionId: 'r3-v2',
    isFavorite: false,
    memo: '卵液が固まらない温度管理が課題',
    tagIds: ['tag-pasta', 'tag-shisaku'],
    createdAt: '2026-10-18T19:15:00+09:00',
    updatedAt: '2026-12-01T20:30:00+09:00',
    revision: 3,
    deletedAt: null,
  },
  {
    id: 'r4',
    title: '和風きのこパスタ',
    kind: 'single',
    genreCode: 'washoku',
    dishTypeCode: 'main',
    methodCodes: ['boil', 'stir_fry'],
    researchStatus: 'paused',
    currentVersionId: 'r4-v1',
    isFavorite: false,
    memo: null,
    tagIds: ['tag-pasta', 'tag-jitan'],
    createdAt: '2026-09-28T19:00:00+09:00',
    updatedAt: '2026-09-28T19:00:00+09:00',
    revision: 1,
    deletedAt: null,
  },
  {
    id: 'r5',
    title: '基本のトマトソース',
    kind: 'single',
    genreCode: 'italian',
    dishTypeCode: 'sauce',
    methodCodes: ['simmer', 'stir_fry'],
    researchStatus: 'established',
    currentVersionId: 'r5-v2',
    isFavorite: false,
    memo: '作り置き用。冷凍保存可',
    tagIds: ['tag-sauce'],
    createdAt: '2026-08-30T17:00:00+09:00',
    updatedAt: '2026-10-25T17:30:00+09:00',
    revision: 3,
    deletedAt: null,
  },
  {
    id: 'r6',
    title: '試作ジェノベーゼ',
    kind: 'single',
    genreCode: 'italian',
    dishTypeCode: 'main',
    methodCodes: ['boil', 'no_heat'],
    researchStatus: 'paused',
    currentVersionId: 'r6-v1',
    isFavorite: false,
    memo: null,
    tagIds: ['tag-pasta', 'tag-shisaku'],
    createdAt: '2026-08-15T18:00:00+09:00',
    updatedAt: '2026-11-05T18:00:00+09:00',
    revision: 2,
    deletedAt: '2026-11-05T18:00:00+09:00',
  },
]

export const initialVersions: RecipeVersion[] = [
  pepeV1,
  pepeV2,
  pepeV3,
  tomatoV1,
  tomatoV2,
  carboV1,
  carboV2,
  kinokoV1,
  sauceV1,
  sauceV2,
  genoV1,
]

const recipeById = (id: string): Recipe => initialRecipes.find((r) => r.id === id)!
const versionById = (id: string): RecipeVersion => initialVersions.find((v) => v.id === id)!

function record(
  id: string,
  recipeId: string,
  versionId: string,
  cookedAt: string,
  ratings: CookingRecord['ratings'],
  manual: number | null,
  memo: string | null,
  actualNotes: string = '',
): CookingRecord {
  const recipe = recipeById(recipeId)
  const version = versionById(versionId)
  return {
    id,
    recipeId,
    recipeVersionId: versionId,
    snapshot: buildSnapshot(recipe, version, cookedAt),
    cookedAt,
    ratings,
    ratingOverallAuto: computeAutoRating(ratings),
    ratingOverallManual: manual,
    memo,
    actuals: { schema_version: 1, notes: actualNotes, temperature_c: null, duration_sec: null },
    createdAt: cookedAt,
    updatedAt: cookedAt,
    revision: 1,
    deletedAt: null,
  }
}

export const initialRecords: CookingRecord[] = [
  record(
    'rec1',
    'r1',
    'r1-v3',
    '2026-12-03T19:40:00+09:00',
    { taste: 5, texture: 4, aroma: 4, look: 3, ease: 5 },
    null,
    '塩8gでちょうどよかった。乳化も安定。',
    '茹で時間は表示より30秒短めにした',
  ),
  record(
    'rec2',
    'r1',
    'r1-v1',
    '2026-10-06T19:20:00+09:00',
    { taste: 3, texture: 4, aroma: 3, look: 3, ease: 4 },
    4,
    '鷹の爪が辛すぎた。次回は抜く。出来自体は悪くなかったので手動で4に調整。',
    '',
  ),
  record(
    'rec3',
    'r2',
    'r2-v2',
    '2026-11-28T19:30:00+09:00',
    { taste: 4, texture: 4, aroma: null, look: 4, ease: 3 },
    null,
    '合いびきの方がコクがある。煮込み15分で正解。',
    '煮込みは15分ちょうど',
  ),
  record(
    'rec4',
    'r3',
    'r3-v2',
    '2026-12-01T19:50:00+09:00',
    { taste: 4, texture: null, aroma: null, look: null, ease: null },
    null,
    '卵液は固まらずに済んだ。チーズの塩気で塩は不要。',
    '',
  ),
]

export interface MockDB {
  recipes: Recipe[]
  versions: RecipeVersion[]
  tags: Tag[]
  records: CookingRecord[]
  profile: { displayName: string }
}

export function initialDB(): MockDB {
  return {
    recipes: initialRecipes,
    versions: initialVersions,
    tags: initialTags,
    records: initialRecords,
    profile: { displayName: '白井' },
  }
}
