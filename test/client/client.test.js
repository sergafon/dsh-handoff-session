import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { randomUUID } from 'node:crypto'
import { carrierScenario, human, sandbox } from '../host/fixture.js'

const client = readFileSync(new URL('../../dist/client.js', import.meta.url), 'utf8')
const noop = () => {}
function fake({ initialAuto, initialThreshold, noRegistry = false, portal = false, prompt = async () => ({ ok: true }) } = {}) {
  const storage = new Map()
  if (initialAuto !== undefined) storage.set('dsh-handoff-session.auto', String(initialAuto))
  if (initialThreshold !== undefined) storage.set('dsh-handoff-session.threshold', String(initialThreshold))
  const slots = new Map(), effects = [], hooks = [], listeners = new Map(), timers = new Map(), sent = [], warnings = [], portals = []
  let cursor, definition, module, timer = 0
  const events = { addEventListener(k, fn) { listeners.set(k, fn) }, removeEventListener(k, fn) { if (listeners.get(k) === fn) listeners.delete(k) } }
  const body = portal ? { nodeName: 'BODY' } : undefined
  const document = { ...events, ...(body ? { body } : {}), createElement: () => ({ remove: noop }), head: { append: noop } }
  const window = { ...events, crypto: { randomUUID }, localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    __ModuleLoader__: { load(value) { module = value } }, setTimeout(fn) { timers.set(++timer, fn); return timer }, clearTimeout(t) { timers.delete(t) } }
  vm.runInNewContext(client, { window, document, AbortController })
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) { const index = cursor++; hooks[index] ??= { value: typeof initial === 'function' ? initial() : initial }; return [hooks[index].value, value => { hooks[index].value = value }] },
    useRef(initial) { const index = cursor++; return hooks[index] ??= { current: initial } },
    useEffect(fn, deps) { const index = cursor++; const old = hooks[index]; if (!old || deps.some((v, i) => !Object.is(v, old.deps[i]))) effects.push(() => { old?.stop?.(); hooks[index] = { deps, stop: fn() } }) },
  }
  const req = name => {
    if (name === 'react') return react
    if (name === 'react-dom' && portal) return { createPortal: (node, container) => { const entry = { type: 'portal', node, container, children: [node] }; portals.push(entry); return entry } }
    throw new Error(`Unexpected module: ${name}`)
  }
  const teardown = []
  module.factory(req).apply({
    effect: fn => teardown.push(fn()), locale: { register: () => noop }, logger: { warn: text => warnings.push(text) },
    slots: { inject: (_name, fn) => fn(), register(options, component) { slots.set(options.name, component); return () => slots.delete(options.name) } },
    get: () => noRegistry ? undefined : { events: { register(value) { definition = value; return () => { definition = undefined } } } },
    sessions: { binding(sessionId) { return { session: { prompt(content, mode, signal, id) { sent.push({ sessionId, content, mode, signal, id }); return prompt() } } } } },
  })
  return { storage, slots, sent, warnings, listeners, timers, portals, body, get definition() { return definition },
    activate() { module.factory(req).apply({
      effect: fn => teardown.push(fn()), locale: { register: () => noop }, logger: { warn: text => warnings.push(text) },
      slots: { inject: (_name, fn) => fn(), register(options, component) { slots.set(options.name, component); return () => slots.delete(options.name) } },
      get: () => noRegistry ? undefined : { events: { register(value) { definition = value; return () => { definition = undefined } } } },
      sessions: { binding(sessionId) { return { session: { prompt(content, mode, signal, id) { sent.push({ sessionId, content, mode, signal, id }); return prompt() } } } } },
    }) },
    mount(sessionId, { epoch = null, projectedTokens = 0, contextWindow = 10000, running = false, isSubagent = false, language = 'en', handoffPrompt = '' } = {}) {
      const dock = slots.get('conversation.composer.dock')({ sessionId, useProjection: key => key === 'contextPressure' ? { projectedTokens, contextWindow } : { epoch, language, isSubagent, handoffPrompt }, useSession: fn => fn({ running }) })
      cursor = 0
      const tree = dock.type(dock.props)
      effects.splice(0).forEach(fn => fn())
      return tree
    }, unmount() { hooks.splice(0).forEach(hook => hook?.stop?.()) }, dispose() { teardown.reverse().forEach(fn => fn()) } }
}
const nodes = (tree, selector) => [tree, ...(tree?.children ?? []).flatMap(child => nodes(child, selector))].filter(selector)
const button = (tree, label) => nodes(tree, n => n?.type === 'button' && (label === undefined || n.children.includes(label)))[0]
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

