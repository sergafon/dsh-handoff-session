# Session Handoff

Save a checkpoint and clear the model's working context without leaving the current DeepSeek Harness chat. The chat history, session ID, draft, and native lifecycles for subagents, jobs, terminals, Goal and TODO remain in DSH. The next model request starts a new series with the system prompt, a short continuation, and any new input. The plugin does not move, halt, or restart background work.

## Install from GitHub

The bundle declares DSH `>=0.2.2-rc.5 <0.3.0`. The host and browser API baseline is `0.2.2-rc.5`; the entire range has not been tested.

When the package is available at the root of a standalone GitHub repository, open **Plugins → Add plugin** and enter `https://github.com/<owner>/<repo>` or `github:<owner>/<repo>`. To install with the host tool, use `plugin_manager` with `action: install_bundle` and either spec as `target`. Append `#<full-40-character-commit-SHA>` to pin a revision. Do not use a GitHub directory URL. The package ships compiled host and client files, so installation does not need a build, a developer toolchain, or `allowBuilds`.

## Use

Ask the model to call `session_handoff` with a nonempty `summary` and `nextPrompt`. It can also supply `role`, `goal`, `completed`, `decisions`, `remaining`, `files`, `verification` and `reason`. A `pending` tool receipt means the pair has been published and a wake was accepted. It does not mean the model context has cleared. The commit occurs at the following step boundary, after the tool batch settles.

The composer dock shows a compact circular-arrow indicator: muted when auto handoff is off, accented when auto handoff is on, and colored by warning/error state at or above threshold (hover for projected occupancy against the active threshold). Open it to adjust the local auto-handoff threshold percentage (5–74%), toggle **Auto handoff** (enabled by default), or click **Hand off now**. The local threshold defaults to the configured `recommended` value. When a local threshold override is set, the urgent/error color starts at that threshold plus 10 percentage points, capped at 74%, instead of the configured `urgent` value. Auto tries once per context epoch at or above the active threshold while the popover is closed. Missing measurements disable auto, not the manual action. Threshold and auto preferences belong to the browser; neither replaces the message you are typing. Child sessions do not expose the dock or tool.

Below the effective guard, the dock sends a steer request so the model can write a summary. At or above the guard, the host writes a machine snapshot without asking for a summary first. A configured `handoffPrompt` becomes continuation guidance in that branch. The default instead tells the model to read the handoff document first and continue the task. A direct tool invocation always uses the model's summary.

## Compaction and recovery

The host replaces the model-facing surface before the built-in between-step compaction listener runs. The token meter receives an adjacent shadow-price event and replacement in one batch. The emergency guard uses the active route's measured tokens. It takes the smaller of 75% of the model window and the effective compaction threshold minus headroom for coordination: at least 1,024 tokens or 5% of the threshold. The threshold is the smaller of the configured ratio and the window minus the completion reservation and compaction headroom. DSH rc.5 defaults to an 80% ratio and 65,536 tokens of compaction headroom. Route-specific policies override the defaults. If auto compaction is off or the necessary meter/model information is absent, the guard uses the 75% cap; a fallback reading does not guarantee protection. The dock itself uses the native `contextPressure` projection.

No handoff disables DSH compaction, overrides a reject, or cancels a compact already in progress. If the system prompt and overhead still exceed the threshold after a reset, DSH may compact normally. Without a token meter, the plugin can replace the surface but cannot record a shadow price or promise a measurable occupancy drop. An invalid measurement leaves the original context in place.

A durable, unclaimed wake allows a reloaded plugin to validate the saved pair and resume preparation. A crash before wake publication or after a destructive inbox claim can leave the files without a context reset. Files alone never trigger a reset. Retry a transport failure from the dock with the same request identity.

## Files and configuration

The plugin writes a Markdown handoff and a searchable `.transcript.md` sidecar. The continuation points to the files; it does not load the transcript automatically. The document includes a bounded recent dialogue, project instructions if present, and read-only snapshots of children and background work. Inactive children are not necessarily done.

Both files can contain sensitive project or conversation data even after best-effort redaction of common credential formats. Keep them private and exclude the handoff directory from Git where applicable. The original DSH journal is not changed or redacted. Audit automatically looks only in the project's standard `.dsh/handoffs` directory.

| Setting | Default | Purpose |
| --- | --- | --- |
| `watch`, `recommended`, `urgent` | `0.12`, `0.20`, `0.30` | The local threshold defaults to `recommended`; a local override uses threshold + 10 percentage points for urgent/error, capped at 74%, instead of configured `urgent`. |
| `handoffDir` | `.dsh/handoffs` | Destination resolved against the session's actual working directory. |
| `language` | `en` (`ru` in the supplied patch) | Dock and document language. |
| `handoffPrompt` | empty | Optional dock prompt. The locale supplies the fallback when empty. |
| `instructionsFile`, `instructionsHeading` | `AGENTS.md`, `Handoff instructions` | Read only the selected project section. An empty file setting disables this read. |
| `instructionsMaxChars` | `4000` | Limit on project instructions. |
| `tailCount`, `tailMaxChars` | `3`, `3000` | Limit on recent exchanges in the main document. |
| `transcriptMaxChars` | `120000` | Limit on the searchable excerpt; older or oversized text may be omitted. |
| `transcriptReasoning`, `transcriptToolOutput` | `false`, `true` | Include reasoning or tool arguments/results in the searchable excerpt. |

## Development

Use Node.js 24. Run `npm ci --ignore-scripts`, `npm run build`, and `npm run verify`. Commit regenerated `dist/` with its TypeScript source. Verification checks types, unused declarations, byte-for-byte artifact drift, and Node tests. The GitHub Actions workflow is intended for the standalone repository root.
