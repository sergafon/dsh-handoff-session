import { emergency, natural, projectionKey, record, type Config } from './config.js'
import type { Event, Header, Host, ModelInfo, Projection, RequestHeader, Session } from './types/dsh.js'

export type Epoch = number | null
interface State { epoch: Epoch; count: number; isSubagent: boolean }
export function isSubagent(header: Header): boolean {
  return header.origin === 'subagent' || Boolean(header.parentSession);
}
export function isEpoch(value: unknown): value is Epoch { return value === null || natural(value) }
export function checkpointId(event: Event): string | undefined {
  if (event.type !== 'user/message' || record(event.surfaceOp).op !== 'replace') return
  const source = record(record(event.data).source)
  if (source.kind === 'handoff-checkpoint' && typeof source.handoffId === 'string' && source.handoffId) return source.handoffId
}
function epochOf(checkpoint: Event): number {
  return checkpoint.seq;
}
export function projection(config: Config): Projection<State, State & Pick<Config, 'language' | 'watch' | 'recommended' | 'urgent' | 'handoffPrompt'>> {
  const { language, watch, recommended, urgent, handoffPrompt } = config
  const stateSchema = { parse(input: unknown): State {
    const { epoch, count, isSubagent: child } = record(input)
    if (!isEpoch(epoch) || !natural(count) || typeof child !== 'boolean') throw new Error('Invalid handoff state')
    return { epoch, count, isSubagent: child }
  } }
  const view = (state: State) => ({ ...state, language, watch, recommended, urgent, handoffPrompt })
  return {
    key: projectionKey, stateVersion: 1, stateSchema,
    init: header => ({ epoch: null, count: 0, isSubagent: isSubagent(header) }),
    apply: (state, event) => checkpointId(event) !== undefined
      ? { ...state, epoch: epochOf(event), count: state.count + 1 } : state,
    wire: { summary: false, view, viewSchema: { parse: value => view(stateSchema.parse(value)) } },
  }
}
export function currentEpoch(ctx: Host, session: Session): Epoch {
  const value = record(ctx.sessionProjections.snapshot(session, [projectionKey]).values[projectionKey]).epoch
  if (!isEpoch(value)) throw new Error('Session handoff epoch is unavailable')
  return value
}
export function pressure(ctx: Host, session: Session): { ratio: number; window: number } | undefined {
  const { projectedTokens, contextWindow } = record(ctx.sessionProjections.snapshot(session, ['contextPressure']).values.contextPressure)
  if (!natural(projectedTokens) || !natural(contextWindow) || contextWindow === 0) return
  return { ratio: projectedTokens / contextWindow, window: contextWindow }
}

export function pressureLevel(ratio: number, config: Config): string {
  return ratio >= config.urgent ? 'urgent' : ratio >= config.recommended ? 'recommended' : ratio >= config.watch ? 'watch' : 'low'
}

// dsh-compaction-basic 0.2.2-rc.5, config.ts:123–131,172–194.
export function guard(header: RequestHeader, info: ModelInfo, raw: unknown): { limit: number; compact?: number } | undefined {
  const window = info.context?.contextWindow
  if (!natural(window) || window === 0) return
  const cap = Math.floor(window * emergency)
  const config = record(raw)
  if (config.auto === false) return { limit: cap }
  const override = Array.isArray(config.modelPolicies) ? config.modelPolicies.map(record).find(policy =>
    policy.provider === header.config.provider && policy.model === header.config.model) : undefined
  const ratio = override?.thresholdRatio ?? config.thresholdRatio ?? 0.8
  const headroom = override?.headroomTokens ?? config.headroomTokens ?? 65_536
  const reserved = header.config.maxTokens ?? info.defaultMaxTokens ?? 0
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio > 1 || !natural(headroom) || !natural(reserved)) return
  const compact = Math.floor(Math.min(window * ratio, window - reserved - headroom))
  return { compact, limit: Math.min(cap, Math.max(1, compact - Math.max(1024, Math.floor(compact * 0.05)))) }
}

export async function emergencyPressure(ctx: Host, session: Session, signal: AbortSignal): Promise<{ reached: boolean; compact?: number }> {
  const meter = ctx.get('tokenMeter')
  const header = session.requestHeader()
  const resolver = ctx.get('llm')
  if (typeof meter?.measure === 'function' && header?.config.provider && header.config.model && typeof resolver?.resolveModelInfo === 'function') {
    let info: ModelInfo | undefined
    try {
      info = await resolver.resolveModelInfo(header.config.provider, header.config.model, signal)
      const gate = guard(header, info, ctx.get('compaction')?.config)
      if (!gate) return { reached: false }
      const measured = meter.measure(session, header).totalTokens
      if (typeof measured !== 'number' || !Number.isFinite(measured) || measured < 0) return { reached: false }
      return { reached: measured >= gate.limit, compact: gate.compact }
    } catch {
      signal.throwIfAborted()
      return { reached: false }
    }
  }
  return { reached: (pressure(ctx, session)?.ratio ?? -1) >= emergency }
}