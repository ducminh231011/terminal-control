import net from "node:net";
import fs from "node:fs";

export type Session = {
  id: string;
  name: string;
  tmux_session: string;
  cwd: string;
  shell: string;
  created_at: string;
  status: string;
  local_window_open: boolean;
};

type AgentResponse<T> = {
  ok: boolean;
  result?: T;
  error?: string;
};

type AgentOutput =
  | { type: "attached"; session: Session }
  | { type: "data"; data: string }
  | { type: "exited" }
  | { type: "error"; message: string };

export class AgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentError";
  }
}

export class AgentClient {
  constructor(private readonly socketPath: string) {}

  async list(): Promise<Session[]> {
    return this.request<Session[]>({ type: "list" });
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
          if ("ok" in frame && !frame.ok) onFrame({ type: "error", message: frame.error ?? "Host agent request failed" });
          else onFrame(frame as AgentOutput);
        } catch {
          onFrame({ type: "error", message: "Invalid frame from host agent" });
        }
      }
    });
    socket.once("error", (error) => {
      if (!closed) onFrame({ type: "error", message: error.message });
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
      if (!fs.existsSync(this.socketPath)) {
        reject(new AgentError("Host agent socket is not available"));
        return;
      }
      const socket = net.createConnection(this.socketPath);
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
          if (response.ok && response.result !== undefined) resolve(response.result);
          else reject(new AgentError(response.error ?? "Host agent request failed"));
        } catch (error) {
          reject(error);
        } finally {
          socket.end();
        }
      });
      socket.once("error", (error) => reject(new AgentError(error.message)));
      socket.once("connect", () => socket.write(`${JSON.stringify(message)}\n`));
    });
  }
}
