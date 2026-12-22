import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

function parseExport(file) {
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  if (/\.json$/i.test(file)) {
    const { chatInfo, messages } = JSON.parse(text)
    if (chatInfo?.type !== 'group' || !chatInfo.peerUin || !Array.isArray(messages)) {
      throw Error('Expected a QQ group export')
    }
    return { platform: 'qq', groupId: chatInfo.peerUin, records: messages.map(msg => [msg.id, msg.content?.text]) }
  }
  const lines = text.split(/\r?\n/)
    .filter(line => line.trim() && !line.trimStart().startsWith('#'))
  const header = JSON.parse(lines.shift())
  const meta = header.meta
  if (header._type !== 'header' || meta?.type !== 'group' || !meta.platform || !meta.groupId) {
    throw Error('Expected a ChatLab group header with platform and groupId')
  }
  const records = []
  for (const line of lines) {
    const msg = JSON.parse(line)
    if (msg._type === 'member') continue
    if (msg._type !== 'message') throw Error('Unexpected record')
    records.push([msg.platformMessageId, msg.type === 0 ? msg.content : null])
  }
  return { platform: meta.platform, groupId: meta.groupId, records }
}

export function scan(file, index) {
  const { platform, groupId, records } = parseExport(file)
  const db = new DatabaseSync(index)
  try {
    db.exec('CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY); BEGIN')
    const insert = db.prepare('INSERT OR IGNORE INTO seen VALUES (?)')
    let added = 0, newText = 0
    for (const [id, text] of records) {
      if (typeof id !== 'string' || !id.trim()) throw Error('Missing stable message ID')
      const key = JSON.stringify([platform, groupId, id])
      const hash = createHash('sha256').update(key).digest('hex')
      if (insert.run(hash).changes) {
        added++
        if (typeof text === 'string' && text.trim()) newText++
      }
    }
    db.exec('COMMIT')
    return { total: records.length, added, newText }
  } finally {
    db.close()
  }
}

export function scanExports(path, index) {
  if (!statSync(path).isDirectory()) return scan(path, index)
  let added = 0, newText = 0, skipped = 0
  for (const entry of readdirSync(path, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.jsonl?$/i.test(entry.name)) continue
    try {
      const result = scan(join(entry.parentPath, entry.name), index)
      added += result.added
      newText += result.newText
    }
    catch (err) {
      if (err.code === 'ERR_SQLITE_ERROR') throw err
      skipped++
    }
  }
  return { added, newText, skipped }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , file, index, mode] = process.argv
  if (!file || !index) throw Error('Usage: node chatlab.mjs export-file-or-directory index.sqlite [--watch]')
  function run() {
    try { console.log(scanExports(file, index)) }
    catch {
      console.error('Import failed. Check file, stable IDs and database access.')
      if (mode !== '--watch') process.exitCode = 1
    }
  }
  run()
  if (mode === '--watch') setInterval(run, 5000)
}
