import { open } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { record, string } from './config.js';
export function redactSecrets(text) {
    return text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu, '[redacted]')
        .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[A-Z0-9]{16})\b/gu, '[redacted]')
        .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/giu, '$1[redacted]')
        .replace(/\b((?:api[_-]?key|[a-z0-9_-]*token|password|secret)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;<>]+)/giu, '$1[redacted]');
}
export function cwdOf(session) {
    let cwd = session.header.cwd;
    for (let seq = session.seq - 1; seq >= 0; seq--) {
        const event = session.eventAt(seq);
        if (event?.type !== 'working-directory/change')
            continue;
        cwd = string(record(event.data).cwd);
        break;
    }
    if (!cwd || !isAbsolute(cwd))
        throw new Error('Session working directory is unavailable');
    return cwd;
}
export function blockText(value, reasoning = false, tools = false) {
    if (!Array.isArray(value))
        return '';
    return value.flatMap(item => {
        const part = record(item);
        if (part.type === 'text')
            return [string(part.text)];
        if (reasoning && part.type === 'reasoning')
            return [string(part.text)];
        if (tools && part.type === 'tool-call')
            return [`${string(part.name)} ${string(part.arguments)}`];
        return [];
    }).join('\n').trim();
}
export function ownInput(event) {
    const source = record(record(event.data).source);
    return source.kind === 'handoff-checkpoint' || source.kind === 'handoff-resume' || source.kind === 'handoff-wake'
        || (source.kind === 'user' && /^dsh-handoff:v1:/u.test(string(source.rpcId)));
}
export function history(session, from = 0, to = session.seq) {
    return { *[Symbol.iterator]() {
            for (let seq = from; seq < to; seq++) {
                const event = session.eventAt(seq);
                if (event)
                    yield event;
            }
        } };
}
export async function projectInstructions(cwd, config) {
    if (!config.instructionsFile || config.instructionsMaxChars === 0)
        return '';
    const input = await open(resolve(cwd, config.instructionsFile), 'r').catch(() => undefined);
    if (!input)
        return '';
    try {
        if (!(await input.stat()).isFile())
            return '';
        const bytes = Buffer.alloc(65_536);
        const { bytesRead } = await input.read(bytes, 0, bytes.length, 0);
        const text = bytes.subarray(0, bytesRead).toString('utf8');
        const lines = text.split(/\r?\n/u);
        if (bytesRead === bytes.length)
            lines.pop();
        if (!config.instructionsHeading)
            return redactSecrets(lines.join('\n')).slice(0, config.instructionsMaxChars);
        let fence = '', level = 0;
        const selected = [];
        for (const line of lines) {
            const delimiter = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
            const heading = !fence && /^(#{1,6})\s+(.+?)\s*#*\s*$/u.exec(line);
            if (heading && level && heading[1].length <= level)
                break;
            if (level)
                selected.push(line);
            else if (heading && heading[2] === config.instructionsHeading)
                level = heading[1].length;
            if (!fence && delimiter)
                fence = delimiter;
            else if (delimiter && delimiter[0] === fence[0] && delimiter.length >= fence.length && line.trim() === delimiter)
                fence = '';
        }
        return redactSecrets(selected.join('\n')).trim().slice(0, config.instructionsMaxChars);
    }
    catch {
        return '';
    }
    finally {
        await input.close();
    }
}
async function listChildren(service, session) {
    const rows = await service.listDescendants(session.id);
    return rows;
}
export async function children(ctx, session) {
    const service = ctx.get('subagents');
    if (typeof service?.listDescendants !== 'function')
        return;
    try {
        const rows = await listChildren(service, session);
        const tracked = [], recent = [];
        for (const value of rows) {
            const row = record(value);
            const id = string(row.id);
            if (!id)
                continue;
            const status = row.activity === 'running' || row.activity === 'inactive' || row.activity === 'done' ? row.activity : 'unknown';
            const list = status === 'running' ? tracked : recent;
            if (list.length === 8)
                list.shift();
            list.push({ id, name: string(row.path) || string(row.name), status, task: string(row.label) });
        }
        return [...tracked, ...recent.reverse()].slice(0, 8);
    }
    catch {
        return undefined;
    }
}
export async function background(ctx, agent) {
    const describe = (rows) => rows?.slice(0, 8).map(value => {
        const row = record(value);
        return [row.id, row.status ?? row.running, row.title ?? row.name].map(v => typeof v === 'boolean' ? String(v) : string(v)).filter(Boolean).join(' · ');
    }).filter(Boolean);
    let jobs, terminals;
    try {
        jobs = describe(ctx.get('jobs')?.list(agent.session.id));
    }
    catch { /* optional */ }
    try {
        terminals = describe(await ctx.get('terminals')?.list(agent));
    }
    catch { /* optional */ }
    return { jobs, terminals };
}
