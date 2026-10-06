import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { AgentClient, AgentError } from "./agent.js";

const port = Number(process.env.PORT ?? 3000);
const configuredAuthToken = process.env.WEBTERM_AUTH_TOKEN;
const authTokenFile = process.env.WEBTERM_AUTH_TOKEN_FILE?.trim();
const socketPath = process.env.AGENT_SOCKET_PATH ?? "/run/controlweb/agent.sock";
const publicOrigin = process.env.WEBTERM_PUBLIC_ORIGIN?.trim();
const allowedOrigins = new Set(
  [
    ...(process.env.WEBTERM_ALLOWED_ORIGINS ?? "").split(","),
    ...(publicOrigin ? [publicOrigin] : []),
  ]
    .map((origin) => origin.trim())
    .filter(Boolean),
);

function persistAuthToken(token: string): void {
  if (!authTokenFile) return;
  const directory = path.dirname(authTokenFile);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporaryPath = `${authTokenFile}.tmp-${process.pid}`;
  fs.writeFileSync(temporaryPath, `${token}\n`, { mode: 0o600 });
  fs.chmodSync(temporaryPath, 0o600);
  fs.renameSync(temporaryPath, authTokenFile);
}

function loadAuthToken(): string {
  let token = configuredAuthToken?.trim();
  if (authTokenFile) {
    try {
      const stored = fs.readFileSync(authTokenFile, "utf8").trim();
      if (stored) token = stored;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (token && !fs.existsSync(authTokenFile)) persistAuthToken(token);
  }
  if (!token || token.length < 8 || token.length > 256 || /[\r\n]/.test(token)) {
    throw new Error("WEBTERM_AUTH_TOKEN must be configured with 8-256 characters");
  }
  return token;
}
let authToken = loadAuthToken();

const agent = new AgentClient(socketPath);
const app = express();
app.disable("x-powered-by");
app.use((request, _response, next) => {
  request.url = request.url?.replace(/^\/terminal(?=\/|\?|$)/, "") || "/";
  next();
});
app.use(express.json({ limit: "32kb" }));

function parseCookies(request: Request): Record<string, string> {
  const header = request.headers.cookie ?? "";
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim().split("="))
      .filter(([key, value]) => key && value)
      .map(([key, value]) => [key, decodeURIComponent(value)]),
  );
}

