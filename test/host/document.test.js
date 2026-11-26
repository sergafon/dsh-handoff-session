import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { configOf } from '../../dist/config.js'
import { bounded, publishPair, summaryOf, writeArtifacts } from '../../dist/document.js'
import { handoffArgs, human, live, sandbox, session } from './fixture.js'

const stamp = Date.UTC(2026, 0, 2, 3, 4, 5, 1)
const stem = 'handoff-2026-01-02T03-04-05-001Z-ion-root'
const secret = 'sk-syntheticcanary123'
const directory = cwd => join(cwd, '.dsh', 'handoffs')

for (const language of ['en', 'ru']) test(`${language} durable pair has the exact wire format, bounded redaction and read-only metadata`, async t => {
  const cwd = await sandbox(t), f = session(cwd)
  let listings = 0
  const subagents = { async listDescendants(id) {
    assert.equal(id, f.s.id); listings++
    return [{ id: 'inactive-child', label: `Prior task ${secret}`, activity: 'inactive' }, ...Array.from({ length: 9 }, (_, i) => ({ id: `recent-${i}`, activity: 'done' })),
      { id: 'live-child', path: 'child', label: 'Live task', activity: 'running' }]
  } }
  const ctx = { get(name) { return ({ subagents, jobs: { list: () => [{ id: 'job-key', status: 'running' }] }, terminals: { list: () => [{ id: 'terminal-id', name: 'worker' }] } })[name] } }
  const actual = join(cwd, 'working'); await mkdir(actual)
  await writeFile(join(actual, 'AGENTS.md'), `# Project\r\n\r\n## Handoff instructions\r\nRead this checklist 🔧 ${secret}\r\n\r\n### In scope\r\nYes\r\n## Outside\r\nNever copy this\r\n`)
  f.add('working-directory/change', { cwd: actual })
  f.add('user/message', human('Not owner', { principal: { id: 'guest' } }), 'append')
  f.user(`Original owner task ${secret}`)
  f.add('goal/change', { operation: 'create', goal: { id: 'agent-goal', objective: 'An active goal' } })
  f.add('user/message', human('Private checkpoint marker', { kind: 'handoff-checkpoint' }), 'append')
  f.add('assistant/message', { message: { content: [{ type: 'reasoning', text: 'Private reasoning' }, { type: 'text', text: 'Direct reply' }] } }, 'append')
  f.add('tool/call', { callId: 'tool1', name: 'lookup', arguments: JSON.stringify({ token: secret }) })
  f.add('tool/result', { message: { toolCallId: 'tool1', content: [{ type: 'text', text: `Bearer synthetic.no.actual.secret ${'a'.repeat(10000)}` }] } }, 'append')
  f.user('Latest real input')
  const cfg = configOf({ language, transcriptMaxChars: 3000, tailCount: 2 })
  const artifact = await writeArtifacts(ctx, cfg, f.agent, summaryOf({ ...handoffArgs, summary: `State ${secret}\n\`\`\`text\n## Full transcript\n\`\`\`` }), live(), stamp)
  const doc = await readFile(artifact.handoffPath, 'utf8'), transcript = await readFile(artifact.transcriptPath, 'utf8')
  assert.equal(artifact.handoffPath, join(directory(actual), `${stem}.md`))
  assert.equal(artifact.transcriptPath, join(directory(actual), `${stem}.transcript.md`))
  assert.deepEqual(doc.split('\n').slice(0, 5), language === 'ru'
    ? ['# Документ передачи', '', '- Создан: 2026-01-02T03:04:05.001Z', '- Исходная сессия: `session-root`', '<!-- dsh-handoff: inplace-v1 -->']
    : ['# Session Handoff', '', '- Created: 2026-01-02T03:04:05.001Z', '- From session: `session-root`', '<!-- dsh-handoff: inplace-v1 -->'])
  assert.ok(doc.includes(`\n\`${artifact.transcriptPath}\`\n`))
  assert.match(doc, /\n`{4}text\nState \[redacted\]/)
  assert.match(doc, /## (?:Continuation prompt|Инструкция продолжения)\n\n(`{4,})text\n[\s\S]+\n\1\n$/)
  assert.equal(listings, 1)
  for (const piece of ['Read this checklist 🔧', 'Original owner task', 'An active goal', 'Latest real input', 'Direct reply', 'live-child', 'job-key', 'terminal-id']) assert.ok(doc.includes(piece), piece)
  assert.deepEqual(artifact.continuation.split('\n').slice(0, 2), language === 'ru'
    ? ['Сначала прочитай документ передачи ниже, затем продолжи текущую задачу.', `Документ передачи: ${artifact.handoffPath}`]
    : ['First read the handoff document below, then continue the current task.', `Session Handoff: ${artifact.handoffPath}`])
  assert.match(artifact.continuation, /live-child/)
  assert.match(transcript, /Latest real input/)
  assert.ok(transcript.length <= cfg.transcriptMaxChars)
  assert.doesNotMatch(doc + transcript + artifact.continuation, /Private checkpoint marker|Private reasoning|Never copy this|sk-syntheticcanary123|synthetic\.no\.actual\.secret/)
  assert.match(bounded(secret + ' '.repeat(40), 7), /^\[redac…$/)
})

