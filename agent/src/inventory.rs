use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Serialize)]
pub struct LocalTerminal {
    pub id: String,
    pub tty: String,
    pub title: String,
    pub app_id: String,
    pub emulator: String,
    pub command: String,
    pub shell: String,
    pub cwd: String,
    pub pid: u32,
    pub foreground_pid: u32,
    pub window_id: Option<u64>,
    pub workspace_id: Option<u64>,
    pub focused: bool,
    pub attachable: bool,
}

pub fn find(id: &str, tmux_bin: &str, control_socket: &str) -> Result<LocalTerminal> {
    discover(tmux_bin, control_socket)?
        .into_iter()
        .find(|terminal| terminal.id == id)
        .ok_or_else(|| anyhow::anyhow!("local terminal is no longer available"))
}

#[derive(Debug, Clone)]
struct ProcessInfo {
    pid: u32,
    ppid: u32,
    pgrp: i32,
    tpgid: i32,
    tty: String,
    command: String,
    cwd: String,
}

#[derive(Debug, Clone, Deserialize)]
struct NiriWindow {
    id: u64,
    title: String,
    app_id: String,
    pid: Option<u32>,
    workspace_id: Option<u64>,
    is_focused: bool,
}

pub fn discover(tmux_bin: &str, control_socket: &str) -> Result<Vec<LocalTerminal>> {
    let processes = scan_processes();
    let tmux_ttys = tmux_ttys(tmux_bin, control_socket);
    let windows = niri_windows();
    let process_by_pid: HashMap<u32, ProcessInfo> = processes
        .iter()
        .cloned()
        .map(|process| (process.pid, process))
        .collect();
    let mut grouped: HashMap<String, Vec<ProcessInfo>> = HashMap::new();
    for process in processes {
        if !tmux_ttys.contains(&process.tty) {
            grouped
                .entry(process.tty.clone())
                .or_default()
                .push(process);
        }
    }

    let mut terminals = grouped
        .into_iter()
        .filter_map(|(tty, group)| {
            let foreground = foreground_process(&group)?;
            let window = windows
                .iter()
                .filter(|window| {
                    window.pid.is_some_and(|pid| {
                        group
                            .iter()
                            .any(|process| is_descendant(process.pid, pid, &process_by_pid))
                    })
                })
                .max_by_key(|window| window.is_focused);
            let shell = group
                .iter()
                .filter(|process| is_shell(&process.command))
                .max_by_key(|process| process_depth(process.pid, &process_by_pid))
                .map(|process| command_name(&process.command))
                .unwrap_or_else(|| command_name(&foreground.command));
            let emulator = window
                .map(|item| friendly_emulator(&item.app_id))
                .unwrap_or_else(|| "Terminal".to_owned());
            let title = window
                .map(|item| item.title.clone())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| command_name(&foreground.command));
            let app_id = window.map(|item| item.app_id.clone()).unwrap_or_default();
            let id = format!(
                "local-{}",
                tty.trim_start_matches("/dev/").replace('/', "-")
            );
            Some(LocalTerminal {
                id,
                tty,
                title,
                app_id,
                emulator,
                command: command_name(&foreground.command),
                shell,
                cwd: foreground.cwd.clone(),
                pid: foreground.pid,
                foreground_pid: foreground.pid,
                window_id: window.map(|item| item.id),
                workspace_id: window.and_then(|item| item.workspace_id),
                focused: window.is_some_and(|item| item.is_focused),
                attachable: false,
            })
        })
        .collect::<Vec<_>>();
    terminals.sort_by(|left, right| left.tty.cmp(&right.tty));
    Ok(terminals)
}

fn scan_processes() -> Vec<ProcessInfo> {
    let uid = unsafe { libc::geteuid() };
    let Ok(entries) = fs::read_dir("/proc") else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let pid = entry.file_name().to_str()?.parse::<u32>().ok()?;
            let path = entry.path();
            if !belongs_to_user(&path, uid) {
                return None;
            }
            let (ppid, pgrp, tpgid) = parse_stat(&path.join("stat"))?;
            let tty = process_tty(&path)?;
            let command = fs::read_to_string(path.join("cmdline"))
                .ok()
                .map(|value| value.replace('\0', " ").trim().to_owned())
                .filter(|value| !value.is_empty())
                .or_else(|| {
                    fs::read_to_string(path.join("comm"))
                        .ok()
                        .map(|value| value.trim().to_owned())
                })?;
            let cwd = fs::read_link(path.join("cwd"))
                .ok()
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_default();
            Some(ProcessInfo {
                pid,
                ppid,
                pgrp,
                tpgid,
                tty,
                command,
                cwd,
            })
        })
        .collect()
}

