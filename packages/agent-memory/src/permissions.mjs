import { mkdirSync, chmodSync, lstatSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { MemoryError } from "./client.mjs";

let userSid;
function windowsUserSid() {
  if (!userSid) {
    const result = spawnSync(
      join(process.env.SystemRoot, "System32", "whoami.exe"),
      ["/user", "/fo", "csv", "/nh"],
      { encoding: "utf8", windowsHide: true },
    );
    userSid =
      result.status === 0
        ? result.stdout.match(/S-\d-\d+(?:-\d+)+/)?.[0]
        : undefined;
    if (!userSid) throw new MemoryError("UNAVAILABLE");
  }
  return userSid;
}

/** Only call for the companion's explicitly owned state/credential directories. */
export function ensurePrivateDirectory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (lstatSync(directory).isSymbolicLink())
    throw new MemoryError("UNAVAILABLE");
  if (process.platform !== "win32") {
    chmodSync(directory, 0o700);
    return;
  }
  const result = spawnSync(
    join(process.env.SystemRoot, "System32", "icacls.exe"),
    [directory, "/inheritance:r", "/grant:r", `*${windowsUserSid()}:(OI)(CI)F`],
    { encoding: "utf8", windowsHide: true },
  );
  if (result.status !== 0) throw new MemoryError("UNAVAILABLE");
}

/** Read-only credential check. Never repairs permissions or adopts another user's files. */
export function assertPrivateFile(path) {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink())
    throw new MemoryError("FORBIDDEN");
  if (process.platform !== "win32") {
    if ((info.mode & 0o077) !== 0 || info.uid !== process.getuid())
      throw new MemoryError("FORBIDDEN");
    return;
  }
  const sid = windowsUserSid();
  const script =
    "$acl = Get-Acl -LiteralPath $env:MEMORY_CREDENTIAL_PATH; $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value; $acl.Access | Where-Object { $_.AccessControlType -eq 'Allow' } | ForEach-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value }";
  const result = spawnSync(
    join(
      process.env.SystemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
      env: { ...process.env, MEMORY_CREDENTIAL_PATH: path },
    },
  );
  const identities = result.stdout?.trim().split(/\r?\n/);
  if (
    result.status !== 0 ||
    !identities?.length ||
    identities.some((identity) => identity !== sid)
  )
    throw new MemoryError("FORBIDDEN");
}
