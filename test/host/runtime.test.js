import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { guard } from '../../dist/pressure.js'
import { carrierScenario, checkpoints, handoffArgs, human, intent, live, runtime, sandbox, session } from './fixture.js'

const replace = value => value.surfaceOp?.op === 'replace'
const files = async cwd => readdir(join(cwd, '.dsh', 'handoffs')).catch(() => [])

for (const before of [true, false]) test(`shortens the priced surface before compaction, registration order ${before}`, async t => {
  const cwd = await sandbox(t), rt = runtime()
  const control = session(cwd, 'control')
  const f = session(cwd)
  const threshold = 57344, observations = []
  function compact({ agent }, next) {
    const tokens = rt.measure(agent.session).totalTokens
    observations.push({ tokens, compact: tokens >= threshold })
    return next()
  }
  if (before) rt.ctx.on('agent/pre-step', compact)
  await rt.install()
  if (!before) rt.ctx.on('agent/pre-step', compact)
  for (const ff of [f, control]) { ff.system(); ff.user('a'.repeat(60000)) }
  await rt.step(control, { claimed: [human('ordinary')] })
  assert.equal(observations.at(-1).compact, true)
  await rt.call(f)
  const wake = f.inbox[0], queued = human(wake.content[0].text), sibling = human('Child reported progress', { kind: 'subagent' })
  f.inbox.push(sibling); f.queued.push(queued)
  const late = f.add('tool/result', { message: { content: [{ type: 'text', text: 'SIBLING-RESULT-e41' }] } }, 'append')
  const exact = rt.measure(f.s).nodes.slice(1).reduce((sum, item) => sum + item.heuristicTokens, 0)
  const oldPressure = f.s.projected
  const result = await rt.step(f, { reminder: true })
  assert.equal(observations.at(-1).compact, false)
  assert.ok(f.s.projected < oldPressure / 10)
  assert.equal(result.terminals, 1)
  assert.ok(result.entered)
  assert.deepEqual(result.decision.messages.slice(0, 2), [sibling, queued])
  assert.equal(result.decision.messages.length, 3)
  assert.equal(result.decision.messages[2].source.kind, 'runtime-context')
  assert.equal(result.decision.startsRequestSeries, true)
  const checkpoint = checkpoints(f)[0], prune = f.s.log[checkpoint.seq - 1]
  assert.equal(prune.type, 'compaction/prune')
  assert.equal(prune.data.shadowedTokenCount, exact)
  assert.ok(checkpoint.sourceEventSeqs.includes(late.seq))
  assert.match(checkpoint.data.content[0].text, /SIBLING-RESULT-e41/)
  assert.ok(f.s.batches.some(batch => batch[0] === prune && batch[1] === checkpoint && batch.length === 2))
  assert.equal(f.s.surface.nodes[0], 0)
  assert.ok(!f.s.log.some(e => e.type === 'compaction/start' || e.type === 'compaction/end'))
  const projected = f.s.projected
  f.user('Later input'); assert.ok(f.s.projected > projected)
})

test('lone wake enters after turnEnds; continuation is recorded once and starts a distinct series', async t => {
  const f = await carrierScenario(await sandbox(t))
  assert.ok(f.result.entered)
  assert.equal(f.result.terminals, 1)
  assert.equal(f.result.decision.messages.length, 1)
  assert.equal(f.result.decision.messages[0].source.kind, 'handoff-resume')
  assert.equal(f.result.decision.messages[0].source.handoffId, f.checkpoint.data.source.handoffId)
  assert.equal(f.s.log.filter(e => e.type === 'request/header' && e.data.reason === 'series').length, 1)
  assert.equal(f.s.log.filter(e => e.type === 'user/message' && e.data.content[0].text.includes(handoffArgs.summary)).length, 1)
  assert.ok(!f.s.log.some(e => e.type === 'user/message' && e.data.source.kind === 'handoff-wake'))
})

