import { link, lstat, mkdir, open, unlink } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { record, string } from './config.js';
import { background, blockText, children, cwdOf, history, ownInput, projectInstructions, redactSecrets } from './snapshot.js';
const optionalFields = ['role', 'goal', 'completed', 'decisions', 'remaining', 'files', 'verification', 'reason'];
export const fields = ['summary', 'nextPrompt', ...optionalFields];
const marker = '<!-- dsh-handoff: inplace-v1 -->';
const safeId = /^[A-Za-z0-9_-]{1,128}$/u;
const labels = {
    en: { title: 'Session Handoff', created: 'Created', origin: 'From session', transcript: 'Full transcript',
        hint: 'Read or grep this file on demand; do not load it whole into context:', next: 'Continuation prompt',
        role: 'Role', goal: 'Goal', owner: 'Original owner request', state: 'Current state', completed: 'Completed',
        decisions: 'Decisions', remaining: 'Remaining', files: 'Files', verification: 'Verification', reason: 'Reason',
        instructions: 'Project instructions', tail: 'Recent exchanges', children: 'Subagents', jobs: 'Jobs', terminals: 'Terminals',
        unavailable: 'Unavailable', none: 'None', machine: 'Machine snapshot (not a model summary)',
        resume: 'First read the handoff document below, then continue the current task.', keep: 'Respect ongoing work. Do not start duplicate subagents, jobs or terminals.',
        unverifiedGoal: 'Goal provenance: not established; do not attribute it to the owner.', user: 'User',
        assistant: 'Assistant', tool: 'Tool', result: 'Result', error: 'Error', omitted: 'Earlier or oversized material omitted',
        late: 'Tool results after the document snapshot', running: 'Running', inactive: 'Inactive', done: 'Done', unknown: 'Unknown' },
    ru: { title: 'Документ передачи', created: 'Создан', origin: 'Исходная сессия', transcript: 'Полный транскрипт',
        hint: 'При нехватке деталей ищи в этом файле через read/grep, не читай его целиком:', next: 'Инструкция продолжения',
        role: 'Роль', goal: 'Цель', owner: 'Исходный запрос владельца', state: 'Текущее состояние', completed: 'Сделано',
        decisions: 'Решения', remaining: 'Осталось', files: 'Файлы', verification: 'Проверки', reason: 'Причина',
        instructions: 'Памятка проекта', tail: 'Недавний диалог', children: 'Субагенты', jobs: 'Фоновые задачи', terminals: 'Терминалы',
        unavailable: 'Недоступно', none: 'Нет', machine: 'Машинный снимок (не сводка модели)',
        resume: 'Сначала прочитай документ передачи ниже, затем продолжи текущую задачу.', keep: 'Учитывай текущую работу. Не запускай дубли субагентов, фоновых задач и терминалов.',
        unverifiedGoal: 'Источник цели не установлен. Не приписывай её владельцу.', user: 'Пользователь',
        assistant: 'Ассистент', tool: 'Инструмент', result: 'Результат', error: 'Ошибка', omitted: 'Ранние или слишком длинные данные пропущены',
        late: 'Результаты инструментов после снимка', running: 'Работает', inactive: 'Неактивен', done: 'Завершён', unknown: 'Неизвестно' },
};
export function bounded(text, limit) {
    const safe = redactSecrets(text);
    return safe.length <= limit ? safe : `${safe.slice(0, limit - 1)}…`;
}
export function summaryOf(input) {
    const raw = record(input);
    const summary = string(raw.summary).trim(), nextPrompt = string(raw.nextPrompt).trim();
    if (!summary || !nextPrompt)
        throw new Error('summary and nextPrompt must be nonempty strings');
    const out = { summary: bounded(summary, 6000), nextPrompt: bounded(nextPrompt, 2000) };
    for (const key of optionalFields)
        if (string(raw[key]).trim())
            out[key] = bounded(string(raw[key]).trim(), 3000);
    return out;
}
export function machineSummary(config, guidance) {
    const t = labels[config.language];
    return { summary: t.machine, reason: t.machine, nextPrompt: bounded(guidance.trim(), 2000) || t.resume };
}
function asFence(text) {
    const longest = Math.max(2, ...Array.from(text.matchAll(/`{3,}/gu), match => match[0].length));
    const fence = '`'.repeat(longest + 1);
    return `${fence}text\n${text.replace(/\r\n?/gu, '\n')}\n${fence}`;
}
function contentOf(event, reasoning = false, tools = false) {
    const data = record(event.data);
    return blockText((event.type === 'user/message' ? data : record(data.message)).content, reasoning, tools);
}
function dialog(events, t, config, owner) {
    const recent = [];
    let excerpt = '', tailUser, answers = [], omitted = false;
    const saveTail = () => {
        if (!tailUser || config.tailCount === 0)
            return;
        recent.push([`${t.user}: ${tailUser}`, ...answers.map(a => `${t.assistant}: ${a}`)].join('\n'));
        if (recent.length > config.tailCount)
            recent.shift();
    };
    const recentTools = new Map();
    for (const event of events) {
        const data = record(event.data), msg = record(data.message), source = record(data.source);
        let entry = '';
        if (event.type === 'user/message' && event.surfaceOp === 'append' && !ownInput(event) && source.kind === 'user') {
            const text = contentOf(event);
            if (text && !owner.text && source.principal === undefined)
                owner.text = bounded(text, 4000);
            if (text) {
                saveTail();
                tailUser = bounded(text, config.tailMaxChars || 1);
                answers = [];
                entry = `${t.user}: ${bounded(text, 6000)}`;
            }
        }
        else if (event.type === 'assistant/message' && event.surfaceOp === 'append') {
            const text = contentOf(event, config.transcriptReasoning, false);
            const visible = contentOf(event);
            if (tailUser && visible && answers.length < 4)
                answers.push(bounded(visible, 1500));
            if (text)
                entry = `${t.assistant}: ${bounded(text, 6000)}`;
        }
        else if (event.type === 'tool/call' && config.transcriptToolOutput && data.name !== 'session_handoff') {
            recentTools.set(string(data.callId), bounded(string(data.name), 100));
            if (recentTools.size > 128)
                recentTools.delete(recentTools.keys().next().value ?? '');
            entry = `${t.tool} ${bounded(string(data.name), 100)}: ${bounded(string(data.arguments), 3500)}`;
        }
        else if (event.type === 'tool/result' && event.surfaceOp === 'append' && config.transcriptToolOutput) {
            const name = recentTools.get(string(msg.toolCallId));
            if (name)
                entry = `${name} · ${msg.isError === true ? t.error : t.result}: ${bounded(contentOf(event), 6000)}`;
        }
        else if (event.type === 'goal/change') {
            owner.goal = bounded(string(record(data.goal).objective), 1500);
        }
        if (entry) {
            excerpt += `[${event.seq}] ${entry}\n\n`;
            if (excerpt.length > config.transcriptMaxChars - 512) {
                omitted = true;
                excerpt = excerpt.slice(excerpt.indexOf('\n', excerpt.length - config.transcriptMaxChars + 512) + 1);
            }
        }
    }
    saveTail();
    return { transcript: `# ${t.transcript}\n\n${omitted ? `[${t.omitted}]\n\n` : ''}${excerpt}`,
        tail: bounded(recent.join('\n\n'), config.tailMaxChars || 1) };
}
const noHardlink = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EXDEV']);
async function writeExclusive(path, content) {
    const file = await open(path, 'wx', 0o600);
    try {
        try {
            await file.writeFile(content, 'utf8');
        }
        finally {
            await file.close();
        }
    }
    catch (error) {
        await unlink(path).catch(() => undefined);
        throw error;
    }
}
export async function publishPair(handoffPath, transcriptPath, markdown, transcript, signal, linkFile = link) {
    await writeExclusive(transcriptPath, transcript);
    const temp = `${handoffPath}.${randomUUID()}.tmp`;
    let tempOwned = false, published = false;
    try {
        signal.throwIfAborted();
        const file = await open(temp, 'wx', 0o600);
        tempOwned = true;
        try {
            await file.writeFile(markdown, 'utf8');
        }
        finally {
            await file.close();
        }
        signal.throwIfAborted();
        // Publish a complete, closed file without replacing any pre-existing path.
        try {
            await linkFile(temp, handoffPath);
        }
        catch (error) {
            if (!noHardlink.has(string(record(error).code)))
                throw error;
            // Filesystems without hard links (e.g. \\wsl.localhost\ 9P, FAT/exFAT, SMB) still enforce atomic non-overwrite via O_CREAT|O_EXCL.
            signal.throwIfAborted();
            await writeExclusive(handoffPath, markdown);
        }
        published = true;
    }
    finally {
        if (tempOwned)
            await unlink(temp).catch(() => undefined);
        if (!published)
            await unlink(transcriptPath).catch(() => undefined);
    }
}
export function artifactDirectory(cwd, config) {
    return resolve(cwd, config.handoffDir);
}
export async function writeArtifacts(ctx, config, agent, args, signal, now = Date.now()) {
    const { session } = agent;
    if (!safeId.test(session.id))
        throw new Error('Invalid handoff session id');
    const cwd = cwdOf(session), dir = artifactDirectory(cwd, config);
    if (/[`\r\n\u0000]/u.test(dir) || dir.length > 1024 || redactSecrets(dir) !== dir)
        throw new Error('Handoff directory cannot be encoded safely');
    const t = labels[config.language];
    const owner = { text: '', goal: '' };
    const cut = session.seq;
    const { transcript, tail } = dialog(history(session, 0, cut), t, config, owner);
    const [instructions, descendants, work] = await Promise.all([projectInstructions(cwd, config), children(ctx, session), background(ctx, agent)]);
    const roster = descendants?.map(child => {
        const status = child.status;
        return `${bounded(child.id, 128)} · ${bounded(child.name, 120)} · ${t[status]} · ${bounded(child.task, 500)}`;
    }).join('\n');
    const sections = [
        [t.role, args.role ?? (config.language === 'ru' ? 'Основная сессия' : 'Main session')],
        [t.owner, owner.text], [t.goal, (owner.goal || args.goal) ? `${t.unverifiedGoal}\n${owner.goal || args.goal}` : ''],
        [t.state, args.summary], ...optionalFields.filter(key => key !== 'goal' && key !== 'role').map(key => [t[key], args[key] ?? '']),
        [t.instructions, instructions], [t.tail, tail], [t.children, roster ?? t.unavailable],
        [t.jobs, work.jobs?.join('\n') ?? t.unavailable], [t.terminals, work.terminals?.join('\n') ?? t.unavailable],
    ].map(([heading, text]) => `## ${heading}\n\n${asFence(bounded(text || t.none, 8000))}\n\n`).join('');
    signal.throwIfAborted();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 64; attempt++) {
        signal.throwIfAborted();
        const created = new Date(now + attempt).toISOString();
        const stem = `handoff-${created.replace(/[:.]/gu, '-')}-${session.id.slice(-8)}`;
        const handoffPath = resolve(dir, `${stem}.md`), transcriptPath = resolve(dir, `${stem}.transcript.md`);
        const continuation = [t.resume, `${t.title}: ${handoffPath}`, bounded(owner.goal || args.goal || '', 350), bounded(args.summary, 900),
            `${t.next}: ${bounded(args.nextPrompt, 1300)}`, `${t.transcript}: ${transcriptPath}`, t.hint,
            t.keep, roster && `${t.children}: ${bounded(roster, 500)}`].filter(Boolean).join('\n');
        const markdown = `# ${t.title}\n\n- ${t.created}: ${created}\n- ${t.origin}: \`${session.id}\`\n${marker}\n\n${sections}`
            + `## ${t.transcript}\n\n${t.hint}\n\n\`${transcriptPath}\`\n\n## ${t.next}\n\n${asFence(continuation)}\n`;
        try {
            await publishPair(handoffPath, transcriptPath, markdown, transcript, signal);
            return { handoffPath, transcriptPath, continuation, cut };
        }
        catch (error) {
            if (record(error).code !== 'EEXIST')
                throw error;
        }
    }
    throw new Error('Could not reserve a unique handoff filename');
}
export async function verifyPair(config, agent, pending) {
    const dir = artifactDirectory(cwdOf(agent.session), config);
    const leaf = basename(pending.handoffPath);
    if (!/^handoff-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[A-Za-z0-9_-]{1,8}\.md$/u.test(leaf)
        || !leaf.endsWith(`-${agent.session.id.slice(-8)}.md`) || resolve(dir, leaf) !== pending.handoffPath
        || pending.transcriptPath !== pending.handoffPath.slice(0, -3) + '.transcript.md')
        return false;
    const files = await Promise.all([pending.handoffPath, pending.transcriptPath].map(path => lstat(path).catch(() => undefined)));
    return files.every(file => file?.isFile() && file.size > 0);
}
export function lateResults(agent, cut, config) {
    const results = [];
    const t = labels[config.language];
    for (const event of history(agent.session, cut)) {
        if (event.type !== 'tool/result' || record(record(event.data).meta).status === 'pending' && record(record(event.data).meta).handoffId)
            continue;
        const msg = record(record(event.data).message);
        results.push(`[${event.seq}] ${msg.isError === true ? t.error : t.result}: ${bounded(contentOf(event), 450)}`);
        if (results.length === 8)
            break;
    }
    return results.length === 0 ? '' : `\n\n${t.late}:\n${bounded(results.join('\n'), 1800)}`;
}
