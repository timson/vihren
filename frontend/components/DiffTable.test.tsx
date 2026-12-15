import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import DiffTable from "./DiffTable";
import type { DiffFunctionRow } from "../lib/diff";

const rows: DiffFunctionRow[] = [
  {
    name: "encoding/json.Marshal",
    language: "Go",
    runtimeKey: "go",
    baseSelf: 20,
    compSelf: 60,
    baseSelfPct: 10,
    compSelfPct: 30,
    selfDeltaPct: 20,
    baseTotal: 20,
    compTotal: 60,
    baseTotalPct: 10,
    compTotalPct: 30,
    totalDeltaPct: 20,
    status: "regression"
  },
  {
    name: "legacyCache.Lookup",
    language: "Go",
    runtimeKey: "go",
    baseSelf: 50,
    compSelf: 0,
    baseSelfPct: 25,
    compSelfPct: 0,
    selfDeltaPct: -25,
    baseTotal: 50,
    compTotal: 0,
    baseTotalPct: 25,
    compTotalPct: 0,
    totalDeltaPct: -25,
    status: "removed"
  }
];

describe("DiffTable", () => {
  it("renders rows and filters by Regressions / Improvements", () => {
    render(
      <DiffTable
        rows={rows}
        profileType="cpu"
        searchTerm=""
        onSelectFunction={vi.fn()}
      />
    );

    expect(screen.getByText("encoding/json.Marshal")).toBeDefined();
    expect(screen.getByText("legacyCache.Lookup")).toBeDefined();

    fireEvent.click(screen.getByText("Regressions (1)"));
    expect(screen.getByText("encoding/json.Marshal")).toBeDefined();
    expect(screen.queryByText("legacyCache.Lookup")).toBeNull();

    fireEvent.click(screen.getByText("Improvements (1)"));
    expect(screen.queryByText("encoding/json.Marshal")).toBeNull();
    expect(screen.getByText("legacyCache.Lookup")).toBeDefined();
  });

  it("invokes onSelectFunction when clicking a row", () => {
    const onSelect = vi.fn();
    render(
      <DiffTable
        rows={rows}
        profileType="cpu"
        searchTerm=""
        onSelectFunction={onSelect}
      />
    );
    fireEvent.click(screen.getByText("encoding/json.Marshal"));
    expect(onSelect).toHaveBeenCalledWith("encoding/json.Marshal");
  });
});
