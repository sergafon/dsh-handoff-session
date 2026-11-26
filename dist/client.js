"use strict";
window.__ModuleLoader__.load({
    id: 'dsh-handoff-session',
    factory(require) {
        const React = require('react');
        const h = React.createElement;
        let createPortal;
        try {
            createPortal = require('react-dom')?.createPortal;
        }
        catch {
            createPortal = undefined;
        }
        const autoKey = 'dsh-handoff-session.auto';
        const thresholdKey = 'dsh-handoff-session.threshold';
        const minPct = 5, maxPct = 74;
        const card = 'handoff-divider';
        const en = {
            label: 'Handoff', context: 'Context', manual: 'Hand off now', auto: 'Auto handoff', thresholdLabel: 'Threshold',
            threshold: 'Auto handoff threshold (%)', decThreshold: 'Decrease threshold', incThreshold: 'Increase threshold',
            autoOn: 'Auto on', autoOff: 'Auto off',
            retry: 'Retry', failed: 'Request rejected or not confirmed. Retry uses the same request.', unavailable: 'Unavailable',
            divider: 'Context cleared · fresh checkpoint',
            prompt: 'Write a concise handoff summary, decisions, remaining work and next step, then call session_handoff.',
        };
        const ru = {
            label: 'Передача', context: 'Контекст', manual: 'Передать сейчас', auto: 'Автопередача', thresholdLabel: 'Порог',
            threshold: 'Порог автопередачи (%)', decThreshold: 'Уменьшить порог', incThreshold: 'Увеличить порог',
            autoOn: 'Авто вкл', autoOff: 'Авто выкл',
            retry: 'Повторить', failed: 'Запрос отклонён или не подтверждён. Повтор использует тот же запрос.', unavailable: 'Недоступно',
            divider: 'Контекст очищен · новая точка отсчёта',
            prompt: 'Собери краткую сводку, решения, оставшуюся работу и следующий шаг. Затем вызови session_handoff.',
        };
        const dict = { en, ru };
        const color = { recommended: 'var(--dsw-alias-state-warn-primary, #d97706)', urgent: 'var(--dsw-alias-state-error-primary, #dc2626)' };
        const record = (value) => value && typeof value === 'object' ? value : {};
        const text = (value) => typeof value === 'string' ? value : '';
        const nat = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
        const clampPct = (value) => Math.min(maxPct, Math.max(minPct, Math.round(value)));
        const parsePct = (raw) => {
            if (raw === null)
                return undefined;
            const trimmed = raw.trim();
            if (!/^\d{1,3}$/u.test(trimmed))
                return undefined;
            const n = Number(trimmed);
            return n >= minPct && n <= maxPct ? n : undefined;
        };
        const load = (key) => { try {
            return window.localStorage.getItem(key);
        }
        catch {
            return null;
        } };
        const save = (key, value) => {
            try {
                if (value === null)
                    window.localStorage.removeItem(key);
                else
                    window.localStorage.setItem(key, value);
            }
            catch { /* device preference */ }
        };
        const arrow = () => h('svg', {
            viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
        }, h('path', { d: 'M12.9 9.4A5.2 5.2 0 1 1 11.6 4.2' }), h('path', { d: 'M12.1 1.9v2.7h-2.7' }));
        const divider = {
            kind: card,
            target: 'chat',
            match(event) {
                if (event.type !== 'user/message')
                    return null;
                const source = record(record(event.data).source);
                const id = text(source.handoffId);
                if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id))
                    return null;
                if (source.kind === 'handoff-checkpoint' && record(event.surfaceOp).op === 'replace')
                    return { id, role: 'start', exclusive: true };
                if (source.kind === 'handoff-resume' && event.surfaceOp === 'append')
                    return { id, role: 'update', exclusive: true };
                return null;
            },
            start(_context, { event, location }) {
                return { seq: event.seq, location, language: record(record(event.data).source).language === 'ru' ? 'ru' : 'en' };
            },
            update(context) { return context.state; },
            buildViewNode({ key, id, state }) {
                if (!state)
                    return null;
                return { key, id, kind: card, target: 'chat', anchorSeq: state.seq, location: state.location,
                    visibility: 'visible', data: { language: state.language } };
            },
        };
        const dividerView = ({ node }) => h('div', { role: 'separator', 'aria-label': dict[node.data.language].divider, className: 'dsh-handoff-divider' }, h('span', { className: 'dsh-handoff-divider-label' }, arrow(), dict[node.data.language].divider));
        const css = `.dsh-handoff-dock{flex:none;display:inline-flex;position:relative;font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Helvetica Neue",Helvetica,Arial,sans-serif)}
.dsh-handoff-pill{box-sizing:border-box;display:inline-flex;flex:none;align-items:center;justify-content:center;height:22px;padding:0 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;anchor-name:--dsh-handoff-anchor}
.dsh-handoff-pill svg{width:14px;height:14px;flex:none}
.dsh-handoff-pill[aria-expanded='true']{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
@media (hover:hover){.dsh-handoff-pill:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}}
.dsh-handoff-pill[data-auto='true']:not([data-alert='true']){color:var(--dsw-alias-state-business-primary)}
.dsh-handoff-pill:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dsh-handoff-panel{position:fixed;position-anchor:--dsh-handoff-anchor;position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:max(12px,calc(anchor(top) + 8px));left:max(12px,anchor(left));right:12px;place-self:end start;position-try-fallbacks:--dsh-handoff-window;z-index:1100;isolation:isolate;box-sizing:border-box;width:min(264px,calc(100vw - 24px));height:fit-content;margin:0;padding:4px;display:flex;flex-direction:column;gap:0;border:0;border-radius:var(--dsw-radius-lg);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Helvetica Neue",Helvetica,Arial,sans-serif);font-size:13px;font-weight:400;line-height:20px;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
@position-try --dsh-handoff-window{left:12px;right:12px;justify-self:safe end}
.dsh-handoff-panel[data-inline='true']{position:absolute;top:auto;right:auto;bottom:calc(100% + 8px);left:0}
.dsh-handoff-material{position:absolute;inset:0;z-index:-1;border-radius:inherit;background:var(--dsw-menu-surface-fill,var(--dsw-specific-menu));backdrop-filter:var(--dsw-menu-backdrop-filter);pointer-events:none}
.dsh-handoff-action{display:flex;align-items:center;gap:8px;width:100%;min-height:34px;box-sizing:border-box;padding:6px 8px;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.dsh-handoff-action svg{width:14px;height:14px;flex:none;color:var(--dsw-alias-menu-icon,var(--dsw-alias-label-secondary))}
@media (hover:hover){.dsh-handoff-action:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-handoff-action:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-interactive-bg-hover))}
.dsh-handoff-action:focus-visible:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);outline:none}
.dsh-handoff-action:disabled{opacity:.4;cursor:not-allowed}
.dsh-handoff-row{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:34px;padding:0 8px;border-radius:var(--dsw-radius-md,8px);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;position:relative}
.dsh-handoff-row[data-off='true']{opacity:.45}
@media (hover:hover){.dsh-handoff-row-toggle:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-handoff-row-toggle:has(.dsh-handoff-switch:focus-visible){background:var(--dsw-alias-interactive-bg-hover)}
.dsh-handoff-stepper{display:inline-flex;align-items:center;gap:2px}
.dsh-handoff-step{display:grid;place-items:center;width:24px;height:24px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font-family:inherit;font-size:13px;font-weight:400;line-height:1;cursor:pointer;outline:none}
@media (hover:hover){.dsh-handoff-step:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
.dsh-handoff-step:focus-visible:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-handoff-step:disabled{opacity:.3;cursor:default}
.dsh-handoff-num{display:inline-flex;align-items:center;height:100%;padding:0 2px;gap:1px}
.dsh-handoff-num input{width:24px;padding:0;border:none;background:transparent;color:var(--dsw-alias-label-tertiary);font-family:inherit;font-size:13px;font-weight:400;line-height:20px;font-variant-numeric:tabular-nums;text-align:right;outline:none;-moz-appearance:textfield;appearance:none}
.dsh-handoff-num input:hover,.dsh-handoff-num input:focus{color:var(--dsw-alias-label-primary)}
.dsh-handoff-num input::-webkit-inner-spin-button,.dsh-handoff-num input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.dsh-handoff-unit{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;user-select:none}
.dsh-handoff-switch{box-sizing:border-box;position:static;display:inline-flex;align-items:center;flex:0 0 auto;width:36px;height:20px;margin:0;padding:2px;border:0;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l3);appearance:none;-webkit-appearance:none;cursor:pointer;transition:background-color .12s ease}
.dsh-handoff-switch::after{content:'';position:absolute;inset:0;border-radius:var(--dsw-radius-md,8px)}
.dsh-handoff-switch[aria-checked='true']{background:var(--dsw-alias-brand-primary)}
.dsh-handoff-switch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dsh-handoff-switch-thumb{display:block;flex:none;width:16px;height:16px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-label-primary-foreground);transition:transform .12s ease}
.dsh-handoff-switch[aria-checked='false'] .dsh-handoff-switch-thumb{background:var(--dsw-alias-switch-thumb)}
.dsh-handoff-switch[aria-checked='true'] .dsh-handoff-switch-thumb{transform:translate(16px)}
.dsh-handoff-status{padding:4px 8px 6px;font-size:12px;line-height:16px;color:var(--dsw-alias-state-error-primary,#dc2626)}
.dsh-handoff-divider{display:flex;align-items:center;gap:10px;margin:8px 0;color:var(--dsw-alias-label-tertiary);font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Helvetica Neue",Helvetica,Arial,sans-serif);font-size:12px;line-height:18px;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
.dsh-handoff-divider::before,.dsh-handoff-divider::after{content:'';flex:1;border-top:0.5px solid var(--dsw-alias-border-l1)}
.dsh-handoff-divider-label{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.dsh-handoff-divider-label svg{width:13px;height:13px;flex:none;opacity:.85}`;
        return {
            inject: ['slots', 'locale', 'sessions'],
            apply(ctx) {
                const states = new Map();
                const style = document.createElement('style');
                style.textContent = css;
                ctx.effect(() => {
                    document.head.append(style);
                    const stops = [];
                    try {
                        stops.push(ctx.locale.register('session-handoff', 'en', en), ctx.locale.register('session-handoff', 'ru', ru));
                    }
                    catch {
                        ctx.logger?.warn('Session handoff: optional locale registration failed');
                    }
                    return () => { for (const stop of stops.reverse())
                        stop(); style.remove(); states.clear(); };
                });
                ctx.effect(() => {
                    const stops = [];
                    try {
                        const events = ctx.get?.('uiConversation')?.events;
                        if (!events?.register)
                            throw new Error('No conversation event registry');
                        stops.push(events.register(divider));
                        stops.push(ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({ name: 'conversation.chat.node', key: card }, dividerView)));
                    }
                    catch {
                        for (const stop of stops.splice(0).reverse())
                            stop();
                        ctx.logger?.warn('Session handoff: chat divider unavailable; dock is still active');
                    }
                    return () => { for (const stop of stops.reverse())
                        stop(); };
                });
                function Dock({ sessionId, useProjection, useSession }) {
                    const view = record(useProjection('sessionHandoffInplace'));
                    const reading = record(useProjection('contextPressure'));
                    const child = useSession(value => value?.subagent != null) || view.isSubagent === true;
                    const running = useSession(value => value?.running === true);
                    const t = view.language === 'ru' ? ru : en;
                    const threshold = (key, fallback) => typeof view[key] === 'number' ? view[key] : fallback;
                    const configuredRecommended = threshold('recommended', .20);
                    const configuredUrgent = threshold('urgent', .30);
                    const [auto, setAuto] = React.useState(() => load(autoKey) !== 'false');
                    const [thresholdOverride, setThresholdOverride] = React.useState(() => parsePct(load(thresholdKey)));
                    const activePct = thresholdOverride ?? clampPct(configuredRecommended * 100);
                    const [thresholdDraft, setThresholdDraft] = React.useState(() => String(activePct));
                    const [open, setOpen] = React.useState(false);
                    const [, redraw] = React.useState(0);
                    const anchor = React.useRef(null), toggle = React.useRef(null), panel = React.useRef(null);
                    const generation = React.useRef(undefined);
                    const epoch = view.epoch;
                    const known = epoch === null || nat(epoch);
                    let state = states.get(sessionId);
                    if (known && (!state || state.epoch !== epoch)) {
                        state = { epoch, attempted: false };
                        states.set(sessionId, state);
                    }
                    const request = state?.request;
                    const ratio = nat(reading.projectedTokens) && nat(reading.contextWindow) && reading.contextWindow > 0
                        ? reading.projectedTokens / reading.contextWindow : undefined;
                    const activeRecommended = activePct / 100;
                    const activeUrgent = thresholdOverride === undefined ? configuredUrgent : Math.min(maxPct / 100, activeRecommended + 0.10);
                    const level = ratio === undefined ? undefined : ratio >= activeUrgent ? 'urgent'
                        : ratio >= activeRecommended ? 'recommended' : 'low';
                    const configured = text(view.handoffPrompt).trim();
                    const prompt = configured || t.prompt;
                    const available = Boolean(sessionId && known && !child);
                    function commitThreshold(raw) {
                        const trimmed = raw.trim();
                        if (/^\d{1,3}$/u.test(trimmed)) {
                            const next = clampPct(Number(trimmed));
                            save(thresholdKey, String(next));
                            setThresholdOverride(next);
                            setThresholdDraft(String(next));
                            return;
                        }
                        setThresholdDraft(String(activePct));
                    }
                    function send(again) {
                        if (!available || !state || generation.current || (!again && state.request?.state === 'accepted'))
                            return;
                        const holder = state;
                        const current = again ?? {
                            id: `dsh-handoff:v1:${String(holder.epoch)}:${!configured ? 'default' : 'guidance'}:${window.crypto.randomUUID()}`,
                            prompt: prompt.trim() || t.prompt, epoch: holder.epoch, state: 'sending', sawRunning: running,
                        };
                        current.state = 'sending';
                        holder.request = current;
                        holder.attempted = true;
                        const abort = new AbortController();
                        const finish = (accepted) => {
                            if (generation.current?.abort !== abort)
                                return;
                            window.clearTimeout(generation.current.timer);
                            generation.current = undefined;
                            if (states.get(sessionId) !== holder || holder.request !== current)
                                return;
                            current.state = accepted ? 'accepted' : 'failed';
                            redraw(Date.now());
                        };
                        generation.current = { abort, request: current, timer: window.setTimeout(() => { abort.abort(); finish(false); }, 12_000) };
                        redraw(Date.now());
                        void Promise.resolve().then(async () => {
                            if (abort.signal.aborted)
                                return;
                            const session = ctx.sessions.binding(sessionId)?.session;
                            const receipt = await session?.prompt([{ type: 'text', text: current.prompt }], 'steer', abort.signal, current.id);
                            const response = record(receipt);
                            finish(response.ok === true || response.accepted === true);
                        }).catch(() => finish(false));
                    }
                    React.useEffect(() => () => {
                        const work = generation.current;
                        if (!work)
                            return;
                        generation.current = undefined;
                        window.clearTimeout(work.timer);
                        work.abort.abort();
                        work.request.state = 'failed';
                    }, [sessionId, epoch, child]);
                    React.useEffect(() => {
                        if (!request || !state)
                            return;
                        if (running)
                            request.sawRunning = true;
                        else if (request.state === 'accepted' && request.sawRunning) {
                            state.request = undefined;
                            redraw(Date.now());
                        }
                    }, [request, request?.state, running]);
                    React.useEffect(() => {
                        if (available && auto && !open && state && !state.attempted && (level === 'recommended' || level === 'urgent'))
                            send();
                    }, [available, auto, open, level, sessionId, epoch]);
                    React.useEffect(() => {
                        if (!open)
                            return;
                        const outside = (event) => { const target = event.target; if (!anchor.current?.contains(target) && !panel.current?.contains(target))
                            setOpen(false); };
                        const escape = (event) => {
                            if (event.key === 'Escape') {
                                event.stopPropagation();
                                setOpen(false);
                                toggle.current?.focus();
                            }
                        };
                        document.addEventListener('pointerdown', outside);
                        document.addEventListener('keydown', escape, true);
                        return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape, true); };
                    }, [open]);
                    React.useEffect(() => {
                        const sync = (event) => {
                            if (event.key === autoKey)
                                setAuto(event.newValue !== 'false');
                            if (event.key === thresholdKey) {
                                const parsed = parsePct(event.newValue);
                                setThresholdOverride(parsed);
                                setThresholdDraft(String(parsed ?? clampPct(configuredRecommended * 100)));
                            }
                        };
                        window.addEventListener('storage', sync);
                        return () => window.removeEventListener('storage', sync);
                    }, [configuredRecommended]);
                    if (!available)
                        return null;
                    const busy = request?.state === 'sending' || request?.state === 'accepted';
                    const error = request?.state === 'failed' ? t.failed : '';
                    const pct = ratio === undefined ? undefined : Math.round(ratio * 100);
                    const alertColor = level === 'urgent' ? color.urgent : level === 'recommended' ? color.recommended : undefined;
                    const tooltip = pct === undefined
                        ? `${t.label} · ${t.unavailable} · ${auto ? t.autoOn : t.autoOff}`
                        : `${t.label} · ${t.context} ${pct}% / ${activePct}% · ${auto ? t.autoOn : t.autoOff}`;
                    function stepThreshold(delta) {
                        const next = clampPct(activePct + delta);
                        save(thresholdKey, String(next));
                        setThresholdOverride(next);
                        setThresholdDraft(String(next));
                    }
                    const usePortal = Boolean(createPortal && typeof document !== 'undefined' && document.body);
                    const panelNode = open ? h('div', { id: 'dsh-handoff-panel', ref: panel, 'data-menu-material': 'translucent', 'data-inline': usePortal ? undefined : 'true', className: 'dsh-handoff-panel', role: 'region', 'aria-label': t.label }, h('div', { 'aria-hidden': 'true', className: 'dsh-handoff-material' }), h('div', { className: 'dsh-handoff-row', 'data-off': auto ? undefined : 'true' }, h('span', null, t.thresholdLabel), h('span', { className: 'dsh-handoff-stepper' }, h('button', {
                        type: 'button', className: 'dsh-handoff-step', 'aria-label': t.decThreshold,
                        disabled: activePct <= minPct,
                        onClick: () => stepThreshold(-1),
                    }, '−'), h('span', { className: 'dsh-handoff-num' }, h('input', {
                        type: 'number', inputMode: 'numeric', min: minPct, max: maxPct, step: 1, 'aria-label': t.threshold,
                        value: thresholdDraft,
                        onChange: (event) => {
                            const raw = event.target.value;
                            setThresholdDraft(raw);
                            const parsed = parsePct(raw);
                            if (parsed !== undefined) {
                                save(thresholdKey, String(parsed));
                                setThresholdOverride(parsed);
                            }
                        },
                        onBlur: (event) => commitThreshold(event.target.value),
                        onKeyDown: (event) => {
                            if (event.key === 'Enter') {
                                commitThreshold(event.target.value);
                                event.target.blur?.();
                            }
                        },
                    }), h('span', { className: 'dsh-handoff-unit', 'aria-hidden': 'true' }, '%')), h('button', {
                        type: 'button', className: 'dsh-handoff-step', 'aria-label': t.incThreshold,
                        disabled: activePct >= maxPct,
                        onClick: () => stepThreshold(1),
                    }, '+'))), h('div', { className: 'dsh-handoff-row dsh-handoff-row-toggle' }, h('span', null, t.auto), h('button', {
                        type: 'button', role: 'switch', className: 'dsh-handoff-switch',
                        'aria-checked': auto, 'aria-label': t.auto,
                        onClick: () => { save(autoKey, String(!auto)); setAuto(!auto); },
                    }, h('span', { className: 'dsh-handoff-switch-thumb', 'aria-hidden': 'true' }))), h('button', {
                        type: 'button', className: 'dsh-handoff-action', disabled: busy,
                        onClick: () => { send(request?.state === 'failed' ? request : undefined); setOpen(false); },
                    }, arrow(), request?.state === 'failed' ? t.retry : t.manual), error ? h('span', { role: 'alert', className: 'dsh-handoff-status' }, error) : null) : null;
                    return h('div', { className: 'dsh-handoff-dock', ref: anchor }, h('button', {
                        type: 'button', ref: toggle, className: 'dsh-handoff-pill',
                        title: tooltip, 'aria-label': t.label, 'aria-expanded': open, 'aria-controls': 'dsh-handoff-panel',
                        'data-auto': auto ? 'true' : undefined,
                        'data-alert': alertColor ? 'true' : undefined,
                        style: alertColor ? { color: alertColor } : undefined,
                        onClick: () => { if (!open)
                            setThresholdDraft(String(activePct)); setOpen(!open); },
                    }, arrow()), panelNode ? (usePortal ? createPortal?.(panelNode, document.body) : panelNode) : null);
                }
                ctx.effect(() => {
                    const stop = ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({ name: 'conversation.composer.dock', id: 'session-handoff', order: 2 }, (props) => h(Dock, { ...props, key: props.sessionId })));
                    return stop;
                });
            },
        };
    },
});