function safeEqual(left: string | undefined, right: string): boolean {
  if (!left) return false;
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function isAuthenticated(request: Request): boolean {
  return safeEqual(parseCookies(request).controlweb_session, authToken);
}

function originAllowed(origin: string | undefined): boolean {
  return Boolean(origin && allowedOrigins.has(origin));
}

function requireAuth(request: Request, response: Response, next: NextFunction): void {
  if (!isAuthenticated(request)) {
    response.status(401).json({ error: "Authentication required" });
    return;
  }
  next();
}

function sendError(response: Response, error: unknown): void {
  const message = error instanceof Error ? error.message : "Request failed";
  const code = error instanceof AgentError ? error.code : undefined;
  const status = code === "tmux_unavailable"
    ? 503
    : error instanceof AgentError && /unknown session|invalid|working directory|name must|external session/i.test(message)
      ? 400
      : 502;
  response.status(status).json({ error: message, ...(code ? { code } : {}) });
}

app.get("/healthz", (_request, response) => response.json({ ok: true }));

app.post("/api/auth", (request, response) => {
  const token = typeof request.body?.token === "string" ? request.body.token : "";
  if (!safeEqual(token, authToken)) {
    response.status(401).json({ error: "Invalid token" });
    return;
  }
  response.setHeader(
    "Set-Cookie",
    `controlweb_session=${encodeURIComponent(authToken)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`,
  );
  response.json({ ok: true });
});

app.post("/api/auth/change-password", requireAuth, (request, response) => {
  const currentPassword = typeof request.body?.currentPassword === "string" ? request.body.currentPassword : "";
  const newPassword = typeof request.body?.newPassword === "string" ? request.body.newPassword : "";
  if (!safeEqual(currentPassword, authToken)) {
    response.status(401).json({ error: "Current password is invalid" });
    return;
  }
  if (newPassword.length < 8 || newPassword.length > 256 || /[\r\n]/.test(newPassword)) {
    response.status(400).json({ error: "New password must be 8-256 characters without newlines" });
    return;
  }
  persistAuthToken(newPassword);
  authToken = newPassword;
  response.setHeader(
    "Set-Cookie",
    `controlweb_session=${encodeURIComponent(authToken)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`,
  );
  response.json({ ok: true });
});

app.post("/api/logout", (_request, response) => {
  response.setHeader("Set-Cookie", "controlweb_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
  response.json({ ok: true });
});

app.get("/api/sessions", requireAuth, async (_request, response) => {
  try {
    response.json(await agent.list());
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/local-terminals", requireAuth, async (_request, response) => {
  try {
    response.json(await agent.listLocalTerminals());
  } catch (error) {
    sendError(response, error);
  }
});

app.post("/api/local-terminals/:id/focus", requireAuth, async (request, response) => {
  try {
    response.json({ ok: await agent.focusLocalTerminal(String(request.params.id)) });
  } catch (error) {
    sendError(response, error);
  }
});

app.post("/api/local-terminals/:id/reopen-managed", requireAuth, async (request, response) => {
  try {
    response.status(201).json(await agent.reopenLocalTerminal(String(request.params.id)));
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/preferences", requireAuth, async (_request, response) => {
  try {
    response.json(await agent.preferences());
  } catch (error) {
    sendError(response, error);
  }
});

app.patch("/api/preferences", requireAuth, async (request, response) => {
  try {
    if (typeof request.body?.open_locally_on_create !== "boolean") {
      response.status(400).json({ error: "open_locally_on_create must be boolean" });
      return;
    }
    response.json(await agent.setPreferences(request.body.open_locally_on_create));
  } catch (error) {
    sendError(response, error);
  }
});

app.post("/api/sessions", requireAuth, async (request, response) => {
  try {
    const name = request.body?.name;
    const cwd = request.body?.cwd;
    if (name !== undefined && (typeof name !== "string" || name.length > 80)) {
      response.status(400).json({ error: "Invalid session name" });
      return;
    }
    if (cwd !== undefined && (typeof cwd !== "string" || cwd.length > 4096)) {
      response.status(400).json({ error: "Invalid working directory" });
      return;
    }
    response.status(201).json(await agent.create(name, cwd));
  } catch (error) {
    sendError(response, error);
  }
});

app.patch("/api/sessions/:id", requireAuth, async (request, response) => {
  try {
    if (typeof request.body?.name !== "string") {
      response.status(400).json({ error: "A name is required" });
      return;
    }
    response.json(await agent.rename(String(request.params.id), request.body.name));
  } catch (error) {
    sendError(response, error);
  }
});

app.delete("/api/sessions/:id", requireAuth, async (request, response) => {
  try {
    response.json({ ok: await agent.kill(String(request.params.id)) });
  } catch (error) {
    sendError(response, error);
  }
});

app.post("/api/sessions/:id/open-local", requireAuth, async (request, response) => {
  try {
    response.json(await agent.openLocal(String(request.params.id)));
  } catch (error) {
    sendError(response, error);
  }
});

app.post("/api/sessions/:id/import", requireAuth, async (request, response) => {
  try {
    response.json(await agent.importSession(String(request.params.id)));
  } catch (error) {
    sendError(response, error);
  }
});

const here = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(here, "../client");
app.use(express.static(clientRoot));
app.get("/{*splat}", (_request, response) => response.sendFile(path.join(clientRoot, "index.html")));

const server = http.createServer(app);
const webSockets = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });

server.on("upgrade", (request, socket, head) => {
  const origin = request.headers.origin;
  if (!originAllowed(origin)) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  if (!safeEqual(parseCookies(request as Request).controlweb_session, authToken)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }
  const normalizedUrl = request.url?.replace(/^\/terminal(?=\/|$)/, "");
  const match = normalizedUrl?.match(/^\/ws\/sessions\/([A-Za-z0-9_-]+)$/);
  if (!match) {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }
  webSockets.handleUpgrade(request, socket, head, (webSocket) => {
    webSockets.emit("connection", webSocket, request, match[1]);
  });
});

webSockets.on("connection", (webSocket: WebSocket, _request: http.IncomingMessage, id: string) => {
  let bridge: ReturnType<AgentClient["attach"]> | undefined;
  let opened = false;
  webSocket.on("message", (raw) => {
    try {
      const message = JSON.parse(raw.toString()) as { type: string; cols?: number; rows?: number; data?: string; active?: boolean; start?: number; end?: number };
      if (!opened) {
        if (message.type !== "open") throw new Error("First terminal frame must be open");
        const cols = Math.max(2, Math.min(500, Number(message.cols ?? 120)));
        const rows = Math.max(2, Math.min(500, Number(message.rows ?? 32)));
        bridge = agent.attach(
          id,
          cols,
          rows,
          (frame) => {
            if (webSocket.readyState === WebSocket.OPEN) webSocket.send(JSON.stringify(frame));
            if (frame.type === "attached") opened = true;
          },
          () => webSocket.close(),
        );
        return;
      }
      if (message.type === "input" && typeof message.data === "string") bridge?.send({ type: "input", data: message.data });
      else if (message.type === "resize") bridge?.send({ type: "resize", cols: message.cols, rows: message.rows, active: message.active === true });
      else if (message.type === "capture") bridge?.send({ type: "capture", start: Math.max(-10000, Math.min(0, Math.trunc(message.start ?? -10000))), end: null });
      else if (message.type === "refresh") bridge?.send({ type: "refresh" });
    } catch (error) {
      if (webSocket.readyState === WebSocket.OPEN) webSocket.send(JSON.stringify({ type: "error", message: error instanceof Error ? error.message : "Invalid terminal frame" }));
    }
  });
  webSocket.on("close", () => bridge?.close());
});

server.listen(port, "0.0.0.0", () => {
  console.log(`controlweb listening on ${port}`);
});
