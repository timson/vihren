import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import ActiveFiltersBar from "./ActiveFiltersBar";
import { allRuntimeKeys } from "../lib/flamegraph";

describe("ActiveFiltersBar", () => {
  it("renders nothing when no filters are active", () => {
    const { container } = render(
      <ActiveFiltersBar
        selectedFilters={[]}
        onRemoveFilter={vi.fn()}
        onClearAllFilters={vi.fn()}
        selectedRootFrame=""
        onClearRootFrame={vi.fn()}
        enabledRuntimes={allRuntimeKeys}
        onResetRuntimes={vi.fn()}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders chips for metadata, app, and runtime filters and allows clearing", () => {
    const onRemoveFilter = vi.fn();
    const onClearAllFilters = vi.fn();
    const onClearRootFrame = vi.fn();
    const onResetRuntimes = vi.fn();

    render(
      <ActiveFiltersBar
        selectedFilters={["hostname:node-01"]}
        onRemoveFilter={onRemoveFilter}
        onClearAllFilters={onClearAllFilters}
        selectedRootFrame="grafana"
        onClearRootFrame={onClearRootFrame}
        enabledRuntimes={["go"]}
        onResetRuntimes={onResetRuntimes}
      />
    );

    expect(screen.getByText("node-01")).toBeDefined();
    expect(screen.getByText("grafana")).toBeDefined();
    expect(screen.getByText("Go")).toBeDefined();

    fireEvent.click(screen.getByLabelText("Remove filter hostname:node-01"));
    expect(onRemoveFilter).toHaveBeenCalledWith("hostname:node-01");

    fireEvent.click(screen.getByText("Clear all"));
    expect(onClearAllFilters).toHaveBeenCalledOnce();
    expect(onClearRootFrame).toHaveBeenCalledOnce();
    expect(onResetRuntimes).toHaveBeenCalledOnce();
  });

  it("renders hidden frame chips and restores them on click", () => {
    const onRestore = vi.fn();
    const onClearHidden = vi.fn();
    render(
      <ActiveFiltersBar
        selectedFilters={[]}
        onRemoveFilter={vi.fn()}
        onClearAllFilters={vi.fn()}
        selectedRootFrame=""
        onClearRootFrame={vi.fn()}
        enabledRuntimes={allRuntimeKeys}
        onResetRuntimes={vi.fn()}
        hiddenFrames={["ep_poll"]}
        onRestoreHiddenFrame={onRestore}
        onClearHiddenFrames={onClearHidden}
      />
    );
    expect(screen.getByText("ep_poll")).toBeDefined();
    fireEvent.click(screen.getByLabelText("Restore hidden frame ep_poll"));
    expect(onRestore).toHaveBeenCalledWith("ep_poll");
  });
});