test('simultaneous publication, existing names and a blocked second publication never overwrite a pair', async t => {
  const cwd = await sandbox(t), f = session(cwd), ctx = { get() {} }, cfg = configOf({})
  await mkdir(directory(cwd), { recursive: true })
  const old = join(directory(cwd), `${stem}.md`)
  await writeFile(old, 'Existing handoff')
  const next = join(directory(cwd), `${stem.replace('001Z', '002Z')}.transcript.md`)
  await writeFile(next, 'Existing transcript')
  const [a, b] = await Promise.all(Array.from({ length: 2 }, () => writeArtifacts(ctx, cfg, f.agent, handoffArgs, live(), stamp)))
  assert.notEqual(a.handoffPath, b.handoffPath)
  assert.equal(await readFile(old, 'utf8'), 'Existing handoff')
  assert.equal(await readFile(next, 'utf8'), 'Existing transcript')
  assert.equal((await readdir(directory(cwd))).length, 6)
  assert.ok(!(await readdir(directory(cwd))).some(name => name.endsWith('.tmp') || name === `${stem}.transcript.md`))
  for (const result of [a, b]) assert.match(await readFile(result.transcriptPath, 'utf8'), /^# Full transcript/)
})

test('no guessed working directory, and unavailable optional reads never prevent a snapshot', async t => {
  const cwd = await sandbox(t), f = session(cwd), cfg = configOf({})
  const ctx = { get(name) { return name === 'subagents' ? { async listDescendants() { throw new Error('unavailable') } } : undefined } }
  const artifact = await writeArtifacts(ctx, cfg, f.agent, handoffArgs, live(), stamp)
  assert.match(await readFile(artifact.handoffPath, 'utf8'), /## Subagents\n\n```text\nUnavailable/)
  await assert.rejects(writeArtifacts(ctx, cfg, session(undefined).agent, handoffArgs, live(), stamp), /working directory/)
  assert.throws(() => summaryOf({ summary: ' ', nextPrompt: 'test' }), /nonempty/)
})

test('publishPair falls back to exclusive write when hard links are unsupported (e.g. wsl.localhost 9P) without overwriting', async t => {
  const cwd = await sandbox(t)
  const dir = directory(cwd)
  await mkdir(dir, { recursive: true })
  const unsupportedLink = async () => { throw Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' }) }
  const md1 = join(dir, `${stem}.md`), tr1 = join(dir, `${stem}.transcript.md`)
  await publishPair(md1, tr1, '# Handoff', '# Transcript', live(), unsupportedLink)
  assert.equal(await readFile(md1, 'utf8'), '# Handoff')
  assert.equal(await readFile(tr1, 'utf8'), '# Transcript')
  assert.ok(!(await readdir(dir)).some(name => name.endsWith('.tmp')))

  const tr2 = join(dir, `${stem}.second.transcript.md`)
  await assert.rejects(publishPair(md1, tr2, '# Overwrite', '# Transcript 2', live(), unsupportedLink), { code: 'EEXIST' })
  assert.equal(await readFile(md1, 'utf8'), '# Handoff')
  assert.ok(!(await readdir(dir)).some(name => name.endsWith('.tmp') || name.endsWith('.second.transcript.md')))
})
