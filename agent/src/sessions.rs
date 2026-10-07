use crate::compositor::CompositorAdapter;
use crate::inventory::LocalTerminal;
use crate::protocol::{AttachInput, AttachOutput, MAX_AGENT_FRAME_BYTES};
use anyhow::{Context, Result, anyhow, bail};
use base64::Engine;
use chrono::{Local, TimeZone, Utc};
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use rand::distr::{Alphanumeric, SampleString};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::env;
use std::fmt;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio::task;

const PREFIX: &str = "webterm-";
const CONTROLWEB_HISTORY_LIMIT: &str = "10000";
const CONTROLWEB_WEB_TERM: &str = "controlweb-web";
const CONTROLWEB_WEB_TERMINFO_ENV: &str = "WEBTERM_WEB_TERMINFO_DIR";

#[derive(Debug)]
pub struct TmuxUnavailable {
    path: String,
    reason: String,
}

impl fmt::Display for TmuxUnavailable {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "tmux is unavailable on the host (configured executable: {}; {})",
            self.path, self.reason
        )
    }
}

impl std::error::Error for TmuxUnavailable {}

pub fn error_code(error: &anyhow::Error) -> Option<&'static str> {
    error
        .chain()
        .any(|cause| cause.is::<TmuxUnavailable>())
        .then_some("tmux_unavailable")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionMetadata {
    pub id: String,
    pub name: String,
    pub tmux_session: String,
    pub cwd: String,
    pub shell: String,
    pub created_at: String,
    pub status: String,
    pub local_window_open: bool,
    #[serde(default = "default_managed")]
    pub managed: bool,
    #[serde(default)]
    pub tmux_socket: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct MetadataFile {
    sessions: HashMap<String, SessionMetadata>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalPreferences {
    #[serde(default = "default_open_locally_on_create")]
    pub open_locally_on_create: bool,
}

impl Default for TerminalPreferences {
    fn default() -> Self {
        Self {
            open_locally_on_create: true,
        }
    }
}

pub struct SessionManager {
    state_path: PathBuf,
    preferences_path: PathBuf,
    tmux_bin: String,
    control_socket: String,
    metadata: Mutex<MetadataFile>,
    preferences: Mutex<TerminalPreferences>,
    metadata_write: tokio::sync::Mutex<()>,
}

impl SessionManager {
    pub async fn new(state_dir: PathBuf, tmux_bin: String, control_socket: String) -> Result<Self> {
        tokio::fs::create_dir_all(&state_dir).await?;
        let state_path = state_dir.join("sessions.json");
        let preferences_path = state_dir.join("preferences.json");
        let metadata = match tokio::fs::read_to_string(&state_path).await {
            Ok(content) => serde_json::from_str(&content).context("decode session metadata")?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => MetadataFile::default(),
            Err(error) => return Err(error.into()),
        };
        let preferences = match tokio::fs::read_to_string(&preferences_path).await {
            Ok(content) => serde_json::from_str(&content).context("decode terminal preferences")?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                TerminalPreferences::default()
            }
            Err(error) => return Err(error.into()),
        };
        Ok(Self {
            state_path,
            preferences_path,
            tmux_bin,
            control_socket,
            metadata: Mutex::new(metadata),
            preferences: Mutex::new(preferences),
            metadata_write: tokio::sync::Mutex::new(()),
        })
    }

    pub async fn list(&self) -> Result<Vec<SessionMetadata>> {
        self.ensure_tmux_available().await?;
        let mut live = HashMap::new();
        for socket in [None, Some(self.control_socket.as_str())] {
            let output = self
                .run_tmux_on(
                    socket,
                    &[
                        "list-sessions",
                        "-F",
                        "#{session_name}\t#{session_created}\t#{session_attached}\t#{session_path}",
                    ],
                )
                .await?;
            if output.status.success() {
                for line in String::from_utf8_lossy(&output.stdout).lines() {
                    let fields: Vec<&str> = line.splitn(4, '\t').collect();
                    if fields.len() != 4 || fields[0].is_empty() {
                        continue;
                    }
                    let stored = self.metadata.lock().expect("session metadata mutex");
                    let existing = stored
                        .sessions
                        .values()
                        .find(|session| {
                            session.tmux_session == fields[0]
                                && session.tmux_socket.as_deref() == socket
                        })
                        .cloned();
                    drop(stored);
                    let (id, mut metadata) = match existing {
                        Some(session) => (session.id.clone(), session),
                        None => {
                            let id = external_id(socket, fields[0]);
                            (
                                id.clone(),
                                SessionMetadata {
                                    id,
                                    name: fields[0].to_owned(),
                                    tmux_session: fields[0].to_owned(),
                                    cwd: fields[3].to_owned(),
                                    shell: default_shell(),
                                    created_at: String::new(),
                                    status: "detached".to_owned(),
                                    local_window_open: false,
                                    managed: false,
                                    tmux_socket: socket.map(str::to_owned),
                                },
                            )
                        }
                    };
                    let created_at = timestamp_to_rfc3339(fields[1]);
                    metadata.created_at = if metadata.created_at.is_empty() {
                        created_at
                    } else {
                        metadata.created_at
                    };
                    metadata.status = if fields[2] == "0" {
                        "detached".to_owned()
                    } else {
                        "attached".to_owned()
                    };
                    metadata.cwd = fields[3].to_owned();
                    live.insert(id, metadata);
                }
            } else if !is_no_sessions(&output) {
                bail!(
                    "tmux could not list sessions: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                );
            }
        }
        {
            let mut stored = self.metadata.lock().expect("session metadata mutex");
            stored.sessions.retain(|id, _| live.contains_key(id));
            stored.sessions.extend(live.clone());
        }
        self.save_metadata().await?;
        let mut sessions: Vec<_> = live.into_values().collect();
        sessions.sort_by(|left, right| left.created_at.cmp(&right.created_at));
        Ok(sessions)
    }

    pub async fn list_local_terminals(&self) -> Result<Vec<LocalTerminal>> {
        self.ensure_tmux_available().await?;
        Ok(crate::inventory::discover(
            &self.tmux_bin,
            &self.control_socket,
        )?)
    }

    pub async fn focus_local_terminal(&self, id: &str) -> Result<bool> {
        self.ensure_tmux_available().await?;
        let terminal = crate::inventory::find(id, &self.tmux_bin, &self.control_socket)?;
        let window_id = terminal
            .window_id
            .ok_or_else(|| anyhow!("Niri window information is unavailable for this terminal"))?;
        let environment = graphical_environment();
        CompositorAdapter::detect(&environment).focus_window(window_id, &environment)?;
        Ok(true)
    }

    pub async fn reopen_local_terminal(&self, id: &str) -> Result<SessionMetadata> {
        self.ensure_tmux_available().await?;
        let terminal = crate::inventory::find(id, &self.tmux_bin, &self.control_socket)?;
        let shell = resolve_shell(&terminal.shell)?;
        let name = reopened_name(&terminal);
        let session = self
            .create_with_shell(Some(name), Some(terminal.cwd.clone()), Some(shell))
            .await?;
        self.open_local(&session.id).await
    }

    pub async fn launch_terminal(
        &self,
        name: Option<String>,
        cwd: Option<String>,
    ) -> Result<SessionMetadata> {
        self.ensure_tmux_available().await?;
        let session = self.create(name, cwd).await?;
        self.open_local(&session.id).await
    }

    pub async fn preferences(&self) -> Result<TerminalPreferences> {
        Ok(self.preferences.lock().expect("preferences mutex").clone())
    }

    pub async fn set_preferences(
        &self,
        preferences: TerminalPreferences,
    ) -> Result<TerminalPreferences> {
        *self.preferences.lock().expect("preferences mutex") = preferences.clone();
        self.save_preferences().await?;
        Ok(preferences)
    }

    pub async fn create(
        &self,
        name: Option<String>,
        cwd: Option<String>,
    ) -> Result<SessionMetadata> {
        self.create_with_shell(name, cwd, None).await
    }

    async fn create_with_shell(
        &self,
        name: Option<String>,
        cwd: Option<String>,
        shell: Option<String>,
    ) -> Result<SessionMetadata> {
        self.ensure_tmux_available().await?;
        let id = random_id();
        let tmux_session = format!("{PREFIX}{id}");
        let cwd = validated_cwd(cwd)?;
        let shell = shell.unwrap_or_else(default_shell);
        if !Path::new(&shell).is_file() {
            bail!("configured shell does not exist: {shell}");
        }
        let output = self
            .run_tmux_on(
                Some(&self.control_socket),
                &["new-session", "-d", "-s", &tmux_session, "-c", &cwd, &shell],
            )
            .await?;
        if !output.status.success() {
            bail!(
                "tmux could not create session: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        configure_managed_session(&self.tmux_bin, Some(&self.control_socket), &tmux_session);
        let display_name = self.next_session_name(name.as_deref(), &id).await?;
        let metadata = SessionMetadata {
            id: id.clone(),
            name: display_name,
            tmux_session,
            cwd,
            shell,
            created_at: Utc::now().to_rfc3339(),
            status: "detached".to_owned(),
            local_window_open: false,
            managed: true,
            tmux_socket: Some(self.control_socket.clone()),
        };
        self.metadata
            .lock()
            .expect("session metadata mutex")
            .sessions
            .insert(id, metadata.clone());
        self.save_metadata().await?;
        Ok(metadata)
    }

    pub async fn rename(&self, id: &str, name: String) -> Result<SessionMetadata> {
        self.ensure_tmux_available().await?;
        let name = normalized_name(&name, id)?;
        let updated = {
            let mut metadata = self.metadata.lock().expect("session metadata mutex");
            let session = metadata
                .sessions
                .get_mut(id)
                .ok_or_else(|| anyhow!("unknown session"))?;
            if !session.managed {
                bail!("external session must be imported before it can be renamed");
            }
            session.name = name;
            session.clone()
        };
        self.save_metadata().await?;
        Ok(updated)
    }

    pub async fn kill(&self, id: &str) -> Result<bool> {
        self.ensure_tmux_available().await?;
        let session = self.session_for_id(id)?;
        if !session.managed {
            bail!("external session must be imported before it can be terminated");
        }
        let output = self
            .run_tmux_on(
                session.tmux_socket.as_deref(),
                &["kill-session", "-t", &session.tmux_session],
            )
            .await?;
        if !output.status.success()
            && !String::from_utf8_lossy(&output.stderr).contains("can't find session")
        {
            bail!(
                "tmux could not kill session: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        self.metadata
            .lock()
            .expect("session metadata mutex")
            .sessions
            .remove(id);
        self.save_metadata().await?;
        Ok(true)
    }

    pub async fn import(&self, id: &str) -> Result<SessionMetadata> {
        self.ensure_tmux_available().await?;
        let imported = {
            let mut metadata = self.metadata.lock().expect("session metadata mutex");
            let session = metadata
                .sessions
                .get_mut(id)
                .ok_or_else(|| anyhow!("unknown session"))?;
            session.managed = true;
            session.clone()
        };
        configure_managed_session(
            &self.tmux_bin,
            imported.tmux_socket.as_deref(),
            &imported.tmux_session,
        );
        self.save_metadata().await?;
        Ok(imported)
    }

    pub async fn open_local(&self, id: &str) -> Result<SessionMetadata> {
        self.ensure_tmux_available().await?;
        let session = self.session_for_id(id)?;
        let environment = graphical_environment();
        let compositor = CompositorAdapter::detect(&environment);
        compositor.launch_terminal(
            &session.tmux_session,
            Path::new(&session.cwd),
            &environment,
            &self.tmux_bin,
            session.tmux_socket.as_deref(),
        )?;
        let mut metadata = session;
        metadata.local_window_open = true;
        self.metadata
            .lock()
            .expect("session metadata mutex")
            .sessions
            .insert(id.to_owned(), metadata.clone());
        self.save_metadata().await?;
        Ok(metadata)
    }

    pub async fn attach<R, W>(
        &self,
        lines: &mut R,
        writer: &mut W,
        id: &str,
        cols: u16,
        rows: u16,
    ) -> Result<()>
    where
        R: AsyncBufRead + Unpin,
        W: AsyncWrite + Unpin,
    {
        self.ensure_tmux_available().await?;
        let session = self.session_for_id(id)?;
        let pty_system = native_pty_system();
        let pair = pty_system.openpty(PtySize {
            rows: rows.clamp(2, 500),
            cols: cols.clamp(2, 500),
            pixel_width: 0,
            pixel_height: 0,
        })?;
        let mut command = CommandBuilder::new(&self.tmux_bin);
        if let Some(socket) = session.tmux_socket.as_deref() {
            command.arg("-L");
            command.arg(socket);
        }
        command.args(["attach-session", "-t", &session.tmux_session]);
        command.env("TERM", CONTROLWEB_WEB_TERM);
        if let Ok(terminfo_dir) = env::var(CONTROLWEB_WEB_TERMINFO_ENV) {
            command.env("TERMINFO", terminfo_dir);
        }
        let mut child = pair.slave.spawn_command(command)?;
        let client_pid = child.process_id();
        drop(pair.slave);
        if session.managed {
            configure_managed_session(
                &self.tmux_bin,
                session.tmux_socket.as_deref(),
                &session.tmux_session,
            );
            set_latest_window_size(
                &self.tmux_bin,
                session.tmux_socket.as_deref(),
                &session.tmux_session,
            );
        }
        if let Some(client_pid) = client_pid {
            activate_tmux_client(
                &self.tmux_bin,
                session.tmux_socket.as_deref(),
                &session.tmux_session,
                client_pid,
            );
        }
        let reader = pair.master.try_clone_reader()?;
        let mut writer_pty = pair.master.take_writer()?;
        let master = Arc::new(Mutex::new(pair.master));
        let (output_tx, mut output_rx) = mpsc::unbounded_channel::<AttachOutput>();
        let output_thread = task::spawn_blocking(move || read_pty(reader, output_tx));
        write_frame(
            writer,
            &AttachOutput::Attached {
                session: session.clone(),
            },
        )
        .await?;

        loop {
            tokio::select! {
                Some(output) = output_rx.recv() => {
                    let exited = matches!(output, AttachOutput::Exited);
                    write_frame(writer, &output).await?;
                    if exited { break; }
                }
                result = read_frame(lines) => {
                    let Some(line) = result? else { break; };
                    let input: AttachInput = serde_json::from_str(&line).context("decode attach frame")?;
                    match input {
                        AttachInput::Input { data } => {
                            let bytes = base64::engine::general_purpose::STANDARD.decode(data)?;
                            writer_pty.write_all(&bytes)?;
                            writer_pty.flush()?;
                        }
                        AttachInput::Resize { cols, rows, active } => {
                            let rows = rows.clamp(2, 500);
                            let cols = cols.clamp(2, 500);
                            master.lock().expect("pty master mutex").resize(PtySize {
                                rows,
                                cols,
                                pixel_width: 0,
                                pixel_height: 0,
                            })?;
                            if active {
                                if let Some(client_pid) = client_pid {
                                    activate_tmux_client(&self.tmux_bin, session.tmux_socket.as_deref(), &session.tmux_session, client_pid);
                                }
                            }
                        }
                        AttachInput::Capture { start, end } => {
                            let captured = capture_tmux_pane(
                                &self.tmux_bin,
                                session.tmux_socket.as_deref(),
                                &session.tmux_session,
                                start,
                                end,
                            )?;
                            write_capture_frames(writer, captured).await?;
                        }
                        AttachInput::Refresh => {
                            if let Some(client_pid) = client_pid {
                                refresh_tmux_client(
                                    &self.tmux_bin,
                                    session.tmux_socket.as_deref(),
                                    client_pid,
                                );
                            }
                        }
                        AttachInput::Detach => break,
                    }
                }
            }
        }
        if let Some(client_pid) = client_pid {
            detach_tmux_client(&self.tmux_bin, session.tmux_socket.as_deref(), client_pid);
        }
        drop(writer_pty);
        drop(master);
        let _ = child.wait();
        output_thread.abort();
        Ok(())
    }

    fn session_for_id(&self, id: &str) -> Result<SessionMetadata> {
        if !valid_id(id) {
            bail!("invalid session id");
        }
        self.metadata
            .lock()
            .expect("session metadata mutex")
            .sessions
            .get(id)
            .cloned()
            .ok_or_else(|| anyhow!("unknown session"))
    }

    async fn run_tmux(&self, args: &[&str]) -> Result<std::process::Output> {
        self.run_tmux_on(None, args).await
    }

    async fn run_tmux_on(
        &self,
        socket: Option<&str>,
        args: &[&str],
    ) -> Result<std::process::Output> {
        let tmux_bin = self.tmux_bin.clone();
        let socket = socket.map(str::to_owned);
        let args = args
            .iter()
            .map(|value| (*value).to_owned())
            .collect::<Vec<_>>();
        task::spawn_blocking(move || {
            let mut command = std::process::Command::new(&tmux_bin);
            if let Some(socket) = socket {
                command.args(["-L", &socket]);
            }
            let output = command
                .args(args)
                .stdin(Stdio::null())
                .output()
                .map_err(|error| {
                    if error.kind() == std::io::ErrorKind::NotFound {
                        anyhow::Error::new(TmuxUnavailable {
                            path: tmux_bin.clone(),
                            reason: "executable was not found".to_owned(),
                        })
                    } else {
                        anyhow::Error::new(error).context("run tmux")
                    }
                })?;
            Ok(output)
        })
        .await?
    }

    async fn ensure_tmux_available(&self) -> Result<()> {
        let output = self.run_tmux(&["-V"]).await?;
        if output.status.success() {
            return Ok(());
        }
        Err(anyhow::Error::new(TmuxUnavailable {
            path: self.tmux_bin.clone(),
            reason: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        }))
    }

    async fn save_metadata(&self) -> Result<()> {
        let _write_guard = self.metadata_write.lock().await;
        let content =
            serde_json::to_vec_pretty(&*self.metadata.lock().expect("session metadata mutex"))?;
        let temp_path = self.state_path.with_extension("json.tmp");
        tokio::fs::write(&temp_path, content).await?;
        tokio::fs::rename(temp_path, &self.state_path).await?;
        Ok(())
    }

    async fn save_preferences(&self) -> Result<()> {
        let _write_guard = self.metadata_write.lock().await;
        let content =
            serde_json::to_vec_pretty(&*self.preferences.lock().expect("preferences mutex"))?;
        let temp_path = self.preferences_path.with_extension("json.tmp");
        tokio::fs::write(&temp_path, content).await?;
        tokio::fs::rename(temp_path, &self.preferences_path).await?;
        Ok(())
    }
}

async fn read_frame<R: AsyncBufRead + Unpin>(reader: &mut R) -> Result<Option<String>> {
    let mut line = String::new();
    let bytes = reader.read_line(&mut line).await?;
    if bytes == 0 {
        return Ok(None);
    }
    if bytes > MAX_AGENT_FRAME_BYTES {
        bail!("agent frame exceeds {} bytes", MAX_AGENT_FRAME_BYTES);
    }
    Ok(Some(line))
}

fn read_pty(mut reader: Box<dyn Read + Send>, output_tx: mpsc::UnboundedSender<AttachOutput>) {
    let mut buffer = [0_u8; 16 * 1024];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(size) => {
                let data = base64::engine::general_purpose::STANDARD.encode(&buffer[..size]);
                if output_tx.send(AttachOutput::Data { data }).is_err() {
                    return;
                }
            }
            Err(_) => break,
        }
    }
    let _ = output_tx.send(AttachOutput::Exited);
}

async fn write_frame<W: AsyncWrite + Unpin>(writer: &mut W, frame: &AttachOutput) -> Result<()> {
    writer
        .write_all(serde_json::to_string(frame)?.as_bytes())
        .await?;
    writer.write_all(b"\n").await?;
    writer.flush().await?;
    Ok(())
}

fn detach_tmux_client(tmux_bin: &str, socket: Option<&str>, client_pid: u32) {
    if let Some(tty) = tmux_client_tty(tmux_bin, socket, client_pid) {
        let mut command = std::process::Command::new(tmux_bin);
        add_socket_arg(&mut command, socket);
        let _ = command.args(["detach-client", "-t", &tty]).status();
    }
}

fn activate_tmux_client(tmux_bin: &str, socket: Option<&str>, session: &str, client_pid: u32) {
    for _ in 0..5 {
        if let Some(tty) = tmux_client_tty(tmux_bin, socket, client_pid) {
            let mut command = std::process::Command::new(tmux_bin);
            add_socket_arg(&mut command, socket);
            let result = command
                .args(["switch-client", "-c", &tty, "-t", session])
                .status();
            if result.is_ok_and(|status| status.success()) {
                return;
            }
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn set_latest_window_size(tmux_bin: &str, socket: Option<&str>, session: &str) {
    let mut command = std::process::Command::new(tmux_bin);
    add_socket_arg(&mut command, socket);
    let _ = command
        .args(["set-option", "-t", session, "window-size", "latest"])
        .status();
}

fn configure_managed_session(tmux_bin: &str, socket: Option<&str>, session: &str) {
    let mut history = std::process::Command::new(tmux_bin);
    add_socket_arg(&mut history, socket);
    let _ = history
        .args([
            "set-option",
            "-t",
            session,
            "history-limit",
            CONTROLWEB_HISTORY_LIMIT,
        ])
        .status();

    let mut mouse = std::process::Command::new(tmux_bin);
    add_socket_arg(&mut mouse, socket);
    let _ = mouse
        .args(["set-option", "-t", session, "mouse", "on"])
        .status();

    for table in ["copy-mode", "copy-mode-vi"] {
        let mut drag_end = std::process::Command::new(tmux_bin);
        add_socket_arg(&mut drag_end, socket);
        let _ = drag_end
            .args([
                "bind-key",
                "-T",
                table,
                "MouseDragEnd1Pane",
                "send-keys",
                "-X",
                "copy-selection-no-clear",
                "\\;",
                "send-keys",
                "-X",
                "stop-selection",
            ])
            .status();

        let mut mouse_down = std::process::Command::new(tmux_bin);
        add_socket_arg(&mut mouse_down, socket);
        let _ = mouse_down
            .args([
                "bind-key",
                "-T",
                table,
                "MouseDown1Pane",
                "if-shell",
                "-F",
                "#{selection_present}",
                "send-keys -X clear-selection",
                "send-keys -X cancel",
            ])
            .status();
    }
}

async fn write_capture_frames<W: AsyncWrite + Unpin>(
    writer: &mut W,
    captured: String,
) -> Result<()> {
    const CHUNK_SIZE: usize = 24 * 1024;
    let mut chunk = String::with_capacity(CHUNK_SIZE);
    for character in captured.chars() {
        chunk.push(character);
        if chunk.len() >= CHUNK_SIZE {
            write_frame(
                writer,
                &AttachOutput::Captured {
                    data: chunk,
                    done: false,
                },
            )
            .await?;
            chunk = String::with_capacity(CHUNK_SIZE);
        }
    }
    write_frame(
        writer,
        &AttachOutput::Captured {
            data: chunk,
            done: true,
        },
    )
    .await
}

fn capture_tmux_pane(
    tmux_bin: &str,
    socket: Option<&str>,
    session: &str,
    start: i32,
    end: Option<i32>,
) -> Result<String> {
    let mut command = std::process::Command::new(tmux_bin);
    add_socket_arg(&mut command, socket);
    let output = command
        .args([
            "capture-pane",
            "-p",
            "-e",
            "-S",
            &start.to_string(),
            "-E",
            &end.map_or_else(|| "-".to_owned(), |value| value.to_string()),
            "-t",
            session,
        ])
        .output()
        .context("capture tmux pane")?;
    if !output.status.success() {
        bail!(
            "tmux capture-pane failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn refresh_tmux_client(tmux_bin: &str, socket: Option<&str>, client_pid: u32) {
    let Some(tty) = tmux_client_tty(tmux_bin, socket, client_pid) else {
        return;
    };
    let mut command = std::process::Command::new(tmux_bin);
    add_socket_arg(&mut command, socket);
    let _ = command.args(["refresh-client", "-t", &tty]).status();
}

fn tmux_client_tty(tmux_bin: &str, socket: Option<&str>, client_pid: u32) -> Option<String> {
    let mut command = std::process::Command::new(tmux_bin);
    add_socket_arg(&mut command, socket);
    let output = command
        .args(["list-clients", "-F", "#{client_pid}\t#{client_tty}"])
        .output()
        .ok()?;
    let pid = client_pid.to_string();
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .find_map(|line| {
            let (line_pid, tty) = line.split_once('\t')?;
            (line_pid == pid).then(|| tty.to_owned())
        })
}

fn add_socket_arg(command: &mut std::process::Command, socket: Option<&str>) {
    if let Some(socket) = socket {
        command.args(["-L", socket]);
    }
}

fn default_shell() -> String {
    env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_owned())
}

fn default_open_locally_on_create() -> bool {
    true
}

impl SessionManager {
    async fn next_session_name(&self, name: Option<&str>, id: &str) -> Result<String> {
        let mut used = self
            .metadata
            .lock()
            .expect("session metadata mutex")
            .sessions
            .values()
            .map(|session| session.name.clone())
            .collect::<HashSet<_>>();
        for socket in [None, Some(self.control_socket.as_str())] {
            let output = self
                .run_tmux_on(socket, &["list-sessions", "-F", "#{session_name}"])
                .await?;
            if output.status.success() {
                used.extend(
                    String::from_utf8_lossy(&output.stdout)
                        .lines()
                        .filter(|line| !line.is_empty())
                        .map(str::to_owned),
                );
            }
        }
        let requested = name.map(str::trim).filter(|value| !value.is_empty());
        if requested.is_some_and(|value| value != "Terminal") {
            return normalized_name(requested.unwrap_or_default(), id);
        }
        for index in 1..=1000 {
            let candidate = if index == 1 {
                "Terminal".to_owned()
            } else {
                format!("Terminal {index}")
            };
            if !used.contains(&candidate) {
                return Ok(candidate);
            }
        }
        normalized_name("Terminal", id)
    }
}

fn reopened_name(terminal: &LocalTerminal) -> String {
    let base = if terminal.title.trim().is_empty() {
        terminal.command.trim()
    } else {
        terminal.title.trim()
    };
    let base = base.replace(['\r', '\n'], " ");
    let base = base.trim();
    let base = if base.is_empty() { "Terminal" } else { base };
    let suffix = " (new managed session)";
    let max_base = 80usize.saturating_sub(suffix.len());
    format!(
        "{}{}",
        base.chars().take(max_base).collect::<String>(),
        suffix
    )
}

fn resolve_shell(shell: &str) -> Result<String> {
    let name = Path::new(shell)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or(shell);
    if !matches!(name, "bash" | "fish" | "ksh" | "sh" | "tcsh" | "zsh") {
        bail!("local terminal shell is not supported: {shell}");
    }
    if Path::new(shell).is_file() {
        return Ok(shell.to_owned());
    }
    let path = env::var_os("PATH").unwrap_or_default();
    for directory in env::split_paths(&path) {
        let candidate = directory.join(name);
        if candidate.is_file() {
            return Ok(candidate.to_string_lossy().into_owned());
        }
    }
    bail!("local terminal shell executable was not found: {shell}")
}

fn validated_cwd(cwd: Option<String>) -> Result<String> {
    let path = cwd
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env::var("HOME").unwrap_or_else(|_| "/tmp".to_owned())));
    let canonical = std::fs::canonicalize(&path)
        .with_context(|| format!("invalid working directory {}", path.display()))?;
    if !canonical.is_dir() {
        bail!("working directory is not a directory");
    }
    Ok(canonical.to_string_lossy().into_owned())
}

fn normalized_name(value: &str, id: &str) -> Result<String> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(format!("Terminal {id}"));
    }
    if value.len() > 80
        || value
            .chars()
            .any(|character| character == '\n' || character == '\r')
    {
        bail!("session name must be 1-80 characters without newlines");
    }
    Ok(value.to_owned())
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 40
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn default_managed() -> bool {
    true
}

fn external_id(socket: Option<&str>, session: &str) -> String {
    let mut hash = 0xcbf29ce484222325_u64;
    for byte in socket.unwrap_or("default").as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash ^= 0xff;
    hash = hash.wrapping_mul(0x100000001b3);
    for byte in session.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("external-{hash:016x}")
}

fn random_id() -> String {
    Alphanumeric
        .sample_string(&mut rand::rng(), 10)
        .to_ascii_lowercase()
}

fn timestamp_to_rfc3339(value: &str) -> String {
    value
        .parse::<i64>()
        .ok()
        .and_then(|seconds| Local.timestamp_opt(seconds, 0).single())
        .map(|time| time.to_rfc3339())
        .unwrap_or_else(|| Utc::now().to_rfc3339())
}

fn is_no_sessions(output: &std::process::Output) -> bool {
    let stderr = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    stderr.contains("no server running")
}

fn graphical_environment() -> HashMap<String, String> {
    let mut environment: HashMap<_, _> = env::vars().collect();
    if let Ok(output) = std::process::Command::new("systemctl")
        .args(["--user", "show-environment"])
        .output()
    {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            if let Some((key, value)) = line.split_once('=')
                && matches!(
                    key,
                    "WAYLAND_DISPLAY"
                        | "XDG_RUNTIME_DIR"
                        | "DBUS_SESSION_BUS_ADDRESS"
                        | "XDG_CURRENT_DESKTOP"
                        | "XDG_SESSION_TYPE"
                        | "DISPLAY"
                        | "PATH"
                        | "TERMINAL"
                        | "WEBTERM_TERMINAL"
                )
            {
                environment.insert(key.to_owned(), value.to_owned());
            }
        }
    }
    environment
}

#[cfg(test)]
mod tests {
    use super::{external_id, normalized_name, valid_id};

    #[test]
    fn accepts_only_safe_ids() {
        assert!(valid_id("abc-123"));
        assert!(!valid_id("../secret"));
        assert!(!valid_id("../other"));
    }

    #[test]
    fn normalizes_blank_name() {
        assert_eq!(normalized_name("  ", "abc").expect("name"), "Terminal abc");
    }

    #[test]
    fn external_ids_are_stable_and_safe() {
        let first = external_id(None, "manual-work");
        assert_eq!(first, external_id(None, "manual-work"));
        assert!(valid_id(&first));
        assert_ne!(first, external_id(None, "other-work"));
        assert_ne!(first, external_id(Some("controlweb"), "manual-work"));
    }
}
