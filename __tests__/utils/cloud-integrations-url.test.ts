import { describe, expect, it } from "vitest";
import { cloudIntegrationsUrl } from "#/utils/cloud-integrations-url";

describe("cloudIntegrationsUrl", () => {
  it("normalizes the backend host and preserves an optional organization", () => {
    // Arrange
    const backend = { host: "https://agent.example.test///" };

    // Act
    const url = cloudIntegrationsUrl(backend, "org/acme & partners");

    // Assert
    expect(url).toBe(
      "https://agent.example.test/settings/integrations?org=org%2Facme%20%26%20partners",
    );
  });

  it("omits the organization query when no organization is active", () => {
    // Arrange
    const backend = { host: "https://agent.example.test/" };

    // Act
    const url = cloudIntegrationsUrl(backend);

    // Assert
    expect(url).toBe("https://agent.example.test/settings/integrations");
  });
});
