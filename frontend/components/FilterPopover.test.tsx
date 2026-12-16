import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import FilterPopover from "./FilterPopover";
import type { FilterGroup } from "../types";

const allOptions: FilterGroup[] = [
  {
    group: "Namespace",
    lookupFor: "namespace",
    items: [
      { value: "namespace:prod", label: "prod" },
      { value: "namespace:staging", label: "staging" }
    ]
  },
  {
    group: "Container",
    lookupFor: "container",
    items: [
      { value: "container:api", label: "api" },
      { value: "container:worker", label: "worker" },
      { value: "container:cron", label: "cron" }
    ]
  },
  {
    group: "Hostname",
    lookupFor: "hostname",
    items: [
      { value: "hostname:node-1", label: "node-1" },
      { value: "hostname:node-2", label: "node-2" }
    ]
  }
];

function renderPopover(props: Partial<Parameters<typeof FilterPopover>[0]> = {}) {
  const onFiltersChange = vi.fn();
  const result = render(
    <MantineProvider>
      <FilterPopover
        disabled={false}
        loading={false}
        filterOptions={allOptions}
        allFilterOptions={allOptions}
        selectedFilters={[]}
        onFiltersChange={onFiltersChange}
        {...props}
      />
    </MantineProvider>
  );
  return { ...result, onFiltersChange };
}

describe("FilterPopover", () => {
  it("allows adding a second container directly when one is already applied", async () => {
    const { onFiltersChange } = renderPopover({
      selectedFilters: ["container:api"]
    });

    fireEvent.click(screen.getByRole("button", { name: /Filters/i }));
    fireEvent.click(await screen.findByRole("tab", { name: /Container/i }));

    // Both sibling containers remain visible alongside the already-selected one
    expect((screen.getByLabelText("api") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("worker") as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText("cron") as HTMLInputElement).checked).toBe(false);

    fireEvent.click(screen.getByLabelText("worker"));
    fireEvent.click(screen.getByRole("button", { name: /Apply \(2\)/i }));

    expect(onFiltersChange).toHaveBeenCalledWith([
      "container:api",
      "container:worker"
    ]);
  });

  it("shows Matching / All toggle when cross-facet filters narrow options and surfaces outside matches on search", async () => {
    const scopedOptions: FilterGroup[] = [
      {
        group: "Namespace",
        lookupFor: "namespace",
        items: [{ value: "namespace:prod", label: "prod" }]
      },
      {
        group: "Container",
        lookupFor: "container",
        items: [{ value: "container:api", label: "api" }]
      },
      {
        group: "Hostname",
        lookupFor: "hostname",
        items: [{ value: "hostname:node-1", label: "node-1" }]
      }
    ];

    renderPopover({
      filterOptions: scopedOptions,
      allFilterOptions: allOptions,
      selectedFilters: ["namespace:prod"]
    });

    fireEvent.click(screen.getByRole("button", { name: /Filters/i }));
    fireEvent.click(await screen.findByRole("tab", { name: /Container/i }));

    // Narrowed to 1 matching container, with a 1-click All (3) toggle
    expect(screen.getByRole("button", { name: "Matching (1)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "All (3)" })).toBeTruthy();

    // Searching still finds "cron" outside the active namespace scope
    const searchInput = screen.getByPlaceholderText(/Search container/i);
    fireEvent.change(searchInput, { target: { value: "cron" } });
    expect(screen.getByText(/Outside active filters \(1\)/i)).toBeTruthy();
    expect(screen.getByLabelText("cron")).toBeTruthy();

    // Switching to All shows all 3 containers
    fireEvent.change(searchInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "All (3)" }));
    expect(screen.getByLabelText("worker")).toBeTruthy();
    expect(screen.getByLabelText("cron")).toBeTruthy();
  });

  it("supports clearing only the active facet without removing filters from other facets", async () => {
    const { onFiltersChange } = renderPopover({
      selectedFilters: ["namespace:prod", "container:api", "container:worker"]
    });

    fireEvent.click(screen.getByRole("button", { name: /Filters/i }));
    fireEvent.click(await screen.findByRole("tab", { name: /Container/i }));

    fireEvent.click(screen.getByRole("button", { name: /Clear container \(2\)/i }));
    fireEvent.click(screen.getByRole("button", { name: /Apply \(1\)/i }));

    expect(onFiltersChange).toHaveBeenCalledWith(["namespace:prod"]);
  });

  it("resets stale search text when reopened and stays clickable while loading", async () => {
    renderPopover({ loading: true });

    const trigger = screen.getByRole("button", { name: /Filters/i }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(false);

    fireEvent.click(trigger);
    const searchInput = (await screen.findByPlaceholderText(
      /Search namespace/i
    )) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "staging" } });
    expect(searchInput.value).toBe("staging");

    // Close and reopen: search must be cleared so all values are visible again
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(trigger);
    const reopenedInput = (await screen.findByPlaceholderText(
      /Search namespace/i
    )) as HTMLInputElement;
    expect(reopenedInput.value).toBe("");
  });
});