test('tools share in-flight and pending work; replay and epochs distinguish repeated operations across sessions', async t => {
  const cwd = await sandbox(t), rt = runtime(), one = session(cwd), two = session(cwd, 'other-session-root')
  await rt.install()
  one.user('Original'); two.user('Neighbor')
  const [a, b, c] = await Promise.all([rt.call(one, handoffArgs, 'first'), rt.call(one, handoffArgs, 'concurrent'), rt.call(two)])
  assert.deepEqual(a, b); assert.notEqual(c.handoffPath, a.handoffPath)
  assert.deepEqual(await rt.call(one), a)
  assert.equal(one.inbox.length, 1); assert.equal(two.inbox.length, 1)
  assert.equal((await files(cwd)).length, 4)
  const wake = one.inbox[0]
  rt.dispose(); await rt.install()
  await rt.step(one)
  const first = checkpoints(one)[0]
  assert.equal(rt.project(one.s).epoch, first.seq)
  assert.equal(rt.project(one.s).count, 1)
  await assert.rejects(rt.call(one, handoffArgs, 'first'), /already committed/)
  one.user('Work during second epoch')
  await rt.call(one, undefined, 'second'); await rt.step(one)
  const second = checkpoints(one)[1]
  assert.equal(rt.project(one.s).epoch, second.seq)
  assert.equal(rt.project(one.s).count, 2)
  const view = rt.project(one.s); rt.dispose(); await rt.install()
  assert.deepEqual(rt.project(one.s), view)
  one.inbox.push({ ...wake, id: 'handoff-wake:00000000-0000-0000-0000-000000000000', source: { ...wake.source,
    pending: { ...wake.source.pending, id: '00000000-0000-0000-0000-000000000000' } } })
  assert.equal((await rt.step(one)).entered, false)
  assert.deepEqual(checkpoints(one), [first, second])
  assert.equal((await files(cwd)).length, 6)
})

test('older journal data and existing files are not new epochs', async t => {
  const cwd = await sandbox(t), f = session(cwd), rt = runtime()
  const legacyEvents = [
    ['tool/call', { meta: { newSessionId: 'legacy-session' }, message: { content: [] } }, 'append'],
    ['tool/result', { meta: { newSessionId: 'legacy-session' }, message: { content: [] } }, 'append'],
  ]
  f.s.append(legacyEvents.map(([type, data, surfaceOp]) => [type, data, { surfaceOp }]))
  const v6 = key => rt.ctx.sessionProjections.snapshot(f.s, [key]).values[key]
  const previous = structuredClone(v6('sessionHandoffPressure'))
  await rt.install()
  const definition = rt.projectionDefinition('sessionHandoffInplace')
  assert.equal(definition.key, 'sessionHandoffInplace')
  assert.equal(definition.stateVersion, 1)
  assert.deepEqual(v6('sessionHandoffPressure'), previous)
  f.user('Old conversation')
  f.add('tool/result', { meta: { newSessionId: 'other' }, message: { content: [] } }, 'append')
  const prefix = structuredClone(f.s.log.slice())
  const dir = join(cwd, '.dsh', 'handoffs'); await mkdir(dir, { recursive: true })
  const historical = join(dir, 'old.md'); await writeFile(historical, 'Historical document')
  assert.deepEqual(rt.project(f.s), { epoch: null, count: 0, isSubagent: false, language: 'en', watch: 0.12, recommended: 0.2, urgent: 0.3, handoffPrompt: '' })
  await rt.call(f); await rt.step(f)
  const first = checkpoints(f)[0]
  f.user('Second operation'); await rt.call(f, undefined, 'second'); await rt.step(f)
  const second = checkpoints(f)[1]
  assert.ok(second.seq > first.seq)
  const beforeRollback = rt.project(f.s)
  assert.equal(beforeRollback.epoch, second.seq)
  assert.equal(beforeRollback.count, 2)
  assert.deepEqual(beforeRollback, rt.replay(f.s))
  const logLength = f.s.log.length
  const handoffFiles = [...await files(cwd)].sort()
  assert.equal(await readFile(historical, 'utf8'), 'Historical document')
  assert.deepEqual(f.s.log.slice(0, prefix.length), prefix)
  assert.deepEqual(v6('sessionHandoffPressure'), previous)
  rt.dispose()
  assert.deepEqual(rt.ctx.sessionProjections.snapshot(f.s, ['sessionHandoffInplace']).values.sessionHandoffInplace, undefined)
  const control = runtime({ projection: false })
  assert.deepEqual(control.ctx.sessionProjections.snapshot(f.s, ['sessionHandoffPressure']).values.sessionHandoffPressure, previous)
  control.dispose()
  const replayRt = runtime(); await replayRt.install()
  assert.deepEqual(replayRt.replay(f.s), beforeRollback)
  assert.deepEqual(replayRt.project(f.s), beforeRollback)
  assert.equal(f.s.log.length, logLength)
  assert.deepEqual([...await files(cwd)].sort(), handoffFiles)
})

