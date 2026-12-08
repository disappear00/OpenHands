# Automatic deployment for the OpenHands fork

GitHub Actions tests changes, builds the existing Canvas container on merges to
`main`, and publishes a commit-tagged image to the fork's GHCR. The CentOS 7
server runs Docker Compose v2.27.1 and only pulls and starts the image. CI never
uses the upstream release credentials.

Actions uses SSH with a pinned host key. Compared with a server-side polling
job, SSH reports the deployment result in the same workflow. The service binds
to server loopback and is reached through an SSH tunnel. A named volume holds
Canvas state across updates. An unsuccessful health check restores the previous
deployment when available; on a first failure it stops the candidate. Image
rollback does not undo changes to persistent data.
