import type { Capabilities } from '@agent-bridge/protocol';
import { useState } from 'preact/hooks';
import type { ConnectionState } from '../transport/transport.js';

export interface ControlSet {
  /** Composer accepts a new prompt. */
  send: boolean;
  /** Stop button (agent supports interrupt and a turn is running). */
  stop: boolean;
  modelPicker: boolean;
  /** Image/file attachments (context references are always available). */
  attach: boolean;
  resume: boolean;
}

export interface ControlInput {
  connection: ConnectionState;
  capabilities: Capabilities | undefined;
  busy: boolean;
  /** Ended or lost: read-only. */
  closed: boolean;
}

/** Which controls to show. Derived only from capability flags and state, never from the agent's id. */
export function controlsFor({ connection, capabilities, busy, closed }: ControlInput): ControlSet {
  const online = connection.phase === 'open';
  const live = online && !closed;
  return {
    send: live && !busy,
    stop: live && busy && capabilities?.interrupt === true,
    modelPicker: capabilities?.modelSwitch === true,
    attach: capabilities?.attachments === true,
    resume: capabilities?.resume === true,
  };
}

export function Composer(props: {
  controls: ControlSet;
  onSend(text: string): Promise<boolean>;
  onStop(): void;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const { controls } = props;
  const canSend = controls.send && !sending && text.trim().length > 0;

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!canSend) return;
    setSending(true);
    try {
      if (await props.onSend(text)) setText('');
    } finally {
      setSending(false);
    }
  };

  return (
    <form class="composer" onSubmit={submit}>
      <label class="sr-only" for="prompt">
        Message
      </label>
      <textarea
        id="prompt"
        rows={2}
        value={text}
        placeholder="Ask the agent…"
        onInput={(e) => setText(e.currentTarget.value)}
      />
      {controls.stop ? (
        <button type="button" class="btn" onClick={() => props.onStop()}>
          Stop
        </button>
      ) : (
        <button type="submit" class="btn btn-primary" disabled={!canSend}>
          Send
        </button>
      )}
    </form>
  );
}
