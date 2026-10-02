mod compositor;
mod protocol;
mod sessions;

use anyhow::{Context, Result, bail};
use protocol::{MAX_AGENT_FRAME_BYTES, Request, Response};
use sessions::SessionManager;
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
}

impl Config {
    fn from_env() -> Result<Self> {
        let runtime_dir = path_from_env("WEBTERM_RUNTIME_DIR", ".runtime")?;
        let state_dir = path_from_env("WEBTERM_STATE_DIR", ".local/state")?;
        let socket_path = env::var_os("WEBTERM_SOCKET_PATH")
            .map(PathBuf::from)
            .unwrap_or_else(|| runtime_dir.join("agent.sock"));
        let tmux_bin = env::var("WEBTERM_TMUX_BIN").unwrap_or_else(|_| "tmux".to_owned());
        Ok(Self {
            runtime_dir,
            state_dir,
            socket_path,
            tmux_bin,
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
    let manager = Arc::new(SessionManager::new(config.state_dir, config.tmux_bin).await?);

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
            let response = Response::error(error.to_string());
            writer
                .write_all(serde_json::to_string(&response)?.as_bytes())
                .await?;
            writer.write_all(b"\n").await?;
        }
        return Ok(());
    }

    let response = match request {
        Request::List => match manager.list().await {
            Ok(value) => Response::ok(value),
            Err(error) => Response::error(error.to_string()),
        },
        Request::Create { name, cwd } => match manager.create(name, cwd).await {
            Ok(value) => Response::ok(value),
            Err(error) => Response::error(error.to_string()),
        },
        Request::Rename { id, name } => match manager.rename(&id, name).await {
            Ok(value) => Response::ok(value),
            Err(error) => Response::error(error.to_string()),
        },
        Request::Kill { id } => match manager.kill(&id).await {
            Ok(value) => Response::ok(value),
            Err(error) => Response::error(error.to_string()),
        },
        Request::OpenLocal { id } => match manager.open_local(&id).await {
            Ok(value) => Response::ok(value),
            Err(error) => Response::error(error.to_string()),
        },
        Request::Import { id } => match manager.import(&id).await {
            Ok(value) => Response::ok(value),
            Err(error) => Response::error(error.to_string()),
        },
        Request::Attach { .. } => unreachable!(),
    };
    writer
        .write_all(serde_json::to_string(&response)?.as_bytes())
        .await?;
    writer.write_all(b"\n").await?;
    writer.shutdown().await?;
    Ok(())
}