fn belongs_to_user(path: &Path, uid: u32) -> bool {
    fs::read_to_string(path.join("status"))
        .ok()
        .and_then(|status| {
            status.lines().find_map(|line| {
                line.strip_prefix("Uid:")?
                    .split_whitespace()
                    .next()?
                    .parse::<u32>()
                    .ok()
            })
        })
        == Some(uid)
}

fn parse_stat(path: &Path) -> Option<(u32, i32, i32)> {
    let stat = fs::read_to_string(path).ok()?;
    let fields: Vec<_> = stat.rsplit_once(") ")?.1.split_whitespace().collect();
    Some((
        fields.get(1)?.parse().ok()?,
        fields.get(2)?.parse().ok()?,
        fields.get(5)?.parse().ok()?,
    ))
}

fn process_tty(path: &Path) -> Option<String> {
    for descriptor in ["0", "1", "2"] {
        let Ok(target) = fs::read_link(path.join("fd").join(descriptor)) else {
            continue;
        };
        let target = target.to_string_lossy();
        if target.starts_with("/dev/pts/") && target != "/dev/pts/ptmx" {
            return Some(target.into_owned());
        }
    }
    None
}

fn tmux_ttys(tmux_bin: &str, control_socket: &str) -> HashSet<String> {
    let mut result = HashSet::new();
    for socket in [None, Some(control_socket)] {
        for args in [
            vec!["list-clients", "-F", "#{client_tty}"],
            vec!["list-panes", "-a", "-F", "#{pane_tty}"],
        ] {
            let mut command = Command::new(tmux_bin);
            if let Some(socket) = socket {
                command.args(["-L", socket]);
            }
            if let Ok(output) = command.args(args).output() {
                result.extend(
                    String::from_utf8_lossy(&output.stdout)
                        .lines()
                        .map(str::to_owned),
                );
            }
        }
    }
    result
}

fn niri_windows() -> Vec<NiriWindow> {
    let Ok(output) = Command::new("niri").args(["msg", "-j", "windows"]).output() else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    serde_json::from_slice(&output.stdout).unwrap_or_default()
}

fn foreground_process(group: &[ProcessInfo]) -> Option<&ProcessInfo> {
    let foreground_group = group
        .iter()
        .find(|process| process.tpgid > 0)
        .map(|process| process.tpgid);
    group
        .iter()
        .filter(|process| foreground_group.is_none_or(|pgrp| process.pgrp == pgrp))
        .max_by_key(|process| process.pid)
}

fn is_descendant(pid: u32, ancestor: u32, processes: &HashMap<u32, ProcessInfo>) -> bool {
    let mut current = Some(pid);
    let mut visited = HashSet::new();
    while let Some(value) = current {
        if value == ancestor {
            return true;
        }
        if !visited.insert(value) {
            return false;
        }
        current = processes.get(&value).map(|process| process.ppid);
    }
    false
}

fn process_depth(pid: u32, processes: &HashMap<u32, ProcessInfo>) -> usize {
    let mut current = Some(pid);
    let mut depth = 0;
    let mut visited = HashSet::new();
    while let Some(value) = current {
        if !visited.insert(value) {
            break;
        }
        current = processes.get(&value).map(|process| process.ppid);
        depth += 1;
    }
    depth
}

fn command_name(command: &str) -> String {
    command
        .split_whitespace()
        .next()
        .and_then(|value| Path::new(value).file_name())
        .and_then(|value| value.to_str())
        .unwrap_or(command)
        .to_owned()
}

fn is_shell(command: &str) -> bool {
    matches!(
        command_name(command).as_str(),
        "bash" | "fish" | "ksh" | "sh" | "tcsh" | "zsh"
    )
}

fn friendly_emulator(app_id: &str) -> String {
    match app_id.to_ascii_lowercase().as_str() {
        "kitty" => "Kitty".to_owned(),
        "foot" => "Foot".to_owned(),
        value if value.contains("wezterm") => "WezTerm".to_owned(),
        value if value.contains("alacritty") => "Alacritty".to_owned(),
        _ if app_id.is_empty() => "Terminal".to_owned(),
        _ => app_id.to_owned(),
    }
}
