# Controlweb Architecture

Controlweb is a self-hosted browser terminal workspace split across a native host agent and a project-only web container.

## Components

- **Frontend:** React, TypeScript, Vite, xterm.js, and the FitAddon. The browser keeps only terminal presentation and sends terminal bytes over WebSocket.
- **Web backend:** A Node.js HTTP/WebSocket server in Docker. It authenticates requests, validates origins, exposes session metadata actions, and proxies terminal frames to the Unix socket.
- **Host agent:** A Rust process running as the normal desktop user. It owns tmux lifecycle, attaches tmux clients through real PTYs, resizes PTYs, stores application metadata, and launches a local terminal emulator.
- **Host shell semantics:** The user service does not set `NoNewPrivileges`; shells created through ControlWeb retain the normal user's Unix privilege semantics, including ordinary `sudo` authentication. The agent itself remains an unprivileged user process and never stores or supplies sudo credentials.
- **Unix socket:** A project-owned runtime directory with restrictive permissions is mounted into Docker. The web service resolves the socket path on each connection, so an agent restart that replaces `agent.sock` is visible without recreating the container. Docker receives no broad host filesystem, Docker socket, host PID namespace, or privileged capabilities.
- **tmux model:** ControlWeb-created terminals use `webterm-<id>` sessions on a ControlWeb-specific tmux socket, while the agent also discovers sessions on both that socket and the user's default tmux socket. Browser connections, local windows, and manual SSH clients can attach to the same tmux session.
- **tmux executable:** The installer uses the executable backing an already-running user tmux server when one exists. This prevents an incompatible client/server pair, such as a system tmux client talking to a project-local tmux server, from producing `open terminal failed: not a terminal`.
- **Local terminal migration:** Existing non-tmux terminals are inventoried as `Local only`. Reopening one creates a new managed session with its cwd and shell where available; it never hijacks or terminates the original process tree.
- **Terminal launcher:** `controlweb-terminal` creates and opens a new managed tmux session from the caller's validated cwd. The Niri `Mod+Return` binding uses this launcher, while Kitty remains the actual emulator.
- **Scrollback:** Managed sessions use a bounded `history-limit` and enable tmux mouse mode so local Kitty clients enter tmux copy-mode for wheel scrolling. Browser PTY clients use the project `controlweb-web` terminfo entry, which retains xterm colors and key capabilities but omits tmux's client mouse capability; this prevents tmux from taking ownership of ordinary browser selection. xterm.js owns browser selection, wheel scrolling, and mobile touch scrolling whenever the foreground application is not requesting mouse reporting; for tmux's client alternate screen, the agent captures persistent pane history into xterm's normal buffer before browser scrolling begins. tmux remains available for applications that explicitly request mouse input.
- **Terminal display preferences:** Function-key controls, density profiles, and virtual display profiles live in browser-local storage. Automatic mode uses FitAddon; preset, custom, virtual-resolution, and scale modes change real xterm font metrics and report the resulting dimensions to the existing PTY resize path. Virtual resolution is a conceptual pixel target only: PTY/tmux always receive the measured xterm columns and rows, never virtual pixel dimensions. These settings never store credentials or alter server-side session state.

## Terminal flow

1. The browser authenticates with the configured application password/token.
2. The backend sends a typed JSON request to the host agent over the Unix socket.
3. For an attach, the host agent runs `tmux attach-session` inside a `portable-pty` PTY.
4. PTY output is base64 encoded as agent frames and forwarded to xterm.js over WebSocket.
5. Browser input and resize frames travel in the reverse direction.
6. Closing a browser WebSocket closes only that tmux client; tmux keeps the shell and child processes alive.

Scrolling has two deliberate paths. When no application mouse-reporting mode is active, xterm.js handles wheel and touch gestures locally with its bounded scrollback, and ordinary browser drag selects terminal text. If a tmux client is using its alternate screen, the first history wheel requests a bounded `capture-pane` snapshot; the snapshot is rendered into xterm's normal buffer, so selection and edge scrolling remain browser-owned while the tmux session continues running. During a selection, a small viewport-edge zone uses bounded animation-frame scrolling and synthetic xterm mouse movement to extend the selection without changing its owner. When an application enables mouse reporting, xterm.js forwards its mouse protocol to the PTY so applications such as btop and vim retain their mouse behavior. New output follows the live bottom only when the client is already there; a client that is reading history stays in place and can use `Jump to latest` to return.

ControlWeb-created sessions use the dedicated `controlweb` tmux socket so a stale tmux server started under an older service environment cannot impose `NoNewPrivs` on newly-created shells. Existing default-socket sessions remain discoverable and attachable without being migrated or destroyed. A shell that was already created while the old service had `NoNewPrivileges` enabled retains that irreversible kernel attribute; the agent does not destroy it, so a newly created session is required for normal `sudo` semantics in that legacy shell.

The frontend fits each visible terminal container and sends a debounced resize only after xterm.js reports valid dimensions. A visible, focused, or newly attached browser marks its resize as active; hidden tabs do not continually overwrite the active client's size. The agent applies the PTY `TIOCSWINSZ` equivalent and uses tmux's supported `window-size latest` policy, explicitly selecting the active ControlWeb client before applying its resize. tmux has one shared window size for a session, so simultaneous clients cannot have independent pane grids; the most recently active client wins and other clients render the shared window within their viewport.

## Local terminal integration

The agent detects Niri, Hyprland, or another Wayland session through the actual environment. The compositor adapter is intentionally small for the MVP: it launches a detected terminal emulator with `tmux attach-session -t <session>`. It does not modify compositor configuration, workspaces, focus, or layout.

For systemd user operation, graphical variables are not hardcoded into the unit. The agent inherits its service environment and refreshes missing graphical values from `systemctl --user show-environment` when opening a local window.

## Security boundary

- Remote exposure is expected only through Tailscale HTTPS.
- Docker binds to `127.0.0.1` only.
- A long random token gates HTTP and WebSocket access.
- WebSocket `Origin` values must match the configured allowlist.
- The host agent exposes typed session operations, not arbitrary command execution.
- tmux names, IDs, names, and working directories are validated.
- The agent runs as the normal user and uses a 0600 Unix socket.
- The web container has one bind-mounted ControlWeb runtime directory and no broad host access.
- The user unit uses `KillMode=process` so restarting the agent does not terminate the tmux server and its managed shells.

## Session discovery

The host agent queries both the ControlWeb-specific and default tmux sockets for every session. ControlWeb-created sessions are marked `Managed`; sessions that already existed are marked `External` and use a stable derived API identifier. External sessions can be attached to or opened locally immediately, but must be explicitly imported before rename or termination. The browser polls the authoritative list periodically and refreshes it after authentication, websocket reconnect, and agent reconnect.

The agent also performs a read-only `/proc` inventory of user-owned processes with controlling `/dev/pts/*` terminals, excludes tmux pane/client PTYs, and enriches entries with Niri window metadata when available. These `Local only` entries cannot be safely attached retroactively because ControlWeb does not own their PTY or process context. They are informational and have no destructive controls.

A missing or unusable tmux executable is returned as a structured `tmux_unavailable` dependency error and is never presented as an empty session list.

Run `make test-pty` against the deployed local stack to exercise the actual Docker WebSocket, agent Unix socket, PTY, tmux attach, resize, input, detach, and reattach path.

## Deployment and rollback

Development uses a foreground agent and project-local `.runtime` directory. Activation installs only the agent binary and a user unit, then starts the project Compose stack. Tailscale Serve is the final optional step. See `docs/ROLLBACK.md` and `docs/ACTIVATION.md`.