for (const [window, at, compact] of [[131072, 54477, 57344], [1_000_000, 750000, 800000]]) {
  test(`routes model work below and snapshot at the exact ${window} guard`, async t => {
    const cwd = await sandbox(t), f = session(cwd), rt = runtime({ window })
    const config = f.s.requestHeader()
    assert.deepEqual(guard(config, { context: { contextWindow: window } }, {}), { limit: at, compact })
    let tokens = at - 1, modelChecks = 0, inner = []
    rt.optional.tokenMeter = { measure(s, head) {
      const result = rt.measure(s)
      if (head && checkpoints(f).length === 0) { modelChecks++; return { ...result, totalTokens: tokens } }
      return result
    } }
    rt.ctx.on('agent/pre-step', ({ agent }, next) => { inner.push(rt.optional.tokenMeter.measure(agent.session, config).totalTokens); return next() })
    await rt.install()
    f.system(); f.user('Implement the feature')
    const first = intent(null), other = intent(null, 'Competing intent')
    const below = await rt.step(f, { claimed: [first, other] })
    assert.deepEqual(below.decision.messages, [first]); assert.deepEqual(await files(cwd), [])
    assert.equal(checkpoints(f).length, 0); assert.equal(below.terminals, 1)
    tokens = at
    const over = await rt.step(f, { claimed: [] })
    assert.ok(over.entered); assert.equal(over.terminals, 1)
    assert.equal(f.inbox.length, 0); assert.equal(checkpoints(f).length, 1)
    assert.ok(modelChecks >= 2); assert.ok(inner.at(-1) < compact)
    assert.match(checkpoints(f)[0].data.content[0].text, /Machine snapshot.*[\s\S]+Editor guidance/)
    const epoch = rt.project(f.s).epoch
    await rt.step(f, { claimed: [first, other] })
    assert.equal(rt.project(f.s).epoch, epoch); assert.equal((await files(cwd)).length, 2)
  })
}

test('uses exact model override and provider completion reservation; auto=false uses only the cap', () => {
  const header = { config: { provider: 'provider', model: 'model' } }, info = { context: { contextWindow: 100000 }, defaultMaxTokens: 9000 }
  assert.deepEqual(guard(header, info, { auto: false, thresholdRatio: 0.4 }), { limit: 75000 })
  assert.deepEqual(guard(header, info, { thresholdRatio: 0.5, headroomTokens: 35000,
    modelPolicies: [{ provider: 'other', model: 'model', headroomTokens: 20000 }, { provider: 'provider', model: 'model', headroomTokens: 45000 }] }),
    { compact: 46000, limit: 43700 })
})

test('prepared tool beats a competing emergency intent and uses the model summary', async t => {
  const f = session(await sandbox(t)), rt = runtime()
  await rt.install(); f.user('x'.repeat(90000))
  await rt.call(f); f.inbox.push(intent(null))
  const result = await rt.step(f)
  assert.ok(result.entered)
  assert.equal(checkpoints(f).length, 1); assert.equal((await files(f.s.header.cwd)).length, 2)
  assert.match(checkpoints(f)[0].data.content[0].text, /Model-authored summary/)
})

for (const failure of ['meter', 'model']) test(`emergency pressure failure keeps the old surface (${failure})`, async t => {
  const cwd = await sandbox(t), f = session(cwd), services = failure === 'meter'
    ? { tokenMeter: { measure: () => { throw new Error('meter failure') } } }
    : { llm: { resolveModelInfo: async () => { throw new Error('model failure') } } }
  const rt = runtime({ services }); await rt.install(); f.user('x'.repeat(100000))
  assert.ok(rt.measure(f.s).totalTokens / 131072 >= 0.75)
  const nodes = [...f.s.surface.nodes]
  const result = await rt.step(f, { claimed: [intent(null, 'Steer guidance')], end: () => ({ kind: 'reject' }) })
  assert.deepEqual(result.decision, { kind: 'reject' })
  assert.deepEqual(f.s.surface.nodes, nodes)
  assert.equal(checkpoints(f).length, 0)
  assert.deepEqual(await files(cwd), [])
  assert.ok(!f.s.log.some(event => event.type === 'compaction/prune'))
  assert.ok(!f.s.log.some(event => event.type === 'user/message' && replace(event)))
})

