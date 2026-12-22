import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scan, scanExports } from './chatlab.mjs'

test('count new readable text in QCE and ChatLab without printing chat contents', t => {
  const dir = mkdtempSync(join(tmpdir(), 'csu-content-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const db = join(dir, 'index.sqlite')
  const qq = join(dir, 'qq.json'), wx = join(dir, 'wx.jsonl')
  writeFileSync(qq, JSON.stringify({ chatInfo: { type: 'group', peerUin: '123' },
    messages: [{ id: 'a', content: { text: '实验延期' } }, { id: 'b', content: { text: '' } }] }))
  writeFileSync(wx, '{"_type":"header","meta":{"type":"group","platform":"wechat","groupId":"123"}}\n{"_type":"message","platformMessageId":"a","content":"实验延期","type":0}')
  assert.equal(scan(qq, db).newText, 1)
  assert.equal(scan(wx, db).newText, 1)
  assert.equal(scan(qq, db).newText, 0)
})

test('new folders, overlapping QQ exports, unrelated files and interrupted writes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'csu-export-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const db = join(dir, 'index.sqlite')
  const qq = (type, ...ids) => JSON.stringify({ chatInfo: { type, peerUin: '123' },
    messages: ids.map(id => ({ id })) })
  writeFileSync(join(dir, 'old.json'), qq('group', 'a'))
  assert.equal(scanExports(dir, db).added, 1)
  const daily = join(dir, 'day2')
  mkdirSync(daily)
  writeFileSync(join(daily, 'qq.json'), qq('group', 'a', 'b'))
  writeFileSync(join(daily, 'private.json'), qq('private', 'c'))
  const wx = join(daily, 'wx.jsonl')
  writeFileSync(wx, '{')
  assert.deepEqual(scanExports(dir, db), { added: 1, newText: 0, skipped: 2 })
  writeFileSync(wx, '{"_type":"header","meta":{"type":"group","platform":"wechat","groupId":"123"}}\n{"_type":"message","platformMessageId":"a"}')
  assert.equal(scanExports(dir, db).added, 1)
  assert.equal(scanExports(dir, db).added, 0)
})

for (const platform of ['wechat', 'qq']) {
  test(platform + ' history, replay, same-second burst and incomplete export', t => {
    const dir = mkdtempSync(join(tmpdir(), 'csu-poc-'))
    t.after(() => rmSync(dir, { recursive: true }))
    const file = join(dir, 'test.jsonl'), db = join(dir, 'seen.sqlite')
    const header = { _type: 'header', chatlab: { version: '0.0.2', exportedAt: 1703001601 },
      meta: { platform, groupId: 'demo', type: 'group', name: 'test' } }
    function load(ids) {
      const messages = ids.map(id => ({ _type: 'message', platformMessageId: id,
        timestamp: 1703001600, sender: '1', accountName: 'demo', type: 0, content: 'test' }))
      writeFileSync(file, [header, ...messages].map(row => JSON.stringify(row)).join('\n'))
      return scan(file, db).added
    }
    assert.equal(load(['a']), 1)
    assert.equal(load(['a']), 0)
    assert.throws(() => load(['b', null]), /stable/)
    assert.equal(load(['a', 'b', 'c', 'd']), 3)
    assert.equal(load(['d', 'b']), 0)
    // After a restart, an older missing message can reappear in a new snapshot.
    assert.equal(load(['earlier', 'a', 'b', 'c', 'd']), 1)
    assert.equal(load(['earlier', 'a', 'b', 'c', 'd']), 0)
    header.meta.groupId = 'another-group'
    assert.equal(load(['a']), 1)
  })
}
