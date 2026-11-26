import { emergency, natural, projectionKey, record } from './config.js';
export function isSubagent(header) {
    return header.origin === 'subagent' || Boolean(header.parentSession);
}
export function isEpoch(value) { return value === null || natural(value); }
export function checkpointId(event) {
    if (event.type !== 'user/message' || record(event.surfaceOp).op !== 'replace')
        return;
    const source = record(record(event.data).source);
    if (source.kind === 'handoff-checkpoint' && typeof source.handoffId === 'string' && source.handoffId)
        return source.handoffId;
}
function epochOf(checkpoint) {
    return checkpoint.seq;
}
export function projection(config) {
    const { language, watch, recommended, urgent, handoffPrompt } = config;
    const stateSchema = { parse(input) {
            const { epoch, count, isSubagent: child } = record(input);
            if (!isEpoch(epoch) || !natural(count) || typeof child !== 'boolean')
                throw new Error('Invalid handoff state');
            return { epoch, count, isSubagent: child };
        } };
    const view = (state) => ({ ...state, language, watch, recommended, urgent, handoffPrompt });
    return {
        key: projectionKey, stateVersion: 1, stateSchema,
        init: header => ({ epoch: null, count: 0, isSubagent: isSubagent(header) }),
        apply: (state, event) => checkpointId(event) !== undefined
            ? { ...state, epoch: epochOf(event), count: state.count + 1 } : state,
        wire: { summary: false, view, viewSchema: { parse: value => view(stateSchema.parse(value)) } },
    };
}
export function currentEpoch(ctx, session) {
    const value = record(ctx.sessionProjections.snapshot(session, [projectionKey]).values[projectionKey]).epoch;
    if (!isEpoch(value))
        throw new Error('Session handoff epoch is unavailable');
    return value;
}
export function pressure(ctx, session) {
    const { projectedTokens, contextWindow } = record(ctx.sessionProjections.snapshot(session, ['contextPressure']).values.contextPressure);
    if (!natural(projectedTokens) || !natural(contextWindow) || contextWindow === 0)
        return;
    return { ratio: projectedTokens / contextWindow, window: contextWindow };
}
export function pressureLevel(ratio, config) {
    return ratio >= config.urgent ? 'urgent' : ratio >= config.recommended ? 'recommended' : ratio >= config.watch ? 'watch' : 'low';
}
// dsh-compaction-basic 0.2.2-rc.5, config.ts:123–131,172–194.
export function guard(header, info, raw) {
    const window = info.context?.contextWindow;
    if (!natural(window) || window === 0)
        return;
    const cap = Math.floor(window * emergency);
    const config = record(raw);
    if (config.auto === false)
        return { limit: cap };
    const override = Array.isArray(config.modelPolicies) ? config.modelPolicies.map(record).find(policy => policy.provider === header.config.provider && policy.model === header.config.model) : undefined;
    const ratio = override?.thresholdRatio ?? config.thresholdRatio ?? 0.8;
    const headroom = override?.headroomTokens ?? config.headroomTokens ?? 65_536;
    const reserved = header.config.maxTokens ?? info.defaultMaxTokens ?? 0;
    if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio > 1 || !natural(headroom) || !natural(reserved))
        return;
    const compact = Math.floor(Math.min(window * ratio, window - reserved - headroom));
    return { compact, limit: Math.min(cap, Math.max(1, compact - Math.max(1024, Math.floor(compact * 0.05)))) };
}
export async function emergencyPressure(ctx, session, signal) {
    const meter = ctx.get('tokenMeter');
    const header = session.requestHeader();
    const resolver = ctx.get('llm');
    if (typeof meter?.measure === 'function' && header?.config.provider && header.config.model && typeof resolver?.resolveModelInfo === 'function') {
        let info;
        try {
            info = await resolver.resolveModelInfo(header.config.provider, header.config.model, signal);
            const gate = guard(header, info, ctx.get('compaction')?.config);
            if (!gate)
                return { reached: false };
            const measured = meter.measure(session, header).totalTokens;
            if (typeof measured !== 'number' || !Number.isFinite(measured) || measured < 0)
                return { reached: false };
            return { reached: measured >= gate.limit, compact: gate.compact };
        }
        catch {
            signal.throwIfAborted();
            return { reached: false };
        }
    }
    return { reached: (pressure(ctx, session)?.ratio ?? -1) >= emergency };
}
