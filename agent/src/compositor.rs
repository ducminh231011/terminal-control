use anyhow::{Context, Result, anyhow};
use std::collections::HashMap;
use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

// tmux normalizes Kitty's modified Backspace, so send Fish's existing word-delete sequence first.
const KITTY_CTRL_BACKSPACE_OVERRIDE: &str = "map=ctrl+backspace send_text all \\e\\x7f";

#[derive(Debug, Clone, Copy)]
pub enum CompositorAdapter {
    Niri,
    Hyprland,
    GenericWayland,
}

impl CompositorAdapter {
    pub fn detect(environment: &HashMap<String, String>) -> Self {
        let desktop = environment
            .get("XDG_CURRENT_DESKTOP")
            .or_else(|| environment.get("XDG_SESSION_DESKTOP"))
            .map(|value| value.to_ascii_lowercase())
            .unwrap_or_default();
        if desktop.contains("niri") {
            Self::Niri
        } else if desktop.contains("hypr") {
            Self::Hyprland
        } else {
            Self::GenericWayland
        }
    }

    pub fn launch_terminal(
        &self,
        session: &str,
        cwd: &Path,
        environment: &HashMap<String, String>,
        tmux_bin: &str,
        tmux_socket: Option<&str>,
    ) -> Result<()> {
        let terminal = detect_terminal(environment)?;
        let (program, args) = terminal_command(&terminal, session, tmux_bin, tmux_socket);
        let mut command = Command::new(program);
        command.args(args).current_dir(cwd).envs(environment);
        command
            .spawn()
            .with_context(|| format!("launch {terminal} for {session} under {:?}", self))?;
        Ok(())
    }

    pub fn focus_window(
        &self,
        window_id: u64,
        environment: &HashMap<String, String>,
    ) -> Result<()> {
        if !matches!(self, Self::Niri) {
            return Err(anyhow!(
                "focusing local windows is only supported under Niri"
            ));
        }
        let status = Command::new("niri")
            .args([
                "msg",
                "action",
                "focus-window",
                "--id",
                &window_id.to_string(),
            ])
            .envs(environment)
            .status()
            .context("run niri focus-window")?;
        if !status.success() {
            return Err(anyhow!("Niri could not focus window {window_id}"));
        }
        Ok(())
    }
}

fn detect_terminal(environment: &HashMap<String, String>) -> Result<String> {
    let configured = environment
        .get("WEBTERM_TERMINAL")
        .or_else(|| environment.get("TERMINAL"));
    let candidates = configured.into_iter().cloned().chain([
        "kitty".to_owned(),
        "alacritty".to_owned(),
        "foot".to_owned(),
        "wezterm".to_owned(),
        "gnome-terminal".to_owned(),
        "konsole".to_owned(),
        "xfce4-terminal".to_owned(),
        "xterm".to_owned(),
    ]);
    for candidate in candidates {
        let command = if Path::new(&candidate).is_absolute() {
            Some(PathBuf::from(&candidate))
        } else {
            which(&candidate, environment.get("PATH").map(String::as_str))
        };
        if let Some(path) = command {
            return Ok(path.to_string_lossy().into_owned());
        }
    }
    Err(anyhow!("no supported terminal emulator was found"))
}

fn which(command: &str, path_override: Option<&str>) -> Option<PathBuf> {
    let path = path_override
        .map(Into::into)
        .or_else(|| env::var_os("PATH"))?;
    for directory in env::split_paths(&path) {
        let candidate = directory.join(command);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn terminal_command(
    path: &str,
    session: &str,
    tmux_bin: &str,
    tmux_socket: Option<&str>,
) -> (String, Vec<String>) {
    let name = Path::new(path)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or(path);
    let tmux_args = || {
        let mut args = vec![tmux_bin.to_owned()];
        if let Some(socket) = tmux_socket {
            args.extend(["-L".to_owned(), socket.to_owned()]);
        }
        args.extend([
            "attach-session".to_owned(),
            "-t".to_owned(),
            session.to_owned(),
        ]);
        args
    };
    match name {
        "kitty" => {
            let mut args = vec![
                "-o".to_owned(),
                KITTY_CTRL_BACKSPACE_OVERRIDE.to_owned(),
                "--".to_owned(),
            ];
            args.extend(tmux_args());
            (path.to_owned(), args)
        }
        "alacritty" => {
            let mut args = vec!["-e".to_owned()];
            args.extend(tmux_args());
            (path.to_owned(), args)
        }
        "wezterm" => {
            let mut args = vec!["start".to_owned(), "--".to_owned()];
            args.extend(tmux_args());
            (path.to_owned(), args)
        }
        "gnome-terminal" => {
            let mut args = vec!["--".to_owned()];
            args.extend(tmux_args());
            (path.to_owned(), args)
        }
        "konsole" => {
            let mut args = vec!["-e".to_owned()];
            args.extend(tmux_args());
            (path.to_owned(), args)
        }
        "xterm" => {
            let mut args = vec!["-e".to_owned()];
            args.extend(tmux_args());
            (path.to_owned(), args)
        }
        _ => (path.to_owned(), tmux_args()),
    }
}

#[cfg(test)]
mod tests {
    use super::terminal_command;

    #[test]
    fn kitty_launcher_maps_ctrl_backspace_before_tmux() {
        let (program, args) = terminal_command(
            "/usr/bin/kitty",
            "webterm-test",
            "/usr/bin/tmux",
            Some("controlweb"),
        );

        assert_eq!(program, "/usr/bin/kitty");
        assert_eq!(
            args,
            vec![
                "-o",
                "map=ctrl+backspace send_text all \\e\\x7f",
                "--",
                "/usr/bin/tmux",
                "-L",
                "controlweb",
                "attach-session",
                "-t",
                "webterm-test",
            ],
        );
    }
}
