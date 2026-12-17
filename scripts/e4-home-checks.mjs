// E4-4 マスタ・初回同期・実データHomeの検証ランナー。
// scripts/e4-home-checks.ts を rolldown（Vite 8 同梱）でバンドルして node で実行する。
// 使い方: node scripts/e4-home-checks.mjs
import { rolldown } from 'rolldown'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const entry = path.join(root, 'scripts', 'e4-home-checks.ts')
const out = path.join(root, 'node_modules', '.tmp', 'e4-home-checks.bundle.mjs')

const bundle = await rolldown({ input: entry, platform: 'node' })
await bundle.write({ file: out, format: 'esm' })
const run = spawnSync(process.execPath, [out], { stdio: 'inherit' })
process.exit(run.status ?? 1)
