# Activation Runbook

The following steps are intentionally separate from build and localhost development.

1. Run `make setup` and verify `.env` contains the private application credential and intended localhost port.
2. Run `make build`.
3. Run `make doctor` and confirm the graphical session is Niri/Wayland, the runtime directory is owned by the normal user, and the socket is absent before the agent starts.
4. Run `make install-agent`. This copies only the project binary and installs a project-owned systemd user unit without changing unrelated units.
   It also installs `$HOME/.local/bin/controlweb-terminal`, which creates a persistent tmux-backed terminal from the caller's cwd.
5. Run `make start`. This starts only the Compose project named `controlweb`; the web container may become healthy before the user agent socket exists.
6. Verify `http://127.0.0.1:45217` or the port in `.env`, authenticate, create a test terminal, and use `Open locally`.
   On this Niri installation, `Mod+Return` is configured to run `controlweb-terminal`; Kitty remains the emulator and the new session is immediately attachable from ControlWeb.
7. Re-read the live Tailscale Serve configuration. Do not proceed if it differs unexpectedly from the recorded preflight state.
8. Only after that, run `make enable-remote`. The script adds only `/terminal/` to the existing Serve configuration without resetting it. If operator permissions are required, run the exact command printed by the script with `sudo`; if that cannot be completed, leave the route disabled and report `FINAL_ACTIVATION_PENDING_TAILSCALE`.

The scripts never restart `tailscaled`, the Docker daemon, Niri, or unrelated services.
