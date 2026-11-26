import { configOf, toolName } from './config.js';
import { fields } from './document.js';
import { controller } from './handoff.js';
import { isSubagent, pressure, pressureLevel, projection } from './pressure.js';
export const inject = ['tools', 'systemPrompt', 'sessionProjections'];
export async function apply(ctx, rawConfig) {
    const config = configOf(rawConfig);
    await ctx.sessionProjections.register(projection(config));
    const { preStep, execute, end, dispose } = controller(ctx, config);
    const ru = config.language === 'ru';
    ctx.effect(() => dispose, 'session handoff controller');
    ctx.on('agent/pre-step', preStep, { prepend: true });
    ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle')
        end(agent.session); });
    ctx.on('session/event', (session, event) => { if (event.type === 'turn/end')
        end(session); });
    ctx.tools.register({
        name: toolName,
        description: ru ? 'Сохрани краткую сводку и продолжение, чтобы очистить контекст модели в текущем чате.'
            : 'Save a durable summary and continuation to clear model context in the current chat.',
        parameters: { type: 'object', properties: Object.fromEntries(fields.map(name => [name, { type: 'string' }])),
            required: ['summary', 'nextPrompt'], additionalProperties: false },
        execute,
        output: {
            schema: { type: 'object', properties: { status: { type: 'string', enum: ['pending'] }, handoffId: { type: 'string' },
                    handoffPath: { type: 'string' }, transcriptPath: { type: 'string' } },
                required: ['status', 'handoffId', 'handoffPath', 'transcriptPath'], additionalProperties: false },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
            presentationMeta: (_args, value) => ({ ...value }),
        },
    }, { when: ({ agent }) => !isSubagent(agent.session.header) });
    ctx.systemPrompt.section({ name: 'session-handoff-policy', order: 650, text: ({ agent }) => {
            if (!agent || isSubagent(agent.session.header))
                return '';
            return ru ? 'На запрос передачи вызови session_handoff один раз. Передай сводку, решения, оставшуюся работу и следующий шаг. Не включай секреты. Статус pending не означает, что контекст уже очищен.'
                : 'On a handoff request, call session_handoff once with a summary, decisions, remaining work, and a concrete next step. Exclude secrets. Pending does not mean that context has already been cleared.';
        } });
    ctx.systemPrompt.context({ name: 'session-handoff-pressure', order: 4500, text: ({ agent }) => {
            if (!agent || isSubagent(agent.session.header))
                return '';
            const ratio = pressure(ctx, agent.session)?.ratio;
            if (ratio === undefined)
                return '';
            const level = pressureLevel(ratio, config);
            return `<session-pressure level="${level}">${Math.round(ratio * 100)}%</session-pressure>`;
        } });
}
