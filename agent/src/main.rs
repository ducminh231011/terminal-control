mod compositor;
mod inventory;
mod protocol;
mod sessions;

use anyhow::{Context, Result, bail};
use protocol::{MAX_AGENT_FRAME_BYTES, Request, Response};
use sessions::{SessionManager, TerminalPreferences, error_code};
use std::env;
use std::os::unix::fs::FileTypeExt;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};

#[derive(Clone)]
struct Config {
    runtime_dir: PathBuf,
    state_dir: PathBuf,
    socket_path: PathBuf,
    tmux_bin: String,
    tmux_socket: String,
}

impl Config {
    fn from_env() -> Result<Self> {
        let runtime_dir = path_from_env("WEBTERM_RUNTIME_DIR", ".runtime")?;
        let state_dir = path_from_env("WEBTERM_STATE_DIR", ".local/state")?;
        let socket_path = env::var_os("WEBTERM_SOCKET_PATH")
            .map(PathBuf::from)
            .unwrap_or_else(|| runtime_dir.join("agent.sock"));
        let tmux_bin = env::var("WEBTERM_TMUX_BIN").unwrap_or_else(|_| "tmux".to_owned());
        let tmux_socket =
            env::var("WEBTERM_TMUX_SOCKET").unwrap_or_else(|_| "controlweb".to_owned());
        Ok(Self {
            runtime_dir,
            state_dir,
            socket_path,
            tmux_bin,
            tmux_socket,
        })
    }
}

fn path_from_env(name: &str, default: &str) -> Result<PathBuf> {
    let path = env::var_os(name)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(default));
    if path.is_absolute() {
        Ok(path)
    } else {
        Ok(env::current_dir()?.join(path))
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let config = Config::from_env()?;
    let arguments: Vec<_> = env::args().skip(1).collect();
    if arguments
        .first()
        .is_some_and(|argument| argument == "--launch-terminal")
    {
        return launch_terminal_client(&config, &arguments[1..]).await;
    }
    tokio::fs::create_dir_all(&config.runtime_dir).await?;
    tokio::fs::create_dir_all(&config.state_dir).await?;
    enforce_runtime_directory(&config.runtime_dir)?;
    if config.socket_path.exists() {
        if std::os::unix::net::UnixStream::connect(&config.socket_path).is_ok() {
            bail!(
                "host agent socket is already active: {}",
                config.socket_path.display()
            );
        }
        let socket_metadata = std::fs::symlink_metadata(&config.socket_path)?;
        if !socket_metadata.file_type().is_socket() {
            bail!(
                "refusing to replace non-socket path {}",
                config.socket_path.display()
            );
        }
        std::fs::remove_file(&config.socket_path)?;
    }
    let listener = UnixListener::bind(&config.socket_path)
        .with_context(|| format!("bind agent socket {}", config.socket_path.display()))?;
    set_socket_permissions(&config.socket_path)?;
    let manager =
        Arc::new(SessionManager::new(config.state_dir, config.tmux_bin, config.tmux_socket).await?);

    loop {
        let (stream, _) = listener.accept().await?;
        let manager = Arc::clone(&manager);
        tokio::spawn(async move {
            if let Err(error) = handle_connection(stream, manager).await {
                eprintln!("controlweb agent connection error: {error:#}");
            }
        });
    }
}

fn set_socket_permissions(path: &PathBuf) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(())
}

fn enforce_runtime_directory(path: &PathBuf) -> Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let metadata = std::fs::metadata(path)?;
    if !metadata.is_dir() || metadata.uid() != unsafe { libc::geteuid() } {
        bail!(
            "runtime directory must be an owned directory: {}",
            path.display()
        );
    }
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
    Ok(())
}

async fn handle_connection(stream: UnixStream, manager: Arc<SessionManager>) -> Result<()> {
    let (reader, mut writer) = stream.into_split();
    let mut reader = BufReader::new(reader);
    let mut line = String::new();
    if reader.read_line(&mut line).await? == 0 {
        return Ok(());
    }
    if line.len() > MAX_AGENT_FRAME_BYTES {
        bail!("agent frame exceeds {} bytes", MAX_AGENT_FRAME_BYTES);
    }
    let request: Request = serde_json::from_str(&line).context("decode agent request")?;
    if let Request::Attach { id, cols, rows } = request {
        if let Err(error) = manager
            .attach(&mut reader, &mut writer, &id, cols, rows)
            .await
        {
            let response = response_for_error(error);
            writer
                .write_all(serde_json::to_string(&response)?.as_bytes())
                .await?;
            writer.write_all(b"\n").await?;
        }
        return Ok(());
    }

    let response = match request {
        Request::List => response_for_result(manager.list().await),
        Request::ListLocalTerminals => response_for_result(manager.list_local_terminals().await),
        Request::FocusLocalTerminal { id } => {
            response_for_result(manager.focus_local_terminal(&id).await)
        }
        Request::ReopenLocalTerminal { id } => {
            response_for_result(manager.reopen_local_terminal(&id).await)
        }
        Request::LaunchTerminal { cwd, name } => {
            response_for_result(manager.launch_terminal(name, cwd).await)
        }
        Request::GetPreferences => response_for_result(manager.preferences().await),
        Request::SetPreferences {
            open_locally_on_create,
        } => response_for_result(
            manager
                .set_preferences(TerminalPreferences {
                    open_locally_on_create,
                })
                .await,
        ),
        Request::Create { name, cwd } => response_for_result(manager.create(name, cwd).await),
        Request::Rename { id, name } => response_for_result(manager.rename(&id, name).await),
        Request::Kill { id } => response_for_result(manager.kill(&id).await),
        Request::OpenLocal { id } => response_for_result(manager.open_local(&id).await),
        Request::Import { id } => response_for_result(manager.import(&id).await),
        Request::Attach { .. } => unreachable!(),
    };
    writer
        .write_all(serde_json::to_string(&response)?.as_bytes())
        .await?;
    writer.write_all(b"\n").await?;
    writer.shutdown().await?;
    Ok(())
}

fn response_for_result<T: serde::Serialize>(result: Result<T>) -> Response {
    match result {
        Ok(value) => Response::ok(value),
        Err(error) => response_for_error(error),
    }
}

fn response_for_error(error: anyhow::Error) -> Response {
    Response::error_with_code(error.to_string(), error_code(&error))
}

async fn launch_terminal_client(config: &Config, arguments: &[String]) -> Result<()> {
    let cwd = argument_value(arguments, "--cwd");
    let name = argument_value(arguments, "--name");
    let request = Request::LaunchTerminal { cwd, name };
    let mut stream = UnixStream::connect(&config.socket_path)
        .await
        .with_context(|| format!("connect host agent socket {}", config.socket_path.display()))?;
    stream
        .write_all(format!("{}\n", serde_json::to_string(&request)?).as_bytes())
        .await?;
    let mut response_line = String::new();
    BufReader::new(&mut stream)
        .read_line(&mut response_line)
        .await?;
    let response: Response =
        serde_json::from_str(&response_line).context("decode agent response")?;
    if response.ok {
        return Ok(());
    }
    bail!(
        response
            .error
            .unwrap_or_else(|| "host agent request failed".to_owned())
    );
}

fn argument_value(arguments: &[String], name: &str) -> Option<String> {
    arguments
        .windows(2)
        .find(|pair| pair[0] == name)
        .map(|pair| pair[1].clone())
}
