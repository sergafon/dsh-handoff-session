import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { apply } from '../../dist/index.js'

export const live = () => new AbortController().signal
export const human = (text, source = {}, id = randomUUID()) => ({ role: 'user', id, source: { kind: 'user', ...source }, content: [{ type: 'text', text }] })
export const handoffArgs = { summary: 'Model-authored summary', nextPrompt: 'Continue the implementation', decisions: 'Chosen model decision' }
export const intent = (epoch, text = 'Editor guidance') => human(text, { rpcId: `dsh-handoff:v1:${epoch}:guidance:${randomUUID()}` })
export async function sandbox(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'handoff-runtime-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  return cwd
}
const cost = data => JSON.stringify(data.message?.content ?? data.content).length + 7

export function session(cwd, id = 'session-root', header = {}) {
  const log = [], batches = [], inbox = [], queued = []
  const surface = { nodes: [] }
  let claim, projected = 0
  const append = inputs => {
    const nodes = [...surface.nodes]
    let tokens = projected, armed = claim
    const staged = inputs.map(([type, data, opts], i) => {
      const seq = log.length + i
      const event = { type, data, seq, time: seq + 100, ...opts }
      if (type === 'compaction/prune') armed = data
      else {
        if (opts?.surfaceOp === 'append') { nodes.push(seq); tokens += cost(data) }
        else if (opts?.surfaceOp?.op === 'replace') {
          const { startSeq, endSeq } = opts.surfaceOp
          const start = nodes.indexOf(startSeq), end = nodes.indexOf(endSeq)
          assert.ok(start >= 0 && end >= start)
          assert.notEqual(start === 0 && log[nodes[0]]?.type === 'system/message' && type !== 'system/message', true, 'protected system node')
          const coverage = nodes.slice(start, end + 1)
          assert.ok(coverage.every(value => opts.sourceEventSeqs.includes(value)))
          if (armed) {
            assert.deepEqual(armed.shadowedRange, { start: startSeq, end: endSeq })
            assert.deepEqual(armed.shadowedSeqs, coverage)
            assert.deepEqual(opts.sourceEventSeqs, [seq - 1, ...coverage])
            tokens += cost(data) - armed.shadowedTokenCount
          }
          nodes.splice(start, end - start + 1, seq)
        }
        armed = undefined
      }
      return event
    })
    log.push(...staged); surface.nodes = nodes; projected = tokens; claim = armed; batches.push(staged)
    return staged
  }
  const s = { id, header: { cwd, ...header }, log, batches, surface, get seq() { return log.length }, append,
    get projected() { return projected }, eventAt(seq) { return log[seq] }, snapshotEvents(from, to) { return log.slice(from, to) },
    requestHeader() { return { config: { provider: 'p', model: 'm', maxTokens: 8192 } } } }
  const agent = { session: s, inbox: { get nextStep() { return inbox } }, inject(msg) {
    append([['agent/inbox/spliced', { target: 'next-step', start: inbox.length, inserted: [msg] }]])
    inbox.push(msg)
  } }
  return { s, agent, inbox, queued, add: (type, data, surfaceOp) => append([[type, data, surfaceOp && { surfaceOp }]])[0],
    system: (text = 'system') => append([['system/message', { message: human(text, { kind: 'system-prompt' }) }, { surfaceOp: 'append' }]])[0],
    user: text => append([['user/message', human(text), { surfaceOp: 'append' }]])[0] }
}

