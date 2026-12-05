import { type AgentEvent, parseAgentEvent } from '@agent-bridge/protocol';

/** True when this event ends a turn: `status` idle/error, or `session.ended`. */
export function isTurnEnd(event: AgentEvent): boolean {
  if (event.type === 'session.ended') return true;
  return event.type === 'status' && (event.data.state === 'idle' || event.data.state === 'error');
}

/**
 * Check a whole adapter event stream against the stream rules of the adapter contract.
 * Returns human-readable violations (empty = valid). Pure, so the server and tests can reuse it.
 *
 * Rules:
 * 1. Every event passes `parseAgentEvent`.
 * 2. The first event is `session.started`; at most one `session.ended`, and nothing after it.
 * 3. `message.delta` never follows that message's `message.done`; a message keeps one role;
 *    `message.done` needs at least one prior delta and appears once.
 * 4. `tool.call` ids are unique; each `tool.result` matches an earlier call and appears once.
 * 5. `permission.request` ids are unique; `permission.resolved` names an earlier request, once.
 * 6. At a turn end (`status` idle/error) no message or tool call is left open.
 */
export function validateStream(events: readonly unknown[]): string[] {
  const violations: string[] = [];
  const messages = new Map<string, { role: string; done: boolean }>();
  const calls = new Map<string, { done: boolean }>();
  const requests = new Set<string>();
  const resolved = new Set<string>();
  let ended = false;

  events.forEach((input, i) => {
    const at = `event #${i}`;
    const parsed = parseAgentEvent(input);
    if (parsed.kind !== 'ok') {
      violations.push(`${at}: invalid (${parsed.kind === 'invalid' ? parsed.error : 'unknown'})`);
      return;
    }
    const event = parsed.value;
    if (i === 0 && event.type !== 'session.started') {
      violations.push(`${at}: first event must be session.started, got ${event.type}`);
    }
    if (ended) violations.push(`${at}: ${event.type} after session.ended`);

    switch (event.type) {
      case 'session.started':
        if (i !== 0) violations.push(`${at}: duplicate session.started`);
        break;
      case 'session.ended':
        ended = true;
        break;
      case 'message.delta': {
        const { messageId, role } = event.data;
        const m = messages.get(messageId);
        if (!m) messages.set(messageId, { role, done: false });
        else if (m.done) violations.push(`${at}: delta for finished message ${messageId}`);
        else if (m.role !== role) violations.push(`${at}: message ${messageId} changed role`);
        break;
      }
      case 'message.done': {
        const m = messages.get(event.data.messageId);
        if (!m) violations.push(`${at}: done for unknown message ${event.data.messageId}`);
        else if (m.done) violations.push(`${at}: duplicate done for ${event.data.messageId}`);
        else m.done = true;
        break;
      }
      case 'tool.call':
        if (calls.has(event.data.callId)) {
          violations.push(`${at}: duplicate tool.call ${event.data.callId}`);
        } else calls.set(event.data.callId, { done: false });
        break;
      case 'tool.result': {
        const c = calls.get(event.data.callId);
        if (!c) violations.push(`${at}: result for unknown call ${event.data.callId}`);
        else if (c.done) violations.push(`${at}: duplicate result for ${event.data.callId}`);
        else c.done = true;
        break;
      }
      case 'permission.request':
        if (requests.has(event.data.requestId)) {
          violations.push(`${at}: duplicate permission.request ${event.data.requestId}`);
        }
        requests.add(event.data.requestId);
        break;
      case 'permission.resolved': {
        const id = event.data.requestId;
        if (!requests.has(id)) violations.push(`${at}: resolved unknown permission ${id}`);
        else if (resolved.has(id)) violations.push(`${at}: duplicate permission.resolved ${id}`);
        resolved.add(id);
        break;
      }
      case 'status':
      case 'diff':
        break;
    }

    if (event.type === 'status' && isTurnEnd(event)) {
      for (const [id, m] of messages) {
        if (!m.done) violations.push(`${at}: turn ended with message ${id} open`);
      }
      for (const [id, c] of calls) {
        if (!c.done) violations.push(`${at}: turn ended with tool call ${id} open`);
      }
    }
  });
  return violations;
}
