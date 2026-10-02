import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

type Session = {
  id: string;
  name: string;
  tmux_session: string;
  cwd: string;
  shell: string;
  created_at: string;
  status: string;
  local_window_open: boolean;
};

const appBase = location.pathname === "/terminal" || location.pathname.startsWith("/terminal/") ? "/terminal" : "";

const appUrl = (url: string) => `${appBase}${url}`;

const api = async <T,>(url: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(appUrl(url), { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
};

function encode(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function decode(value: string): string {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function App() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selectedId, setSelectedId] = useState(() => localStorage.getItem("controlweb.selected") ?? "");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const next = await api<Session[]>("/api/sessions");
      setSessions(next);
      setSelectedId((current) => next.some((session) => session.id === current) ? current : next[0]?.id ?? "");
      setAuthenticated(true);
      setError("");
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : "Unable to load sessions";
      setAuthenticated(message === "Authentication required" ? false : null);
      setError(message);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { if (selectedId) localStorage.setItem("controlweb.selected", selectedId); }, [selectedId]);

  const createSession = async () => {
    const name = window.prompt("Terminal name", "Terminal");
    if (name === null) return;
    const cwd = window.prompt("Initial directory (blank uses your home)", "");
    try {
      const created = await api<Session>("/api/sessions", { method: "POST", body: JSON.stringify({ name, cwd: cwd || undefined }) });
      setSessions((current) => [...current, created]);
      setSelectedId(created.id);
      setError("");
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Unable to create terminal"); }
  };

  const renameSession = async (session: Session) => {
    const name = window.prompt("Rename terminal", session.name);
    if (name === null) return;
    try {
      const updated = await api<Session>(`/api/sessions/${session.id}`, { method: "PATCH", body: JSON.stringify({ name }) });
      setSessions((current) => current.map((item) => item.id === updated.id ? updated : item));
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Unable to rename terminal"); }
  };

  const killSession = async (session: Session) => {
    if (!window.confirm(`Terminate ${session.name}? This closes its shell and processes.`)) return;
    try {
      await api(`/api/sessions/${session.id}`, { method: "DELETE" });
      const remaining = sessions.filter((item) => item.id !== session.id);
      setSessions(remaining);
      if (selectedId === session.id) setSelectedId(remaining[0]?.id ?? "");
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Unable to terminate terminal"); }
  };

  const openLocal = async (session: Session) => {
    try {
      await api(`/api/sessions/${session.id}/open-local`, { method: "POST" });
      setError("");
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Unable to open local terminal"); }
  };

  if (authenticated === false) {
    return <main className="login-shell"><form className="login-card" onSubmit={async (event) => { event.preventDefault(); try { await api("/api/auth", { method: "POST", body: JSON.stringify({ token }) }); setAuthenticated(true); setError(""); await refresh(); } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Authentication failed"); } }}><div className="brand">CONTROLWEB</div><h1>Host terminal</h1><p>Enter the access token configured for this machine.</p><input autoFocus type="password" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Access token" /><button type="submit">Authenticate</button>{error && <div className="error">{error}</div>}</form></main>;
  }

  const selected = sessions.find((session) => session.id === selectedId);
  return <main className="app-shell"><aside className="sidebar"><div className="sidebar-head"><div><div className="brand">CONTROLWEB</div><div className="muted">Persistent host sessions</div></div><button className="new-button" onClick={() => void createSession()}>+ New Terminal</button></div><div className="session-list">{sessions.map((session) => <button key={session.id} className={`session-item ${session.id === selectedId ? "selected" : ""}`} onClick={() => setSelectedId(session.id)}><span className="status-dot" /><span className="session-copy"><strong>{session.name}</strong><small>{session.cwd}</small></span><span className="session-state">{session.status}</span></button>)}{sessions.length === 0 && <div className="empty">No terminals yet.<br />Create one to get started.</div>}</div></aside><section className="workspace">{selected ? <><header className="workspace-head"><div><h1>{selected.name}</h1><div className="session-meta">{selected.shell} · {selected.cwd}</div></div><div className="workspace-actions"><button onClick={() => void openLocal(selected)}>Open locally</button><button onClick={() => void renameSession(selected)}>Rename</button><button className="danger" onClick={() => void killSession(selected)}>Terminate</button></div></header><TerminalView key={selected.id} session={selected} onError={setError} /></> : <div className="welcome"><div className="brand">CONTROLWEB</div><h1>Your terminals, wherever you are.</h1><p>Create a persistent host terminal to begin.</p><button className="new-button" onClick={() => void createSession()}>+ New Terminal</button></div>}{error && <div className="toast error">{error}</div>}</section></main>;
}

function TerminalView({ session, onError }: { session: Session; onError: (message: string) => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);

  const send = useCallback((message: object) => {
    if (socketRef.current?.readyState === WebSocket.OPEN) socketRef.current.send(JSON.stringify(message));
  }, []);

  const resize = useCallback(() => {
    const terminal = terminalRef.current;
    const fit = fitRef.current;
    if (!terminal || !fit) return;
    try { fit.fit(); send({ type: "resize", cols: terminal.cols, rows: terminal.rows }); } catch { }
  }, [send]);

  useEffect(() => {
    if (!containerRef.current) return;
    const terminal = new Terminal({ cursorBlink: true, convertEol: false, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 14, scrollback: 5000, theme: { background: "#0b1016", foreground: "#d9e2ef", cursor: "#63d7ff" } });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(containerRef.current);
    terminalRef.current = terminal;
    fitRef.current = fit;
    let disposed = false;
    let retryTimer: number | undefined;
    const connect = () => {
      if (disposed) return;
      const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${appBase}/ws/sessions/${session.id}`);
      socketRef.current = socket;
      socket.addEventListener("open", () => { setConnected(true); fit.fit(); socket.send(JSON.stringify({ type: "open", cols: terminal.cols, rows: terminal.rows })); });
      socket.addEventListener("message", (event) => { const frame = JSON.parse(event.data) as { type: string; data?: string; message?: string }; if (frame.type === "data" && frame.data) terminal.write(decode(frame.data)); if (frame.type === "error") onError(frame.message ?? "Terminal connection error"); });
      socket.addEventListener("close", () => { setConnected(false); if (!disposed) retryTimer = window.setTimeout(connect, 1500); });
    };
    connect();
    const dataDisposable = terminal.onData((data) => send({ type: "input", data: encode(data) }));
    const observer = new ResizeObserver(resize);
    observer.observe(containerRef.current);
    window.visualViewport?.addEventListener("resize", resize);
    resize();
    return () => { disposed = true; if (retryTimer !== undefined) window.clearTimeout(retryTimer); observer.disconnect(); window.visualViewport?.removeEventListener("resize", resize); dataDisposable.dispose(); socketRef.current?.close(); terminal.dispose(); terminalRef.current = null; socketRef.current = null; };
  }, [onError, resize, send, session.id]);

  const control = (label: string, value: string) => <button onClick={() => { send({ type: "input", data: encode(value) }); terminalRef.current?.focus(); }}>{label}</button>;
  const paste = async () => { try { const text = await navigator.clipboard.readText(); send({ type: "input", data: encode(text) }); terminalRef.current?.focus(); } catch { onError("Clipboard permission was denied"); } };
  return <div className="terminal-pane"><div className="terminal-status"><span className={`status-dot ${connected ? "online" : "offline"}`} />{connected ? "Connected" : "Connecting…"}</div><div className="terminal-container" ref={containerRef} /><div className="terminal-toolbar">{control("Esc", "\x1b")}{control("Ctrl", "\x03")}{control("Alt", "\x1b")}{control("Tab", "\t")}{control("↑", "\x1b[A")}{control("↓", "\x1b[B")}{control("←", "\x1b[D")}{control("→", "\x1b[C")}{control("Home", "\x1b[H")}{control("End", "\x1b[F")}{control("PgUp", "\x1b[5~")}{control("PgDn", "\x1b[6~")}{control("Paste", "")}</div><div className="terminal-toolbar secondary">{control("Ctrl+C", "\x03")}{control("Ctrl+D", "\x04")}{control("Ctrl+L", "\x0c")}{control("Ctrl+Z", "\x1a")}<button onClick={() => void paste()}>Paste clipboard</button></div></div>;
}
