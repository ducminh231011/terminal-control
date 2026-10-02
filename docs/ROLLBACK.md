# Rollback

These steps remove only ControlWeb integration. They do not reset Tailscale Serve, stop unrelated containers, kill unrelated tmux sessions, or alter the existing root route.

## Stop temporarily

```bash
cd /mnt/e/Project/controlweb
docker compose --project-name controlweb --env-file .env down
systemctl --user disable --now controlweb-agent.service
```

The web stack and user agent stop independently. Existing tmux sessions remain alive.

## Disable remote exposure

First inspect the current configuration:

```bash
tailscale serve status
```

Run `make disable-remote` only after `make enable-remote` recorded the baseline. The script refuses to remove a route that already existed in that baseline, removes only `/terminal/`, does not run `tailscale serve reset`, and does not restart `tailscaled`.

## Remove Docker components

The `docker compose ... down` command above removes only the ControlWeb container and project network. No volumes are required. Do not use `docker system prune`.

## Remove host integration

```bash
./scripts/uninstall-agent
```

This removes only the ControlWeb user unit, binary, and `controlweb-terminal` launcher. Remove only the private `.runtime/auth-token` and `.local/state/sessions.json` files if their contents are no longer needed. The source checkout and `.env` are independent; preserve both if reinstalling.

## Restore the Niri terminal shortcut

The ControlWeb activation changes only `Mod+Return` in the included keybind file:

```kdl
Mod+Return hotkey-overlay-title="Open Terminal: Kitty" { spawn "kitty"; }
```

The pre-change copy is saved as `$HOME/.config/niri/cfg/keybinds.kdl.controlweb-before`. To restore the previous shortcut, replace the active file from that backup and reload the current configuration:

```bash
cp "$HOME/.config/niri/cfg/keybinds.kdl.controlweb-before" "$HOME/.config/niri/cfg/keybinds.kdl"
niri msg action load-config-file
```

If the backup is unavailable, restore the exact `Mod+Return` line above, then run the same reload command. Existing tmux sessions are not affected by either rollback step.

If the distribution does not provide `tmux`, the setup uses a project-local build at `.local/bin/tmux`; remove `.local/` only after stopping the application if that binary is no longer needed.

## Preserve terminal sessions

Stopping the web container or host agent leaves existing tmux sessions alive, including externally-created sessions. The installed user unit deliberately leaves tmux children outside the agent process restart boundary. They can be attached manually with `tmux attach-session -t <session-name>`. Terminate sessions individually through the UI or with tmux; never use `tmux kill-server`.

## Preserve unrelated services

Do not stop `tailscaled`, do not run `tailscale down`, do not stop unrelated Docker containers, and do not remove unrelated Serve handlers. The existing `/` route and every other Tailscale service remain untouched.
