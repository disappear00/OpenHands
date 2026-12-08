# Deploy the `disappear00/OpenHands` fork with GitHub Actions

This workflow runs checks for pull requests and `main`, publishes a SHA-tagged
image to `ghcr.io/disappear00/agent-canvas` after `main` passes, and deploys its
digest to the server when deployment is enabled. It builds `linux/amd64` on
GitHub, so confirm that `uname -m` on the server prints `x86_64`.

## First-time setup

1. On the server, check that your deploy user can run `docker info` and
   `docker compose version` without `sudo`, that `flock` and `curl` are
   installed, and that the SSH port is reachable by GitHub-hosted runners.
   The server needs HTTPS access to `api.github.com` and GHCR. Keep port `8000` closed in
   the cloud firewall. For Docker 26, also block forwarded traffic to the
   deployment's dedicated bridge; older Docker releases can forward published
   loopback ports from the same Layer 2 network. Apply this rule after Docker
   starts and before the first deployment, and persist it using the host's
   firewall configuration:

   ```sh
   sudo iptables -C DOCKER-USER -o br-ohcanvas -p tcp --dport 8000 -j DROP || \
     sudo iptables -I DOCKER-USER -o br-ohcanvas -p tcp --dport 8000 -j DROP
   ```

   Verify after restarting Docker that `iptables -C` succeeds, direct access
   from a peer is blocked, and the SSH tunnel still works.
2. Generate a dedicated SSH key pair for Actions. Install only its public key
   in the deploy user's `~/.ssh/authorized_keys`. Separately, obtain the
   server's SSH host public key from its trusted console. The `known_hosts`
   entry is `HOST KEY_TYPE PUBLIC_KEY` on port 22, or
   `[HOST]:PORT KEY_TYPE PUBLIC_KEY` for a custom port. Use the host key, not the
   deploy key, for this entry.
3. Under the fork's **Settings → Environments**, create `production`. Restrict
   deployments to `main` if your repository plan supports that setting. Add:

   | Location | Name | Value |
   | --- | --- | --- |
   | Environment variable | `CANVAS_SSH_HOST` | Server IP or DNS name |
   | Environment variable | `CANVAS_SSH_USER` | Server deploy account, e.g. `user01` |
   | Environment variable | `CANVAS_SSH_PORT` | Only needed when different from `22` |
   | Environment secret | `CANVAS_SSH_PRIVATE_KEY` | Dedicated deploy private key for noninteractive use |
   | Environment secret | `CANVAS_SSH_KNOWN_HOSTS` | Verified server host-key entry |

4. Enable Actions on the fork. Disable the inherited **Docker** and **release**
   workflows in the fork's Actions settings if they are active: those are the
   upstream pipelines and refer to upstream infrastructure. The fork workflow
   has its own package permissions and needs no upstream release secrets.
5. Push the changes to `main` through your normal review process. The first
   green run can publish the package with deployment still disabled. Confirm
   the server's deploy user can pull the package: for a public package no login
   is necessary; for a private package run `docker login ghcr.io` on the server
   as that user with a GitHub credential allowed to read the package.
6. Under **Settings → Secrets and variables → Actions → Variables**, set the
   **repository** variable `CANVAS_DEPLOY_ENABLED` to `true`. Run **Fork CI and
   Compose deployment** from the Actions tab using `main` for the first deploy.
   Subsequent pushes to `main` deploy automatically after checks and publishing.
   The first pull can take much longer than subsequent updates on a slow link.

## Access and state

Open a tunnel from your computer (add `-p PORT` if SSH uses a custom port):

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18080:127.0.0.1:8000 USER@HOST
```

Then open `http://127.0.0.1:18080/canvas/`. Enter the Canvas session API key
if prompted. To view the generated key directly on the trusted server:

```sh
cd ~/openhands-canvas/current
CANVAS_IMAGE=$(cat image) docker compose -p openhands-canvas -f compose.yml \
  exec canvas cat /home/openhands/.openhands/agent-canvas/api-key.txt
```

The server stores the current deployment under `~/openhands-canvas/current`
and persists application state in the `openhands-canvas_canvas-state` Docker
volume. A pull failure leaves the running service alone. If the candidate
doesn't pass the Agent Server and Canvas health checks, the previous image and
Compose configuration are restored if available. If an interruption prevents
recovery, the next run reconciles the pending release before attempting another
update. The server checks `main` under the deployment lock, so an older build
cannot overwrite a newer deployment. Rollback does not undo any data changes
the new container made in the volume.
