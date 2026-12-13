import { antigravityPath } from '@heimdall/schema';

import {
  isRecord,
  linesOf,
  optionalOf,
  timeOf,
  tokensOf,
  UnreadableLineError,
} from './session-insight.ts';
import type { Batch, HarnessParser, Request, ToolCall } from './session-insight.ts';
import { openingReader, progressOf } from './session-tags.ts';

// Antigravity numbers steps within a conversation. A rewind can reuse an
// index, so include the step's creation time as well as the path's UUID.
const stepOf = (value: Record<string, unknown>, sessionId: string) => {
  const at = timeOf(value.created_at);
  const index = tokensOf(value.step_index, Number.MAX_SAFE_INTEGER);
  if (at === undefined || index === null) {
    throw new UnreadableLineError('A step needs an index and creation time.');
  }
  return { at, requestId: `${sessionId}:${String(index)}:${String(at)}` };
};

const responseOf = (
  value: Record<string, unknown>,
  step: ReturnType<typeof stepOf>,
  offset: number,
) => {
  const model = optionalOf(value.model, 'name');
  const input = tokensOf(value.input_tokens);
  const cacheRead = tokensOf(value.cache_read_tokens);
  const output = tokensOf(value.output_tokens);
  if (model === null || input === null || cacheRead === null || output === null) {
    // A step with incomplete usage still has a time, but no request or calls.
    return undefined;
  }
  const request: Request = {
    ...step,
    cacheRead,
    cacheWrite: 0,
    cacheWrite1h: null,
    cacheWrite5m: null,
    input,
    model,
    offset,
    output,
    reasoning: null,
    skill: null,
    stopReason: optionalOf(value.status, 'name'),
  };
  const calls: ToolCall[] = [];
  const tools: unknown[] = Array.isArray(value.tool_calls) ? value.tool_calls : [];
  for (const [index, tool] of tools.entries()) {
    const name = isRecord(tool) ? optionalOf(tool.name, 'name') : null;
    if (name !== null) {
      calls.push({
        ...step,
        callId: `${step.requestId}:${String(index)}`,
        kind: 'tool',
        lineId: null,
        mcpServer: null,
        name,
        offset,
        skill: null,
      });
    }
  }
  return { calls, dropped: calls.length !== tools.length, request };
};

export const antigravityParser: HarnessParser = {
  harness: 'antigravity',
  holds: (path) => (antigravityPath(path)?.kind === 'log' ? 'facts' : 'other'),
  parse: ({ complete, content, factLimit, offset, path, state }) => {
    const file = antigravityPath(path);
    const batch: Batch = {
      agent: null,
      atFactLimit: false,
      owner: null,
      parsedThrough: offset,
      requests: [],
      span: null,
      toolCalls: [],
      transcript: false,
      unreadableLines: 0,
    };
    if (file?.kind !== 'log') {
      return { ...batch, parsedThrough: offset + content.byteLength };
    }
    batch.owner = { agentId: null, sessionId: file.sessionId };
    batch.transcript = true;
    const opening = openingReader(progressOf(state));
    const requests = new Map<string, Request>();
    const calls = new Map<string, ToolCall>();
    for (const line of linesOf(content, offset, complete)) {
      if (requests.size + calls.size >= factLimit) {
        batch.atFactLimit = true;
        break;
      }
      batch.parsedThrough = line.end;
      if (line.kind === 'blank') {
        continue;
      }
      if (line.kind !== 'json' || !isRecord(line.value)) {
        batch.unreadableLines += 1;
        continue;
      }
      const { value } = line;
      try {
        const step = stepOf(value, file.sessionId);
        if (value.type === 'PLANNER_RESPONSE') {
          const response = responseOf(value, step, line.offset);
          if (response !== undefined) {
            opening.respond();
            requests.set(step.requestId, response.request);
            for (const call of response.calls) {
              calls.set(call.callId, call);
            }
          }
          if (response === undefined || response.dropped) {
            batch.unreadableLines += 1;
          }
        } else if (
          value.type === 'USER_INPUT' &&
          typeof value.content === 'string' &&
          opening.message(step.at, [value.content])
        ) {
          batch.unreadableLines += 1;
        }
        const moment = { at: step.at, cwd: null, gitBranch: null, version: null };
        const span = batch.span;
        batch.span = {
          first: span === null || step.at < span.first.at ? moment : span.first,
          last: span === null || step.at >= span.last.at ? moment : span.last,
        };
      } catch (error) {
        if (!(error instanceof UnreadableLineError)) {
          throw error;
        }
        batch.unreadableLines += 1;
      }
    }
    return {
      ...batch,
      opening: opening.reported,
      requests: [...requests.values()],
      state: opening.progress,
      toolCalls: [...calls.values()],
    };
  },
  requestIdOf: (line, path) => {
    const file = path === undefined ? undefined : antigravityPath(path);
    if (file?.kind !== 'log' || !isRecord(line) || line.type !== 'PLANNER_RESPONSE') {
      return null;
    }
    try {
      return stepOf(line, file.sessionId).requestId;
    } catch (error) {
      if (error instanceof UnreadableLineError) {
        return null;
      }
      throw error;
    }
  },
  version: 1,
};
