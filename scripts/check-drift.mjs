#!/usr/bin/env node
// Fails when a package's published snapshot (plugins/<name>) no longer matches the working copy
// this machine publishes from — the drift that made the market offer "有新版本" for plugins that
// had never left this laptop.
//
// Compares the code the working copy owns (lib/, src/, and test/ when it keeps one), the version,
// and the manifest `sync-snapshot` would write — so a hand-edited snapshot field cannot be
// silently overwritten by the next publish. README, locale/, icon, LICENSE, cordis.patch.yml and
// the rest of the packaging fields are the snapshot's own: they are never copied back.
//
// Without market.sources.local.json there is nothing to compare — CI runs this and passes, so
// the gate lives where the working copies are.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  SOURCES_FILE, exportCoverage, firstDifference, isText, manifestFieldsDiffering, mergeManifest, nextVersion,
  normaliseEol, ownedDirectories, ownedFiles, readJson, readLocalSources, scrubText, snapshotDirectories, walkFiles,
} from './local-sources.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let sources
try {
  sources = readLocalSources(root)
} catch (error) {
  console.error(`check-drift: ${error.message}`)
  process.exit(1)
}
if (sources === undefined) {
  console.log('check-drift: no market.sources.local.json — nothing to compare here (the working copies live on the authoring machine)')
  process.exit(0)
}

const drift = []
const notes = []
const read = (file) => fs.readFileSync(file, 'utf8')

const snapshotOf = snapshotDirectories(root)

for (const [name, working] of sources.plugins) {
  const snapshot = snapshotOf.get(name)
  if (snapshot === undefined) {
    drift.push(`${name}: no package under plugins/ is named ${name}`)
    continue
  }
  if (!fs.existsSync(path.join(working, 'package.json'))) {
    drift.push(`${name}: ${working}/package.json does not exist`)
    continue
  }

  const snapshotManifest = readJson(path.join(snapshot, 'package.json'))
  const workingManifest = readJson(path.join(working, 'package.json'))
  for (const line of exportCoverage(snapshotManifest.exports, workingManifest.exports)) {
    drift.push(`${name}: ${line}`)
  }
  const published = String(snapshotManifest.version ?? '')
  const local = String(workingManifest.version ?? '')
  if (published !== local) {
    drift.push(`${name}: version — snapshot ${published}, working copy ${local}; run npm run sync:snapshot`)
  }
  // Exactly what sync-snapshot would write, compared field by field.
  const warnings = []
  const target = mergeManifest(name, snapshotManifest, workingManifest, nextVersion(published, local), warnings)
  for (const field of manifestFieldsDiffering(snapshotManifest, target)) {
    if (field === 'version') continue
    drift.push(`${name}: package.json ${field} — the working copy would publish ${JSON.stringify(target[field])}; run npm run sync:snapshot`)
  }

  const directories = ownedDirectories(working)
  const workingCode = ownedFiles(working, directories)
  const snapshotCode = ownedFiles(snapshot, directories)
  const workingSet = new Set(workingCode)
  const snapshotSet = new Set(snapshotCode)
  for (const relative of workingCode) {
    if (!snapshotSet.has(relative)) {
      drift.push(`${name}: ${relative} is in the working copy but not in ${path.relative(root, snapshot)}; run npm run sync:snapshot`)
      continue
    }
    const workingText = scrubText(read(path.join(working, relative)), sources.scrub)
    const snapshotText = read(path.join(snapshot, relative))
    if (normaliseEol(workingText) === normaliseEol(snapshotText)) continue
    const line = firstDifference(workingText, snapshotText)
    drift.push(`${name}: ${relative} differs from line ${String(line)}; run npm run sync:snapshot`)
  }
  for (const relative of snapshotCode) {
    if (!workingSet.has(relative)) {
      drift.push(`${name}: ${relative} is published but gone from the working copy; run npm run sync:snapshot`)
    }
  }

  // A real value must not appear anywhere in the published package — not only in the files the
  // working copy owns: README, docs, locale and the tests the snapshot keeps are published too.
  const publishedFiles = walkFiles(snapshot)
  for (const relative of publishedFiles) {
    const file = path.join(snapshot, relative)
    const buffer = fs.readFileSync(file)
    if (!isText(buffer)) continue
    const text = buffer.toString('utf8')
    for (const [real] of sources.scrub) {
      if (!text.includes(real)) continue
      drift.push(`${name}: ${relative} publishes ${'scrub["' + real + '"]'}; the value must never leave this machine`)
    }
  }
}

const mapped = new Set([...snapshotOf.values()])
for (const directory of fs.readdirSync(path.join(root, 'plugins'), { withFileTypes: true })) {
  if (!directory.isDirectory()) continue
  if (mapped.has(path.join(root, 'plugins', directory.name))) continue
  notes.push(`plugins/${directory.name} is not named in market.sources.local.json; its code is not compared`)
}

// The scrub table itself holds the real values, so the file that names them must be
// uncommittable — and so must every copy of it. A dated backup (`…json.bak-20261208`)
// sitting beside the original is the exact shape of this mistake: `.gitignore` used to
// name the file exactly, so only the original was ignored and the backup was committable
// with the same real values inside it.
//
// Ask git rather than pattern-match the ignore rules myself: `git add -f` and a
// mistyped pattern both defeat the rules, and only git knows what it would really stage.
// `git check-ignore --quiet` exits 0 when the path IS ignored, 1 when it is not.
function isGitignored(file) {
  try {
    execFileSync('git', ['check-ignore', '--quiet', '--', file], { cwd: root, stdio: 'ignore' })
    return { ignored: true }
  } catch (error) {
    // 1 is git's "not ignored". Anything else is git failing, which must not read as a pass.
    if (error?.status === 1) return { ignored: false }
    return { ignored: false, failed: String(error?.message ?? error).split('\n')[0] }
  }
}

const sourcesFile = path.join(root, SOURCES_FILE)
if (fs.existsSync(sourcesFile)) {
  const tracked = execFileSync('git', ['ls-files', '--', SOURCES_FILE], { cwd: root, encoding: 'utf8' }).trim()
  if (tracked !== '') {
    drift.push(`${SOURCES_FILE} is tracked by git; it names the real values behind the scrub table`)
  }
  const selfCheck = isGitignored(SOURCES_FILE)
  if (selfCheck.failed !== undefined) {
    drift.push(`cannot ask git whether ${SOURCES_FILE} is ignored: ${selfCheck.failed}`)
  } else if (!selfCheck.ignored) {
    drift.push(`${SOURCES_FILE} is not ignored by git; add it to .gitignore before it is committed`)
  }
  // Every sibling that carries the same stem — backups, editor leftovers, a second copy
  // made by a script — must be ignored too, because each one holds the same real values.
  const stem = path.parse(SOURCES_FILE).name
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name === SOURCES_FILE) continue
    if (!entry.name.startsWith(stem)) continue
    const verdict = isGitignored(entry.name)
    if (verdict.failed !== undefined) {
      drift.push(`cannot ask git whether ${entry.name} is ignored: ${verdict.failed}`)
      continue
    }
    if (verdict.ignored) continue
    drift.push(`${entry.name} is a copy of ${SOURCES_FILE} that git would stage; .gitignore must cover "${stem}*"`)
  }
}

for (const note of notes) console.log(`note  ${note}`)

if (drift.length > 0) {
  console.error('check-drift: the published snapshot and the working copies disagree:')
  for (const line of drift) console.error(`  - ${line}`)
  process.exit(1)
}
console.log(`check-drift: ok — ${sources.plugins.size} package(s) match their working copies`)
