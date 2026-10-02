# Activation Runbook

The following steps are intentionally separate from build and localhost development.

1. Run `make setup` and verify `.env` contains a generated token and the intended localhost port.
2. Run `make build`.
3. Run `make doctor` and confirm the graphical session is Niri/Wayland, the runtime directory is owned by the normal user, and the socket is absent before the agent starts.
4. Run `make install-agent`. This copies only the project binary and installs a project-owned systemd user unit without changing unrelated units.
5. Run `make start`. This starts only the Compose project named `controlweb`.
6. Verify `http://127.0.0.1:45217` or the port in `.env`, authenticate, create a test terminal, and use `Open locally`.
7. Re-read the live Tailscale Serve configuration. Do not proceed if it differs unexpectedly from the recorded preflight state.
8. Only after that, run `make enable-remote`. The script adds one path to the existing Serve configuration without resetting it. If the route is risky or the live configuration cannot be safely preserved, leave it disabled and report `FINAL_ACTIVATION_PENDING_TAILSCALE`.

The scripts never restart `tailscaled`, the Docker daemon, Niri, or unrelated services.

