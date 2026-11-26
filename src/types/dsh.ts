// Structural subset of the installed DSH 0.2.2-rc.5 contracts. No runtime import.
// dsh-session: Session, SessionEventInput, SurfaceIntent; dsh-llm: UserMessage.
export interface Header {
  readonly cwd?: string
  readonly origin?: string
  readonly parentSession?: string
  readonly agentPreset?: string
}
export interface RequestHeader { readonly config: { provider: string; model: string; maxTokens?: number } }
export interface ModelInfo { readonly context?: { contextWindow: number }; readonly defaultMaxTokens?: number }
export interface Event {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: unknown
  readonly surfaceOp?: unknown
  readonly sourceEventSeqs?: readonly number[]
}
export interface TextBlock { type: 'text'; text: string }
export interface Source { kind: string; [key: string]: unknown }
export interface UserMessage {
  readonly role: 'user'
  readonly id: string
  readonly source: Source
  readonly content: readonly unknown[]
}
export interface Replace { op: 'replace'; startSeq: number; endSeq: number }
export type SessionEventInput =
  | readonly ['compaction/prune', {
    shadowedRange: { start: number; end: number }; shadowedSeqs: number[]; shadowedTokenCount: number
  }]
  | readonly ['user/message', UserMessage, { surfaceOp: Replace | 'append'; sourceEventSeqs?: number[] }]
export interface Session {
  readonly id: string
  readonly header: Header
  readonly seq: number
  readonly surface: { readonly nodes: readonly number[] }
  eventAt(seq: number): Event | undefined
  requestHeader(): RequestHeader | undefined
  snapshotEvents(from?: number, to?: number): readonly Event[]
  append(events: readonly SessionEventInput[]): readonly Event[]
}

// dsh-agent-loop: ReactLoopAgent.inject and inbox replay; dsh-agent: PreStepDecision.
export interface Agent {
  readonly session: Session
  readonly inbox: { readonly nextStep: readonly UserMessage[] }
  inject(message: UserMessage): void
}
export interface PreStep {
  agent: Agent; messages: readonly UserMessage[]; signal: AbortSignal; turn: number; step: number
}
export type Decision = { kind: 'reject' } | { kind: 'enter'; messages: readonly UserMessage[]; startsRequestSeries?: true }
export type Next = () => Promise<Decision>
export interface ScopedAgent { agent: Agent }
export interface ToolExecution { agent?: Agent; callId: string; signal: AbortSignal }

export interface Schema<T> { parse(value: unknown): T }
export interface Projection<S, V> {
  key: string; stateVersion: number; stateSchema: Schema<S>
  init(header: Header, inheritedEventCount: number): S
  apply(state: S, event: Event): S
  wire: { viewSchema: Schema<V>; view(state: S): V; summary?: boolean }
}
export interface Tool<V> {
  name: string
  description: string
  parameters: object
  execute(value: unknown, exec: ToolExecution): Promise<V>
  output: { schema: object; render(args: unknown, value: V): TextBlock[]; presentationMeta(args: unknown, value: V): object }
}
export interface PromptSection {
  name: string; order: number; text(context: { agent?: Agent }): string
}
// dsh-token-meter: measure().nodes is positional; heuristicTokens is the fixed shadow price.
export interface Meter {
  measure(session: Session, header?: RequestHeader): { totalTokens: number; nodes: readonly { seq: number; heuristicTokens: number }[] }
}
export interface Descendants { listDescendants(sessionId: string): Promise<readonly unknown[]> }
export interface Host {
  get(name: 'tokenMeter'): Meter | undefined
  get(name: 'compaction'): { config?: unknown } | undefined
  get(name: 'llm'): { resolveModelInfo(provider: string, model: string, signal: AbortSignal): Promise<ModelInfo> } | undefined
  get(name: 'subagents'): Descendants | undefined
  get(name: 'jobs'): { list(owner: string): readonly unknown[] } | undefined
  get(name: 'terminals'): { list(owner: Agent): readonly unknown[] | Promise<readonly unknown[]> } | undefined
  logger: { warn(message: string): void }
  effect(setup: () => () => void, name: string): unknown
  on(name: 'agent/pre-step', handler: (payload: PreStep, next: Next) => Promise<Decision>, opts: { prepend: boolean }): () => void
  on(name: 'agent/status', handler: (payload: ScopedAgent & { status: 'idle' | 'running' }) => void): () => void
  on(name: 'session/event', handler: (session: Session, event: Event) => void): () => void
  sessionProjections: {
    snapshot(session: Session, keys: readonly string[]): { values: Record<string, unknown> }
    register<S, V>(definition: Projection<S, V>): (() => void) & PromiseLike<unknown>
  }
  systemPrompt: { section(value: PromptSection): () => void; context(value: PromptSection): () => void }
  tools: { register<V>(tool: Tool<V>, opts: { when(context: ScopedAgent): boolean }): () => void }
}
