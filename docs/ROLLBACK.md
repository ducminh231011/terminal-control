# Rollback

Baseline repository state at preflight: the directory was not a Git repository, so there is no baseline SHA. The implementation initializes Git and creates one final commit only.

## Stop temporarily

```bash
make stop
```

This stops only the Compose project and the project user service if it is active. It does not kill tmux sessions. The host agent may be stopped independently with `systemctl --user stop controlweb-agent.service`.

## Disable remote exposure

First inspect the current configuration:

```bash
tailscale serve status
```

Run `make disable-remote` only after `make enable-remote` recorded the baseline. The script refuses to remove a route that was already present in that baseline, removes only `/terminal/`, does not run `tailscale serve reset`, and does not restart Tailscale.

## Remove Docker components

```bash
docker compose --project-name controlweb --env-file .env down
```

This removes only the Controlweb container and its project network. No volumes are required by the MVP. Do not use `docker system prune`.

## Remove host integration

```bash
systemctl --user disable --now controlweb-agent.service
rm -f "$HOME/.config/systemd/user/controlweb-agent.service"
systemctl --user daemon-reload
rm -f "$HOME/.local/bin/controlweb-agent"
```

Remove only `$HOME/.local/state/controlweb` and `$HOME/.local/share/controlweb` if their contents are no longer needed. The source checkout and `.env` are independent.

If the distribution does not provide `tmux`, the setup uses a project-local build at `.local/bin/tmux`; remove `.local/` only after stopping the application if that binary is no longer needed.

## Preserve terminal sessions

Stopping the web container or host agent leaves existing `webterm-*` tmux sessions alive. They can be attached manually with `tmux attach-session -t webterm-<id>`. Terminate sessions individually through the UI or with the agent; never use `tmux kill-server`.

## Git rollback

Because the preflight directory had no Git baseline, the safe source rollback is to copy the files you want to retain elsewhere and remove the checkout manually, or use a new clean checkout if one is created later. Do not use `git reset --hard` or `git clean -fd` as a normal rollback procedure.