test('system-only or bad pricing leaves the old surface; absent meter alone may replace unpriced', async t => {
  const cwd = await sandbox(t)
  for (const mode of ['empty', 'bad', 'throw', 'absent']) {
    const f = session(cwd, mode), rt = runtime({ meter: mode !== 'absent' })
    if (mode === 'bad') rt.optional.tokenMeter = { measure: () => ({ totalTokens: 99, nodes: [{ seq: 100, heuristicTokens: -1 }] }) }
     if (mode === 'throw') rt.optional.tokenMeter = { measure: () => { throw new Error('temporary meter failure') } }
    await rt.install(); f.system(); if (mode !== 'empty') f.user('Original')
    const nodes = [...f.s.surface.nodes]
    await rt.call(f)
    const { decision, terminals } = await rt.step(f, { end: () => ({ kind: 'reject' }) })
    assert.deepEqual(decision, { kind: 'reject' }); assert.equal(terminals, 1)
    assert.ok(rt.warnings.length > 0); assert.ok(!f.s.log.some(e => e.type === 'compaction/prune'))
    if (mode === 'absent') assert.equal(checkpoints(f).filter(replace).length, 1)
    else assert.deepEqual(f.s.surface.nodes, nodes)
  }
})

test('positional replacement accepts descending endpoints; next rejection or exception cannot duplicate commits', async t => {
  const f = session(await sandbox(t)), rt = runtime()
  await rt.install()
  const old = f.user('old first'), rest = f.user('last by position')
  const updated = f.s.append([['user/message', human('updated first'), { surfaceOp: { op: 'replace', startSeq: old.seq, endSeq: old.seq }, sourceEventSeqs: [old.seq] }]])[0]
  await rt.call(f)
  let n = 0
  await assert.rejects(rt.step(f, { end: () => { n++; throw new Error('inner listener') } }), /inner listener/)
  assert.equal(n, 1)
  assert.deepEqual(checkpoints(f)[0].surfaceOp, { op: 'replace', startSeq: updated.seq, endSeq: rest.seq })
  assert.ok(updated.seq > rest.seq)
  assert.equal((await rt.step(f)).entered, false)
  assert.equal(checkpoints(f).length, 1)
})

test('abort, denied filesystem, failed injection and orphaned pair do not reset context', async t => {
  const cwd = await sandbox(t), f = session(cwd), rt = runtime()
  const blocker = join(cwd, 'file'); await writeFile(blocker, 'existing')
  await rt.install({ handoffDir: blocker })
  f.user('Before')
  await assert.rejects(rt.call(f), /could not prepare/)
  assert.equal(f.inbox.length, 0)
  rt.dispose(); await rt.install()
  const inject = f.agent.inject; f.agent.inject = () => { throw new Error('Denied') }
  await assert.rejects(rt.call(f), /could not prepare/)
  assert.equal((await files(cwd)).length, 2)
  assert.equal((await rt.step(f)).entered, false)
  f.agent.inject = inject
  await rt.call(f)
  const abort = new AbortController(); abort.abort()
  const result = await rt.step(f, { signal: abort.signal })
  assert.equal(result.terminals, 1); assert.equal(result.entered, false)
  assert.equal(checkpoints(f).length, 0)
  assert.equal(f.s.surface.nodes.length, 1)
  await assert.rejects(rt.call(f, handoffArgs, 'aborted', abort.signal))
})

test('subagents, including parent-only origins, have no tool, pressure policy or reset', async t => {
  const cwd = await sandbox(t), rt = runtime()
  await rt.install()
  for (const header of [{ origin: 'subagent' }, { parentSession: 'ancestor' }]) {
    const f = session(cwd, 'child', header)
    f.user('x'.repeat(100000))
    assert.equal(rt.allows(f.agent), false)
    assert.equal(rt.project(f.s).isSubagent, true)
    assert.ok([...rt.sections, ...rt.contexts].every(part => part.text({ agent: f.agent }) === ''))
    await assert.rejects(rt.call(f), /unavailable/)
    const input = intent(null)
    const { decision } = await rt.step(f, { claimed: [input], signal: live() })
    assert.deepEqual(decision.messages, [input])
  }
  assert.deepEqual(await files(cwd), [])
})