export function runtime({ meter = true, window = 131072, services = {}, projection = true } = {}) {
  const hooks = [], events = [], warnings = [], sections = [], contexts = [], disposers = [], projectionRegistry = new Map()
  const legacyProjection = {
    key: 'sessionHandoffPressure', stateVersion: 6,
    stateSchema: { parse: value => value },
    init: () => ({ handoffSucceeded: false, version: 6, newSessionId: undefined }),
    apply: (state, event) => {
      const id = event.data?.meta?.newSessionId
      return !state.handoffSucceeded && typeof id === 'string' && id
        ? { handoffSucceeded: true, version: 6, newSessionId: id } : state
    },
    wire: { summary: false, view: state => state, viewSchema: { parse: value => value } },
  }
  projectionRegistry.set(legacyProjection.key, legacyProjection)
  let definition, tool, allowed
  const folds = new WeakMap()
  const nativeMeasure = s => { const nodes = s.surface.nodes.map(seq => ({ seq, heuristicTokens: cost(s.eventAt(seq).data) }));
    return { totalTokens: nodes.reduce((a, b) => a + b.heuristicTokens, 0), nodes } }
  const optional = { llm: { async resolveModelInfo() { return { context: { contextWindow: window } } } },
    tokenMeter: meter ? { measure: nativeMeasure } : undefined, ...services }
  function register(list, value, prepend = false) {
    if (prepend) list.unshift(value); else list.push(value)
    const stop = () => { const at = list.indexOf(value); if (at !== -1) list.splice(at, 1) }
    disposers.push(stop)
    return stop
  }
  const projectDefinition = (s, def) => {
    if (!def) return undefined
    let fold = folds.get(s)
    if (!fold || fold.def !== def || fold.length > s.log.length) fold = { def, length: 0, state: def.init(s.header, 0) }
    while (fold.length < s.log.length) fold.state = def.apply(fold.state, s.log[fold.length++])
    folds.set(s, fold)
    return def.wire.viewSchema.parse(def.wire.view(fold.state))
  }
  const ctx = { get: name => optional[name], logger: { warn: text => warnings.push(text) },
    effect(fn) { disposers.push(fn()) },
    on(name, fn, { prepend } = {}) { return register(name === 'agent/pre-step' ? hooks : events, fn, prepend) },
    sessionProjections: { async register(def) {
      definition = def; projectionRegistry.set(def.key, def)
      const stop = () => { projectionRegistry.delete(def.key); if (definition === def) definition = undefined }
      disposers.push(stop)
      return stop
    }, snapshot(s, keys) {
      return { values: Object.fromEntries(keys.map(key => [key, key === 'contextPressure' && projection
        ? { projectedTokens: s.projected, contextWindow: window }
        : projectDefinition(s, projectionRegistry.get(key))])) }
    } },
    systemPrompt: { section: val => register(sections, val), context: val => register(contexts, val) },
    tools: { register(val, options) { tool = val; allowed = options.when } } }
  const replay = (s, def = definition) => def.wire.viewSchema.parse(def.wire.view(s.log.reduce(def.apply, def.init(s.header, 0))))
  const project = s => {
    const def = projectionRegistry.get('sessionHandoffInplace') ?? definition
    if (!def) return undefined
    let fold = folds.get(s)
    if (!fold || fold.def !== def || fold.length > s.log.length) fold = { def, length: 0, state: def.init(s.header, 0) }
    while (fold.length < s.log.length) fold.state = def.apply(fold.state, s.log[fold.length++])
    folds.set(s, fold)
    return def.wire.viewSchema.parse(def.wire.view(fold.state))
  }
  async function step(f, { claimed, turn = 1, step = 2, signal = live(), turnEnds = true, end, reminder = false, includePluginContext = false } = {}) {
    const messages = claimed ?? [...f.inbox.splice(0), ...f.queued.splice(0, 1)]
    const payload = { agent: f.agent, messages, turn, step, signal }
    if (includePluginContext) contexts.forEach(value => value.text(payload)) // assembly is before waterfall
    if (messages.length > 0) f.add('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: messages.length, inserted: [] })
    let terminals = 0
    const decision = await hooks.reduceRight((next, hook) => () => hook(payload, next), async () => {
      terminals++
      return end ? end() : { kind: 'enter', messages: reminder ? [...messages, human('Native runtime reminder', { kind: 'runtime-context' })] : messages }
    })()
    const entered = !signal.aborted && decision.kind === 'enter' && (decision.messages.length > 0 || (!turnEnds && step > 1))
    if (entered) {
      f.add('step/start', { turn, step })
      for (const message of decision.messages) f.add('user/message', message, 'append')
      if (decision.startsRequestSeries) f.add('request/header', { reason: 'series' })
    }
    return { decision, entered, terminals }
  }
  return { ctx, hooks, warnings, sections, contexts, get tool() { return tool }, allows: agent => allowed({ agent }),
    projectionDefinition: key => projectionRegistry.get(key),
    install: config => apply(ctx, config), project, replay, step, optional, measure: nativeMeasure,
    dispose() { disposers.splice(0).reverse().forEach(fn => fn()) },
    call: (f, args = handoffArgs, callId = randomUUID(), signal = live()) => tool.execute(args, { agent: f.agent, callId, signal }) }
}

export function checkpoints(f) { return f.s.log.filter(event => event.type === 'user/message' && event.data.source.kind === 'handoff-checkpoint') }
export async function carrierScenario(cwd, queued = false) {
  const rt = runtime({ projection: false }), f = session(cwd)
  await rt.install()
  f.system(); f.user('Actual owner work'); await rt.call(f)
  if (queued) f.queued.push(human('Continue from the handoff checkpoint above.'))
  const result = await rt.step(f, { includePluginContext: true })
  return { ...f, result, rt, checkpoint: checkpoints(f)[0] }
}
