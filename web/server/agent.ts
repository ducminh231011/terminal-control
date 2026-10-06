import net from "node:net";

export type Session = {
  id: string;
  name: string;
  tmux_session: string;
  cwd: string;
  shell: string;
  created_at: string;
  status: string;
  local_window_open: boolean;
  managed: boolean;
  tmux_socket?: string;
};

export type LocalTerminal = {
  id: string;
  tty: string;
  title: string;
  app_id: string;
  emulator: string;
  command: string;
  shell: string;
  cwd: string;
  pid: number;
  foreground_pid: number;
  window_id?: number;
  workspace_id?: number;
  focused: boolean;
  attachable: boolean;
};

export type TerminalPreferences = {
  open_locally_on_create: boolean;
};

type AgentResponse<T> = {
  ok: boolean;
  result?: T;
  error?: string;
  error_code?: string;
};

type AgentOutput =
  | { type: "attached"; session: Session }
  | { type: "data"; data: string }
  | { type: "captured"; data: string; done: boolean }
  | { type: "exited" }
  | { type: "error"; message: string; code?: string };

export class AgentError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "AgentError";
    this.code = code;
  }
}

export class AgentClient {
  constructor(private readonly socketPath: string) {}

  async list(): Promise<Session[]> {
    return this.request<Session[]>({ type: "list" });
  }

  async listLocalTerminals(): Promise<LocalTerminal[]> {
    return this.request<LocalTerminal[]>({ type: "list_local_terminals" });
  }

  async focusLocalTerminal(id: string): Promise<boolean> {
    return this.request<boolean>({ type: "focus_local_terminal", id });
  }

  async reopenLocalTerminal(id: string): Promise<Session> {
    return this.request<Session>({ type: "reopen_local_terminal", id });
  }

  async preferences(): Promise<TerminalPreferences> {
    return this.request<TerminalPreferences>({ type: "get_preferences" });
  }

  async setPreferences(openLocallyOnCreate: boolean): Promise<TerminalPreferences> {
    return this.request<TerminalPreferences>({ type: "set_preferences", open_locally_on_create: openLocallyOnCreate });
  }

  async create(name?: string, cwd?: string): Promise<Session> {
    return this.request<Session>({ type: "create", name, cwd });
  }

  async rename(id: string, name: string): Promise<Session> {
    return this.request<Session>({ type: "rename", id, name });
  }

  async kill(id: string): Promise<boolean> {
    return this.request<boolean>({ type: "kill", id });
  }

  async openLocal(id: string): Promise<Session> {
    return this.request<Session>({ type: "open_local", id });
  }

  async importSession(id: string): Promise<Session> {
    return this.request<Session>({ type: "import", id });
  }

  attach(
    id: string,
    cols: number,
    rows: number,
    onFrame: (frame: AgentOutput) => void,
    onClose: () => void,
  ): { send: (message: object) => void; close: () => void } {
    const socket = net.createConnection(this.socketPath);
    let buffer = "";
    let closed = false;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 256 * 1024) {
        onFrame({ type: "error", message: "Host agent frame is too large" });
        socket.destroy();
        return;
      }
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!line) continue;
        try {
          const frame = JSON.parse(line) as AgentOutput | AgentResponse<unknown>;
          if ("ok" in frame && !frame.ok) onFrame({ type: "error", message: frame.error ?? "Host agent request failed", code: frame.error_code });
          else onFrame(frame as AgentOutput);
        } catch {
          onFrame({ type: "error", message: "Invalid frame from host agent" });
        }
      }
    });
    socket.once("error", (error) => {
      if (!closed) onFrame({ type: "error", message: unavailableMessage(error) });
    });
    socket.once("close", () => {
      closed = true;
      onClose();
    });
    const send = (message: object) => {
      if (!closed && !socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
    };
    socket.once("connect", () => send({ type: "attach", id, cols, rows }));
    return {
      send,
      close: () => {
        if (!closed) {
          send({ type: "detach" });
          socket.end();
        }
      },
    };
  }

  private request<T>(message: object): Promise<T> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.socketPath);
      let settled = false;
      let buffer = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        if (buffer.length > 256 * 1024) {
          reject(new AgentError("Host agent response is too large"));
          socket.destroy();
          return;
        }
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const line = buffer.slice(0, newline);
        try {
          const response = JSON.parse(line) as AgentResponse<T>;
          if (response.ok && response.result !== undefined) {
            settled = true;
            resolve(response.result);
          } else {
            settled = true;
            reject(new AgentError(response.error ?? "Host agent request failed", response.error_code));
          }
        } catch (error) {
          reject(error);
        } finally {
          socket.end();
        }
      });
      socket.once("error", (error) => {
        if (!settled) {
          settled = true;
          reject(new AgentError(unavailableMessage(error)));
        }
      });
      socket.once("connect", () => socket.write(`${JSON.stringify(message)}\n`));
    });
  }
}

function unavailableMessage(error: Error & { code?: string }): string {
  if (error.code === "ENOENT" || error.code === "ECONNREFUSED" || error.code === "ENOTSOCK") {
    return "Host agent is unavailable. Start controlweb-agent.service and retry.";
  }
  return error.message;
}
