import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { AgentServerUIRoot } from "#/components/providers/agent-server-ui-root";
import { COLOR_THEMES, DEFAULT_COLOR_THEME } from "#/themes/color-themes";

it("does not apply a stored Canvas preference to an uninitialized library root", () => {
  localStorage.setItem("openhands-color-theme", "light-plus");
  try {
    render(
      <AgentServerUIRoot data-testid="embedded">
        Embedded Canvas
      </AgentServerUIRoot>,
    );
    expect(screen.getByTestId("embedded").firstElementChild).toHaveAttribute(
      "data-theme",
      COLOR_THEMES[DEFAULT_COLOR_THEME].appearance,
    );
  } finally {
    localStorage.removeItem("openhands-color-theme");
  }
});
