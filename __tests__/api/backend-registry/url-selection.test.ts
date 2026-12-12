import { describe, expect, it } from "vitest";
import {
  readBackendSelectionFromUrl,
  withBackendSelectionParams,
} from "#/api/backend-registry/url-selection";
import type {
  Backend,
  ResolvedActiveBackend,
} from "#/api/backend-registry/types";

const localBackend: Backend = {
  id: "local-1",
  name: "Local",
  host: "http://localhost:18000",
  apiKey: "key",
  kind: "local",
};

const active: ResolvedActiveBackend = {
  backend: localBackend,
  orgId: null,
};

describe("backend selection URL helpers", () => {
  it("preserves existing query data and fragments when adding selection", () => {
    const result = withBackendSelectionParams(
      "/conversations/one?next=%2Ffiles%3Ftab%3Ddiff#messages",
      active,
    );
    const url = new URL(result, "http://localhost");

    expect(url.pathname).toBe("/conversations/one");
    expect(url.searchParams.get("next")).toBe("/files?tab=diff");
    expect(url.searchParams.get("backend")).toBe("local-1");
    expect(url.hash).toBe("#messages");
  });

  it("accepts a registered backend and rejects an unknown backend", () => {
    expect(
      readBackendSelectionFromUrl(
        [localBackend],
        "?backend=local-1&org=ignored",
      ),
    ).toEqual({ backendId: "local-1", orgId: "ignored" });
    expect(
      readBackendSelectionFromUrl([localBackend], "?backend=removed"),
    ).toBeNull();
  });
});
