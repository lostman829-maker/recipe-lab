// E4-8 パスワード再設定の単体検証ランナー。
// scripts/e4-password-reset-checks.ts を rolldown（Vite 8 同梱）でバンドルして node で実行する。
// 使い方: node scripts/e4-password-reset-checks.mjs
import { rolldown } from 'rolldown'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const entry = path.join(root, 'scripts', 'e4-password-reset-checks.ts')
const out = path.join(root, 'node_modules', '.tmp', 'e4-password-reset-checks.bundle.mjs')

const bundle = await rolldown({ input: entry, platform: 'node' })
await bundle.write({ file: out, format: 'esm' })
const run = spawnSync(process.execPath, [out], { stdio: 'inherit' })
process.exit(run.status ?? 1)
