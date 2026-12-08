#!/usr/bin/env node
// Points git at .githooks/ so the pre-commit guard is actually in effect.
//
// core.hooksPath is local configuration: it lives in .git/config, not in the repository,
// so a fresh clone silently has NO hook until someone remembers to run this. That silent
// absence is the whole risk — a guard nobody installed reads exactly like a guard that
// passed. Wiring it into `prepare` means `npm install` is enough.
//
// CI runs `npm install --ignore-scripts`, so this never runs there; CI has no working
// copies and therefore no real values to guard.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const hooksDirectory = path.join(root, '.githooks')

if (!fs.existsSync(path.join(root, '.git'))) {
  console.log('install-hooks: not a git checkout; nothing to do')
  process.exit(0)
}

if (!fs.existsSync(hooksDirectory)) {
  console.error('install-hooks: .githooks/ is missing; the pre-commit guard cannot be installed')
  process.exit(1)
}

try {
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root, stdio: 'inherit' })
} catch (error) {
  console.error(`install-hooks: git config failed: ${String(error?.message ?? error).split('\n')[0]}`)
  process.exit(1)
}

// The hook must be executable, or git skips it — again a silent absence.
const hook = path.join(hooksDirectory, 'pre-commit')
try {
  fs.chmodSync(hook, 0o755)
} catch {
  // Windows has no executable bit; the file-mode change is best-effort there.
}

console.log('install-hooks: core.hooksPath -> .githooks')
