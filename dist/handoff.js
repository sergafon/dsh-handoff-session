import { createHash, randomUUID } from 'node:crypto';
import { natural, record, string } from './config.js';
import { commitCheckpoint, isCommitted, message } from './checkpoint.js';
import { lateResults, machineSummary, summaryOf, verifyPair, writeArtifacts } from './document.js';
import { currentEpoch, emergencyPressure, isEpoch, isSubagent } from './pressure.js';
import { blockText } from './snapshot.js';
const wakeKind = 'handoff-wake';
const operationId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const requestPattern = /^dsh-handoff:v1:(null|0|[1-9]\d*):(guidance|default):([a-f0-9-]{36})$/u;
function intentOf(input) {
    if (input.source.kind !== 'user')
        return;
    const rpcId = string(input.source.rpcId), parts = requestPattern.exec(rpcId);
    if (!parts || !operationId.test(parts[3]))
        return;
    const epoch = parts[1] === 'null' ? null : Number(parts[1]);
    if (!isEpoch(epoch))
        return;
    return { id: parts[3], epoch, rpcId, guidance: parts[2] === 'guidance' ? blockText(input.content) : '' };
}
function readWake(input, session) {
    const source = input.source;
    if (source.kind !== wakeKind || source.sessionId !== session.id)
        return;
    const { id, epoch, continuation, handoffPath, transcriptPath, cut, language, callKey } = record(source.pending);
    if (typeof id !== 'string' || !operationId.test(id) || input.id !== `handoff-wake:${id}` || !isEpoch(epoch)
        || !natural(cut) || cut > session.seq || (epoch !== null && epoch >= cut)
        || (language !== 'en' && language !== 'ru') || (callKey !== undefined && (typeof callKey !== 'string' || !/^[0-9a-f]{64}$/u.test(callKey)))
        || typeof continuation !== 'string' || !continuation.trim() || continuation.length > 8000
        || typeof handoffPath !== 'string' || typeof transcriptPath !== 'string')
        return;
    return { id, epoch, language, sessionId: session.id, cut, continuation, handoffPath, transcriptPath, callKey };
}
function enqueueWake(agent, pending) {
    agent.inject(message(wakeKind, 'Handoff boundary', { sessionId: agent.session.id, pending }, `handoff-wake:${pending.id}`));
}
function wakeIfNeeded(agent, pending) {
    const captured = () => agent.inbox.nextStep.some(input => readWake(input, agent.session)?.id === pending.id);
    try {
        inject(agent, pending);
    }
    catch (error) {
        if (!captured())
            throw error;
    }
    if (!captured())
        throw new Error('No handoff wake was accepted');
}
function inject(agent, pending) {
    enqueueWake(agent, pending);
}
function epochCheck(pending, epoch) {
    if (pending.epoch !== epoch)
        throw new Error('Stale handoff epoch');
}
function completedCall(session, key) {
    for (let seq = session.seq - 1; seq >= 0; seq--) {
        const event = session.eventAt(seq);
        const source = record(record(event?.data).source);
        if (event?.type === 'user/message' && source.kind === 'handoff-checkpoint' && source.callKey === key)
            return true;
    }
    return false;
}
function rewrite(decision, suppressed, pending, fault) {
    if (decision.kind === 'reject' || (!suppressed.size && !pending && !fault))
        return decision;
    const isOwnWake = (message) => suppressed.has(message.id)
        && (message.source.kind === wakeKind || intentOf(message) !== undefined);
    const kept = decision.messages.filter(message => !isOwnWake(message));
    if (fault)
        kept.push(message('handoff-notice', fault, {}));
    if (!pending)
        return { ...decision, messages: kept };
    const messages = kept.length ? kept : [message('handoff-resume', pending.language === 'ru' ? 'Продолжи по документу передачи выше.' : 'Continue from the handoff checkpoint above.', { handoffId: pending.id })];
    return { ...decision, messages, startsRequestSeries: true };
}
function publishSingle(session, inFlight, publish) {
    const running = inFlight.get(session.id);
    if (running)
        return running;
    // Queue the I/O only after the slot is visible, including to reentrant callers.
    const promise = Promise.resolve().then(publish).finally(() => {
        if (inFlight.get(session.id) === promise)
            inFlight.delete(session.id);
    });
    inFlight.set(session.id, promise);
    return promise;
}
export function controller(ctx, config) {
    const inFlight = new Map();
    const pendingBySession = new Map();
    const waiting = new WeakMap();
    const lifetime = new AbortController();
    const warn = (text) => ctx.logger.warn(text);
    const failure = config.language === 'ru' ? 'Передача не очистила контекст. Продолжи в текущем контексте.'
        : 'Handoff did not clear context. Continue using the current context.';
    const prepareHandoff = async (agent, args, identity, signal, wake) => {
        const { session } = agent;
        return publishSingle(session, inFlight, async () => {
            signal.throwIfAborted();
            const files = await writeArtifacts(ctx, config, agent, args, signal);
            signal.throwIfAborted();
            const pending = { ...files, id: identity.id, epoch: identity.epoch, sessionId: session.id,
                language: config.language, ...(identity.callKey ? { callKey: identity.callKey } : {}) };
            if (!wake)
                return pending;
            pendingBySession.set(session.id, pending);
            try {
                wakeIfNeeded(agent, pending);
            }
            catch (error) {
                pendingBySession.delete(session.id);
                throw error;
            }
            return pending;
        });
    };
    async function execute(raw, exec) {
        const { agent } = exec;
        if (!agent || isSubagent(agent.session.header))
            throw new Error('Session handoff is unavailable in this session');
        const args = summaryOf(raw), { session } = agent;
        const signal = AbortSignal.any([exec.signal, lifetime.signal]);
        signal.throwIfAborted();
        const epoch = currentEpoch(ctx, session);
        const callKey = createHash('sha256').update(exec.callId).digest('hex');
        if (completedCall(session, callKey))
            throw new Error('This tool call already committed a handoff');
        const existing = pendingBySession.get(session.id) ?? agent.inbox.nextStep.map(input => readWake(input, session)).find(p => p?.epoch === epoch);
        const intent = waiting.get(session)?.intent;
        const identity = { id: intent?.epoch === epoch ? intent.id : randomUUID(), epoch, callKey };
        let pending;
        try {
            pending = existing ?? await prepareHandoff(agent, args, identity, signal, true);
        }
        catch {
            throw new Error('Session handoff could not prepare its artifacts or wake');
        }
        return { status: 'pending', handoffId: pending.id, handoffPath: pending.handoffPath, transcriptPath: pending.transcriptPath };
    }
    async function preStep({ agent, messages, signal: turnSignal, turn }, next) {
        const { session } = agent;
        if (isSubagent(session.header) || lifetime.signal.aborted || turnSignal.aborted)
            return await next();
        const signal = AbortSignal.any([turnSignal, lifetime.signal]);
        const suppressed = new Set();
        const intents = messages.flatMap(input => {
            const intent = intentOf(input);
            return intent ? [{ input, intent }] : [];
        });
        const wakes = messages.flatMap(input => {
            const pending = readWake(input, session);
            if (!pending)
                return [];
            suppressed.add(input.id);
            return [pending];
        });
        let pending = pendingBySession.get(session.id) ?? wakes.at(0);
        const preparing = inFlight.get(session.id);
        const awaiting = waiting.get(session);
        if (!pending && !preparing && !intents.length && awaiting?.turn !== turn)
            return await next();
        let landed, fault = '';
        try {
            if (preparing)
                pending ??= await preparing;
            const epoch = currentEpoch(ctx, session);
            let compact;
            if (pending) {
                for (const { input } of intents)
                    suppressed.add(input.id);
                epochCheck(pending, epoch);
                if (!wakes.some(wake => wake.id === pending?.id))
                    pending = undefined;
                else if (!pendingBySession.has(session.id) && !await verifyPair(config, agent, pending))
                    throw new Error('Pending handoff artifacts are unavailable');
            }
            else {
                const eligible = intents.filter(entry => {
                    if (entry.intent.epoch === epoch)
                        return true;
                    suppressed.add(entry.input.id);
                    return false;
                });
                const previous = awaiting?.turn === turn && awaiting.intent.epoch === epoch ? awaiting.intent : undefined;
                const intent = previous ?? eligible[0]?.intent;
                if (intent && !isCommitted(session, (epoch ?? -1) + 1, intent.id)) {
                    const gate = await emergencyPressure(ctx, session, signal);
                    compact = gate.compact;
                    if (gate.reached) {
                        for (const { input } of eligible)
                            suppressed.add(input.id);
                        pending = await prepareHandoff(agent, machineSummary(config, intent.guidance), intent, signal, false);
                    }
                    else {
                        for (const { input } of previous ? eligible : eligible.slice(1))
                            suppressed.add(input.id);
                        waiting.set(session, { turn, intent });
                    }
                }
                else {
                    for (const { input } of eligible)
                        suppressed.add(input.id);
                }
            }
            if (pending) {
                signal.throwIfAborted();
                epochCheck(pending, currentEpoch(ctx, session));
                if (!isCommitted(session, pending.cut, pending.id)) {
                    const checkpoint = { ...pending, continuation: pending.continuation + lateResults(agent, pending.cut, config) };
                    const meter = ctx.get('tokenMeter');
                    const before = session.seq;
                    try {
                        commitCheckpoint(session, checkpoint, meter, warn);
                    }
                    catch (error) {
                        if (!isCommitted(session, before, pending.id))
                            throw error;
                    }
                    if (!isCommitted(session, before, pending.id))
                        throw new Error('Handoff has no committed checkpoint');
                    landed = pending;
                    if (meter && compact !== undefined && compact > 0) {
                        try {
                            if (meter.measure(session, session.requestHeader()).totalTokens >= compact)
                                warn('Session handoff: remaining context is still at the automatic compaction threshold');
                        }
                        catch {
                            warn('Session handoff: could not verify remaining pressure');
                        }
                    }
                }
            }
        }
        catch (error) {
            if (!(error instanceof Error && error.message === 'Stale handoff epoch') && !signal.aborted) {
                warn('Session handoff: preparation or checkpoint failed; existing context was preserved');
                for (const { input } of intents)
                    suppressed.add(input.id);
                fault = failure;
            }
            waiting.delete(session);
        }
        finally {
            if (landed || wakes.length) {
                pendingBySession.delete(session.id);
                waiting.delete(session);
            }
        }
        const decision = await next();
        return turnSignal.aborted ? decision : rewrite(decision, suppressed, landed, fault);
    }
    return { preStep, execute, end(session) {
            waiting.delete(session);
            pendingBySession.delete(session.id);
        }, dispose() {
            lifetime.abort();
            pendingBySession.clear();
        } };
}
