import { randomUUID } from 'node:crypto'
import { natural, record } from './config.js'
import type { Epoch } from './pressure.js'
import type { Meter, Session, SessionEventInput, UserMessage } from './types/dsh.js'

export interface CheckpointData { id: string; epoch: Epoch; continuation: string; language: 'en' | 'ru'; callKey?: string }

export function message(kind: string, text: string, source: Record<string, unknown>, id = randomUUID() as string): UserMessage {
  return { role: 'user', id, source: { ...source, kind }, content: [{ type: 'text', text }] }
}

export function commitCheckpoint(session: Session, pending: CheckpointData, meter: Meter | undefined, warn: (text: string) => void): void {
  const nodes = session.surface.nodes
  const node0IsSystem = nodes.length > 0 && session.eventAt(nodes[0])?.type === 'system/message';
  const firstIdx = node0IsSystem ? 1 : 0;
  const shadowedSeqs = nodes.slice(firstIdx)
  if (!shadowedSeqs.length) throw new Error('No replaceable context')
  const start = shadowedSeqs[0], end = shadowedSeqs[shadowedSeqs.length - 1]
  const input = message('handoff-checkpoint', pending.continuation, {
    handoffId: pending.id, epoch: pending.epoch, language: pending.language,
    ...(pending.callKey ? { callKey: pending.callKey } : {}),
  })
  if (meter === undefined) {
    warn('Session handoff: token meter unavailable; replacing without a shadow price')
    session.append([['user/message', input, {
      surfaceOp: { op: 'replace', startSeq: start, endSeq: end }, sourceEventSeqs: shadowedSeqs,
    }]])
    return
  }
  const priced = meter.measure(session).nodes
  if (priced.length !== nodes.length || priced.some((node, index) => node.seq !== nodes[index] || !natural(node.heuristicTokens))) {
    throw new Error('Token prices do not cover the current surface')
  }
  const prices = priced.slice(firstIdx).map(node => node.heuristicTokens)
  const shadowedTokenCount = prices.reduce((sum, price) => sum + price, 0);
  if (!natural(shadowedTokenCount)) throw new Error('Invalid shadow price')
  const prune: SessionEventInput = ['compaction/prune', { shadowedRange: { start, end }, shadowedSeqs, shadowedTokenCount }]
  const checkpoint: SessionEventInput = ['user/message', input, {
    surfaceOp: { op: 'replace', startSeq: start, endSeq: end }, sourceEventSeqs: [session.seq, ...shadowedSeqs],
  }]
  session.append([prune, checkpoint]);
}

export function isCommitted(session: Session, seq: number, id: string): boolean {
  return session.snapshotEvents(seq).some(event => event.type === 'user/message'
    && record(record(event.data).source).kind === 'handoff-checkpoint'
    && record(record(event.data).source).handoffId === id)
}
