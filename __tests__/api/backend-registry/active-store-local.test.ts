import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  __resetActiveStoreForTests,
  getActiveBackend,
  getEffectiveLocalBackend,
  NO_BACKEND_ID,
  setActiveSelection,
  setRegisteredBackends,
} from "#/api/backend-registry/active-store";
import {
  __resetHealthStoreForTests,
  recordBackendFailure,
} from "#/api/backend-registry/health-store";
import { MAX_CONSECUTIVE_FAILURES } from "#/api/backend-registry/health-storage";
import type { Backend } from "#/api/backend-registry/types";

const firstLocal: Backend = {
  id: "local-1",
  name: "Local 1",
  host: "http://localhost:9000",
  apiKey: "key-1",
  kind: "local",
};

const secondLocal: Backend = {
  id: "local-2",
  name: "Local 2",
  host: "http://localhost:9001",
  apiKey: "key-2",
  kind: "local",
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  __resetHealthStoreForTests();
  __resetActiveStoreForTests();
});

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  __resetHealthStoreForTests();
  __resetActiveStoreForTests();
});

function markUnhealthy(id: string) {
  for (let attempt = 0; attempt < MAX_CONSECUTIVE_FAILURES; attempt += 1) {
    recordBackendFailure(id, new Error("connection failed"));
  }
}

describe("local backend active-store fallback", () => {
  it("returns the no-backend sentinel when no backend is registered", () => {
    setRegisteredBackends([]);

    expect(getActiveBackend().backend.id).toBe(NO_BACKEND_ID);
    expect(getEffectiveLocalBackend()).toBeNull();
  });

  it("prefers a healthy local backend over an unhealthy one", () => {
    markUnhealthy(firstLocal.id);
    setRegisteredBackends([firstLocal, secondLocal]);
    setActiveSelection(null);

    expect(getActiveBackend().backend).toEqual(secondLocal);
    expect(getEffectiveLocalBackend()).toEqual(secondLocal);
  });

  it("falls back after the selected backend is removed", () => {
    setRegisteredBackends([firstLocal, secondLocal]);
    setActiveSelection({ backendId: firstLocal.id });
    setRegisteredBackends([secondLocal]);

    expect(getActiveBackend().backend).toEqual(secondLocal);
    expect(getActiveBackend().orgId).toBeNull();
  });
});