// The assembler resolves exclusive claims per target before accepting matches (rc.5
// assembler.ts:583–623). The native message definition only accepts append-origin
// user/messages; system-message observes replacements, without publishing a row.
function visible(events, plugin) {
  const contexts = new Map(), native = []
  for (const event of events) {
    const match = plugin?.match(event)
    if (plugin?.target === 'chat' && match?.exclusive) {
      const context = contexts.get(match.id) ?? { key: `session-root:${match.id}`, id: match.id }
      if (match.role === 'start') context.state = plugin.start(context, { event, location: { kind: 'step' } })
      else if (context.state) context.state = plugin.update(context, { event, location: { kind: 'step' } })
      contexts.set(match.id, context)
      continue
    }
    if (event.type === 'user/message' && event.surfaceOp === 'append') native.push({ kind: event.data.source.kind === 'user' ? 'user' : 'context', data: event.data })
  }
  return [...contexts.values()].map(context => plugin.buildViewNode(context)).filter(Boolean).concat(native)
}

for (const queued of [false, true]) test(`exclusive divider has one row with ${queued ? 'a real queued message' : 'no other input'}`, async t => {
  const f = await carrierScenario(await sandbox(t), queued), ui = fake()
  const prefix = f.s.log.slice(0, f.checkpoint.seq - 1)
  const events = f.s.log.slice(f.checkpoint.seq - 1)
  assert.equal(visible(prefix.concat(events), ui.definition).length - visible(prefix, ui.definition).length, queued ? 2 : 1)
  const rows = visible(events, ui.definition)
  assert.equal(rows[0].kind, 'handoff-divider')
  assert.equal(rows[0].anchorSeq, f.checkpoint.seq)
  assert.deepEqual(Object.keys(rows[0].data), ['language'])
  assert.equal(ui.slots.get('conversation.chat.node')({ node: rows[0] }).props.role, 'separator')
  if (queued) assert.deepEqual(rows[1].data.content, human('Continue from the handoff checkpoint above.').content)
  assert.deepEqual(structuredClone(visible(events, fake().definition)), structuredClone(rows))
  assert.equal(visible([{ type: 'user/message', seq: 1, data: human('Ordinary context', { kind: 'runtime-context' }), surfaceOp: 'append' }], ui.definition).length, 1)
})

test('auto is enabled by default, respects threshold override and opt-out, sends once per epoch, and suppresses children', async () => {
  const off = fake({ initialAuto: false })
  off.mount('muted', { projectedTokens: 2500 }); await flush()
  assert.equal(off.sent.length, 0)
  off.unmount(); off.dispose()

  const ui = fake({ initialThreshold: 25 })
  ui.mount('first', { projectedTokens: 2500, contextWindow: 0 }); await flush()
  ui.mount('first', { projectedTokens: 2500, isSubagent: true }); await flush()
  ui.mount('first', { projectedTokens: 2200, handoffPrompt: 'Configured' }); await flush()
  assert.equal(ui.sent.length, 0)
  ui.mount('first', { projectedTokens: 2500, handoffPrompt: 'Configured' }); await flush()
  ui.mount('first', { projectedTokens: 4500, handoffPrompt: 'Configured' }); await flush()
  assert.equal(ui.sent.length, 1)
  assert.equal(ui.sent[0].content[0].text, 'Configured'); assert.equal(ui.sent[0].mode, 'steer')
  assert.match(ui.sent[0].id, /^dsh-handoff:v1:null:guidance:/)
  ui.mount('first', { epoch: 27, projectedTokens: 100 }); await flush()
  ui.mount('first', { epoch: 27, projectedTokens: 2500 }); await flush()
  assert.equal(ui.sent.length, 2); assert.match(ui.sent[1].id, /^dsh-handoff:v1:27:default:/)
  ui.unmount(); ui.dispose()
  assert.equal(ui.slots.get('conversation.composer.dock'), undefined)
  ui.activate()
  ui.mount('first', { epoch: 28, projectedTokens: 2500 }); await flush()
  assert.equal([...ui.slots.keys()].filter(name => name === 'conversation.composer.dock').length, 1)
})

