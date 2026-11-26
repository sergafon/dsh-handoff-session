export const emergency = 0.75;
export const toolName = 'session_handoff';
export const projectionKey = 'sessionHandoffInplace';
export function record(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
export function string(value) { return typeof value === 'string' ? value : ''; }
export function natural(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
export function configOf(value) {
    const raw = record(value);
    const text = (key, fallback) => typeof raw[key] === 'string' ? raw[key].trim() : fallback;
    const integer = (key, fallback, max, min = 0) => {
        const v = raw[key];
        if (v === undefined)
            return fallback;
        if (!natural(v) || v < min || v > max)
            throw new Error(`Invalid session handoff config: ${key}`);
        return v;
    };
    const ratio = (key, fallback) => {
        const v = raw[key] ?? fallback;
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v >= emergency)
            throw new Error(`Invalid session handoff threshold: ${key}`);
        return v;
    };
    const watch = ratio('watch', 0.12), recommended = ratio('recommended', 0.20), urgent = ratio('urgent', 0.30);
    if (!(watch < recommended && recommended < urgent))
        throw new Error('Session handoff thresholds must increase');
    const language = raw.language ?? 'en';
    if (language !== 'en' && language !== 'ru')
        throw new Error('Session handoff language must be en or ru');
    return {
        language, watch, recommended, urgent,
        handoffDir: text('handoffDir', '.dsh/handoffs') || '.dsh/handoffs', handoffPrompt: text('handoffPrompt', '').slice(0, 2000),
        instructionsFile: text('instructionsFile', 'AGENTS.md'), instructionsHeading: text('instructionsHeading', 'Handoff instructions'),
        instructionsMaxChars: integer('instructionsMaxChars', 4000, 16000),
        transcriptMaxChars: integer('transcriptMaxChars', 120000, 250000, 2000),
        transcriptReasoning: raw.transcriptReasoning === true, transcriptToolOutput: raw.transcriptToolOutput !== false,
        tailCount: integer('tailCount', 3, 8), tailMaxChars: integer('tailMaxChars', 3000, 6000),
    };
}
