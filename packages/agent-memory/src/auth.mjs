import {
  randomBytes,
  randomUUID,
  createHash,
  timingSafeEqual,
} from "node:crypto";
import {
  existsSync,
  readFileSync,
  openSync,
  writeFileSync,
  closeSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { ensurePrivateDirectory } from "./permissions.mjs";
import { MemoryError } from "./client.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const id = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 512;

function atomicFile(path, content) {
  const temp = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeFileSync(fd, content);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temp, path);
  } catch {
    unlinkSync(temp);
    throw new MemoryError("UNAVAILABLE");
  }
}

export function createMemoryAuth({ credentialDir, now = Date.now }) {
  ensurePrivateDirectory(credentialDir);
  const statePath = join(credentialDir, "auth.json");
  const pairCodePath = join(credentialDir, "pairing-code.txt");
  let state = { version: 1, tokens: [], pairing: null };
  if (existsSync(statePath)) {
    try {
      state = JSON.parse(readFileSync(statePath, "utf8"));
      if (
        state.version !== 1 ||
        !Array.isArray(state.tokens) ||
        state.tokens.some(
          (entry) =>
            !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
              entry.tokenId,
            ) ||
            !/^[a-f0-9]{64}$/.test(entry.hash) ||
            !["admin", "reader", "source"].includes(entry.access?.role),
        )
      )
        throw new Error();
    } catch {
      throw new MemoryError("UNAVAILABLE");
    }
  }
  const save = () => atomicFile(statePath, JSON.stringify(state));
  const tokenPath = (tokenId) =>
    join(credentialDir, `${tokenId}.credential.json`);

  function addToken(access) {
    const token = randomBytes(32).toString("hex");
    const tokenId = randomUUID();
    const value = { ...structuredClone(access), tokenId };
    atomicFile(tokenPath(tokenId), JSON.stringify({ token, role: value.role }));
    state.tokens.push({ tokenId, hash: hash(token), access: value });
    save();
    return { token, tokenId, credentialFile: tokenPath(tokenId) };
  }

  function rotatePairingCode() {
    const code = randomBytes(32).toString("hex");
    atomicFile(pairCodePath, code);
    state.pairing = {
      hash: hash(code),
      expiresAt: now() + 300000,
      used: false,
    };
    save();
  }
  if (
    !state.pairing ||
    (!state.pairing.used &&
      (state.pairing.expiresAt <= now() || !existsSync(pairCodePath)))
  )
    rotatePairingCode();

  function authenticate(token) {
    if (!id(token)) throw new MemoryError("UNAUTHORIZED", 401);
    const digest = Buffer.from(hash(token), "hex");
    const entry = state.tokens.find((item) =>
      timingSafeEqual(digest, Buffer.from(item.hash, "hex")),
    );
    if (!entry) throw new MemoryError("UNAUTHORIZED", 401);
    return structuredClone(entry.access);
  }

  function pair(code) {
    const pairing = state.pairing;
    if (
      !id(code) ||
      !pairing ||
      pairing.used ||
      pairing.expiresAt <= now() ||
      !timingSafeEqual(
        Buffer.from(hash(code), "hex"),
        Buffer.from(pairing.hash, "hex"),
      )
    )
      throw new MemoryError("UNAUTHORIZED", 401);
    pairing.used = true;
    save();
    const result = addToken({
      role: "admin",
      sourceId: null,
      sessionGrants: [],
      allowedProjects: [],
      allowPersonal: true,
    });
    if (existsSync(pairCodePath)) unlinkSync(pairCodePath);
    return result;
  }

  function issueToken(admin, input) {
    if (admin?.role !== "admin") throw new MemoryError("FORBIDDEN", 403);
    if (
      !["reader", "source"].includes(input?.role) ||
      !Array.isArray(input.sessionGrants) ||
      !Array.isArray(input.allowedProjects) ||
      !input.allowedProjects.every(id) ||
      typeof input.allowPersonal !== "boolean"
    )
      throw new MemoryError("VALIDATION", 422);
    if (input.role === "source" && !id(input.sourceId))
      throw new MemoryError("VALIDATION", 422);
    for (const grant of input.sessionGrants) {
      if (
        !id(grant.sourceId) ||
        !["all", "selected"].includes(grant.sessions?.mode) ||
        (grant.sessions.mode === "selected" &&
          (!Array.isArray(grant.sessions.sessionIds) ||
            !grant.sessions.sessionIds.every(id)))
      )
        throw new MemoryError("VALIDATION", 422);
      if (input.role === "source" && grant.sourceId !== input.sourceId)
        throw new MemoryError("FORBIDDEN", 403);
    }
    return addToken({
      role: input.role,
      sourceId: input.role === "source" ? input.sourceId : null,
      sessionGrants: input.sessionGrants,
      allowedProjects: input.allowedProjects,
      allowPersonal: input.allowPersonal,
    });
  }
  function issueManagedReader(sourceId) {
    if (!id(sourceId)) throw new MemoryError("VALIDATION");
    const access = {
      role: "reader",
      sourceId: null,
      sessionGrants: [{ sourceId, sessions: { mode: "all" } }],
      allowedProjects: [],
      allowPersonal: false,
      allowUnmapped: true,
    };
    const existing = state.tokens.find(
      (entry) =>
        entry.access?.role === "reader" &&
        JSON.stringify(entry.access?.sessionGrants) ===
          JSON.stringify(access.sessionGrants) &&
        !entry.access?.allowedProjects?.length &&
        entry.access?.allowPersonal === false,
    );
    if (existing && existing.access?.allowUnmapped === true) {
      const credentialFile = tokenPath(existing.tokenId);
      if (existsSync(credentialFile))
        return {
          ...JSON.parse(readFileSync(credentialFile, "utf8")),
          tokenId: existing.tokenId,
          credentialFile,
        };
    }
    return addToken(access);
  }

  function revoke(admin, tokenId) {
    if (admin?.role !== "admin") throw new MemoryError("FORBIDDEN", 403);
    const entry = state.tokens.find((item) => item.tokenId === tokenId);
    if (!entry) return;
    state.tokens = state.tokens.filter((item) => item.tokenId !== tokenId);
    save();
    const path = tokenPath(entry.tokenId);
    if (existsSync(path)) unlinkSync(path);
  }

  function resetAuth() {
    const old = state.tokens;
    state.tokens = [];
    save();
    for (const entry of old) {
      const path = tokenPath(entry.tokenId);
      if (existsSync(path)) unlinkSync(path);
    }
    rotatePairingCode();
  }

  return Object.freeze({
    statePath,
    pairCodePath,
    authenticate,
    pair,
    issueToken,
    issueManagedReader,
    revoke,
    rotatePairingCode,
    resetAuth,
  });
}