test('alert colors take precedence over auto state at recommended and urgent thresholds', async () => {
  const recommended = fake({ initialThreshold: 25 })
  const recommendedTree = recommended.mount('recommended', { projectedTokens: 3000, contextWindow: 10000 })
  const recommendedButton = button(recommendedTree)
  assert.equal(recommendedButton.props['data-auto'], 'true')
  assert.equal(recommendedButton.props['data-alert'], 'true')
  assert.match(recommendedButton.props.style.color, /state-warn-primary/)
  const urgent = fake({ initialThreshold: 25 })
  const urgentButton = button(urgent.mount('urgent', { projectedTokens: 3600, contextWindow: 10000 }))
  assert.equal(urgentButton.props['data-auto'], 'true')
  assert.equal(urgentButton.props['data-alert'], 'true')
  assert.match(urgentButton.props.style.color, /state-error-primary/)
  recommended.dispose(); urgent.dispose()
})

test('storage threshold changes sync across tabs and open popovers suppress auto handoff', async () => {
  const synced = fake({ initialThreshold: 20 })
  synced.mount('synced', { projectedTokens: 3500, contextWindow: 10000 })
  synced.listeners.get('storage')({ key: 'dsh-handoff-session.threshold', newValue: '40' })
  const syncedButton = button(synced.mount('synced', { projectedTokens: 3500, contextWindow: 10000 }))
  assert.match(syncedButton.props.title, /35% \/ 40%/)
  synced.dispose()
  const open = fake({ initialThreshold: 25 })
  const closed = open.mount('open', { projectedTokens: 0, contextWindow: 10000 })
  button(closed).props.onClick()
  open.mount('open', { projectedTokens: 5000, contextWindow: 10000 })
  await flush()
  assert.equal(open.sent.length, 0)
  open.dispose()
})

test('dock is icon-only, panel edits threshold and auto switch without prompt editor, retry keeps request id', async () => {
  const ui = fake({ noRegistry: true, prompt: async () => ({ ok: false }) })
  const options = { contextWindow: 0, language: 'ru', handoffPrompt: 'Configured prompt' }
  assert.equal(nodes(ui.mount('first', options), n => n?.props?.id === 'dsh-handoff-panel').length, 0)
  const open = () => { button(ui.mount('first', options)).props.onClick(); return ui.mount('first', options) }
  const tree = open()
  const pill = button(tree)
  assert.equal(pill.children.some(child => typeof child === 'string'), false)
  assert.equal(nodes(pill, n => n?.type === 'svg').length, 1)
  assert.equal(nodes(tree, n => n?.type === 'textarea').length, 0)
  assert.equal(nodes(tree, n => n?.props?.className === 'dsh-handoff-metric').length, 0)
  assert.equal(nodes(tree, n => n?.props?.id === 'dsh-handoff-panel')[0].props['data-inline'], 'true')
  assert.match(pill.props.title, /Недоступно/)
  const thresholdInput = nodes(tree, n => n?.type === 'input' && n?.props?.type === 'number')[0]
  thresholdInput.props.onChange({ target: { value: '35' } })
  assert.equal(ui.storage.get('dsh-handoff-session.threshold'), '35')
  button(ui.mount('first', options), '+').props.onClick()
  assert.equal(ui.storage.get('dsh-handoff-session.threshold'), '36')
  button(ui.mount('first', options), '−').props.onClick()
  assert.equal(ui.storage.get('dsh-handoff-session.threshold'), '35')
  thresholdInput.props.onBlur({ target: { value: '99' } })
  assert.equal(ui.storage.get('dsh-handoff-session.threshold'), '74')
  const autoSwitch = nodes(tree, n => n?.type === 'button' && n?.props?.role === 'switch')[0]
  assert.equal(autoSwitch.props['aria-checked'], true)
  autoSwitch.props.onClick()
  assert.equal(ui.storage.get('dsh-handoff-session.auto'), 'false')
  button(ui.mount('first', options), 'Передать сейчас').props.onClick()
  assert.equal(button(ui.mount('first', options)).props['aria-expanded'], false)
  assert.equal(nodes(open(), n => n?.props?.className === 'dsh-handoff-status').length, 0)
  await flush()
  const failed = ui.mount('first', options)
  assert.equal(nodes(failed, n => n?.props?.role === 'alert').length, 1)
  button(failed, 'Повторить').props.onClick()
  assert.equal(button(ui.mount('first', options)).props['aria-expanded'], false)
  await flush()
  assert.equal(ui.sent[0].id, ui.sent[1].id); assert.equal(ui.sent[1].content[0].text, 'Configured prompt')
  open(); ui.listeners.get('keydown')({ key: 'Escape', stopPropagation: noop })
  assert.equal(button(ui.mount('first', options)).props['aria-expanded'], false)
  open(); ui.listeners.get('pointerdown')({ target: null })
  assert.equal(button(ui.mount('first', options)).props['aria-expanded'], false)
  assert.equal(ui.warnings.length, 1)
  ui.unmount(); assert.equal(ui.listeners.size, 0)
})

