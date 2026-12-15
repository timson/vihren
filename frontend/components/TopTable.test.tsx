import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import TopTable from "./TopTable";
import type { TopFunctionRow } from "../lib/flamegraph";

const rows: TopFunctionRow[] = [
  {
    name: "runtime.mallocgc",
    language: "Go",
    runtimeKey: "go",
    selfValue: 300,
    totalValue: 400,
    selfPercent: 30,
    totalPercent: 40,
    occurrences: 5
  },
  {
    name: "encoding/json.decodeState",
    language: "Go",
    runtimeKey: "go",
    selfValue: 500,
    totalValue: 550,
    selfPercent: 50,
    totalPercent: 55,
    occurrences: 2
  },
  {
    name: "ep_poll",
    language: "Kernel",
    runtimeKey: "kernel",
    selfValue: 100,
    totalValue: 900,
    selfPercent: 10,
    totalPercent: 90,
    occurrences: 1
  }
];

describe("TopTable", () => {
  it("renders all rows sorted by Self descending by default", () => {
    const { container } = render(
      <TopTable rows={rows} searchTerm="" onSelectFunction={vi.fn()} />
    );
    const bodyRows = container.querySelectorAll("tbody tr");
    expect(bodyRows).toHaveLength(3);
    expect(bodyRows[0].textContent).toContain("encoding/json.decodeState");
    expect(bodyRows[1].textContent).toContain("runtime.mallocgc");
    expect(bodyRows[2].textContent).toContain("ep_poll");
  });

  it("re-sorts by Total when Total header is clicked", () => {
    const { container } = render(
      <TopTable rows={rows} searchTerm="" onSelectFunction={vi.fn()} />
    );
    fireEvent.click(screen.getByText("Total"));
    const bodyRows = container.querySelectorAll("tbody tr");
    expect(bodyRows[0].textContent).toContain("ep_poll");
  });

  it("filters rows by search term", () => {
    render(
      <TopTable rows={rows} searchTerm="malloc" onSelectFunction={vi.fn()} />
    );
    expect(screen.getByText("runtime.mallocgc")).toBeDefined();
    expect(screen.queryByText("ep_poll")).toBeNull();
  });

  it("invokes onSelectFunction when clicking a row", () => {
    const onSelect = vi.fn();
    render(
      <TopTable rows={rows} searchTerm="" onSelectFunction={onSelect} />
    );
    fireEvent.click(screen.getByText("ep_poll"));
    expect(onSelect).toHaveBeenCalledWith("ep_poll");
  });

  it("formats values as durations in offcpu mode", () => {
    render(
      <TopTable
        rows={[
          {
            name: "futex_wait",
            language: "Kernel",
            runtimeKey: "kernel",
            selfValue: 2_500_000,
            totalValue: 4_000_000,
            selfPercent: 50,
            totalPercent: 80,
            occurrences: 1
          }
        ]}
        profileType="offcpu"
        searchTerm=""
        onSelectFunction={vi.fn()}
      />
    );
    expect(screen.getByText("(2.50 s)")).toBeDefined();
    expect(screen.getByText("(4.00 s)")).toBeDefined();
  });
});