test('timeouts and unmount abort only their own request; switching chats leaves state isolated', async () => {
  const ui = fake({ prompt: () => new Promise(noop) })
  const open = id => { button(ui.mount(id)).props.onClick(); return ui.mount(id) }
  button(open('first'), 'Hand off now').props.onClick(); await flush()
  assert.equal(button(ui.mount('first')).props['aria-expanded'], false)
  const id = ui.sent[0].id
  ;[...ui.timers.values()][0]()
  assert.ok(ui.sent[0].signal.aborted)
  button(open('first'), 'Retry').props.onClick(); await flush()
  assert.equal(ui.sent[1].id, id)
  ui.unmount(); assert.ok(ui.sent[1].signal.aborted); assert.equal(ui.timers.size, 0)
  button(open('second'), 'Hand off now').props.onClick(); await flush()
  assert.equal(ui.sent.at(-1).sessionId, 'second'); assert.notEqual(ui.sent.at(-1).id, id)
  ui.unmount()
})

test('popover renders into document.body portal with MenuSurface material and ignores clicks inside portal panel', () => {
  const ui = fake({ portal: true })
  const closed = ui.mount('portal-chat', { projectedTokens: 1200, language: 'ru' })
  assert.equal(ui.portals.length, 0)
  assert.equal(nodes(closed, n => n?.props?.id === 'dsh-handoff-panel').length, 0)
  button(closed).props.onClick()
  const opened = ui.mount('portal-chat', { projectedTokens: 1200, language: 'ru' })
  assert.equal(ui.portals.length, 1)
  assert.equal(ui.portals[0].container, ui.body)
  const panel = ui.portals[0].node
  assert.equal(panel.props.id, 'dsh-handoff-panel')
  assert.equal(panel.props['data-menu-material'], 'translucent')
  assert.equal(panel.props['data-inline'], undefined)
  assert.equal(panel.children[0].props.className, 'dsh-handoff-material')
  assert.deepEqual(
    panel.children.slice(1).filter(Boolean).map(child => child.props.className),
    ['dsh-handoff-row', 'dsh-handoff-row dsh-handoff-row-toggle', 'dsh-handoff-action'],
  )
  assert.equal(nodes(opened, n => n?.props?.className === 'dsh-handoff-auto-dot').length, 0)
  assert.equal(button(opened).props['data-auto'], 'true')
  assert.equal(nodes(panel, n => n?.props?.className === 'dsh-handoff-sep').length, 0)
  assert.equal(nodes(panel, n => n?.props?.className === 'dsh-handoff-meter').length, 0)
  assert.equal(nodes(panel, n => n?.props?.className === 'dsh-handoff-metric').length, 0)
  assert.match(button(opened).props.title, /12% \/ 20%/)
  assert.equal(nodes(panel, n => n?.type === 'button' && n.children.includes('Передать сейчас')).length, 1)
  assert.equal(nodes(panel, n => n?.type === 'button' && n?.props?.role === 'switch').length, 1)
  assert.equal(nodes(panel, n => n?.type === 'input' && n?.props?.type === 'number').length, 1)
  const inside = { id: 'inside-panel' }
  const outside = { id: 'outside' }
  opened.props.ref.current = { contains: () => false }
  panel.props.ref.current = { contains: target => target === inside }
  ui.listeners.get('pointerdown')({ target: inside })
  assert.equal(button(ui.mount('portal-chat', { projectedTokens: 1200, language: 'ru' })).props['aria-expanded'], true)
  ui.listeners.get('pointerdown')({ target: outside })
  assert.equal(button(ui.mount('portal-chat', { projectedTokens: 1200, language: 'ru' })).props['aria-expanded'], false)
  ui.unmount()
})
