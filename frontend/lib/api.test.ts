import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchFilterOptions } from "./api";

describe("fetchFilterOptions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("excludes each facet's own filter so sibling values stay selectable while keeping cross-facet filters", async () => {
    const requestedUrls: URL[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input));
      requestedUrls.push(url);
      const lookup = url.searchParams.get("lookup_for");
      const mockResults: Record<string, string[]> = {
        namespace: ["prod", "staging"],
        workload: ["xql-engine"],
        container: ["api", "worker"],
        hostname: ["node-1", "node-2"],
        instance_type: ["m5.large"]
      };
      return new Response(
        JSON.stringify({ result: mockResults[lookup ?? ""] ?? [] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const groups = await fetchFilterOptions({
      service: "xdr-cluster",
      profileType: "cpu",
      start: "2026-12-15T10:00",
      end: "2026-12-15T11:00",
      filters: ["namespace:prod", "container:api", "hostname:node-1"]
    });

    expect(groups.length).toBe(5);

    const byLookup = new Map(
      requestedUrls.map((u) => [u.searchParams.get("lookup_for"), u])
    );

    // Container lookup MUST NOT send container=api, MUST send namespace=prod & hostname=node-1
    const containerUrl = byLookup.get("container")!;
    expect(containerUrl.searchParams.getAll("container")).toEqual([]);
    expect(containerUrl.searchParams.getAll("namespace")).toEqual(["prod"]);
    expect(containerUrl.searchParams.getAll("hostname")).toEqual(["node-1"]);

    // Hostname lookup MUST NOT send hostname=node-1, MUST send namespace=prod & container=api
    const hostUrl = byLookup.get("hostname")!;
    expect(hostUrl.searchParams.getAll("hostname")).toEqual([]);
    expect(hostUrl.searchParams.getAll("namespace")).toEqual(["prod"]);
    expect(hostUrl.searchParams.getAll("container")).toEqual(["api"]);

    // Namespace lookup MUST NOT send namespace=prod
    const nsUrl = byLookup.get("namespace")!;
    expect(nsUrl.searchParams.getAll("namespace")).toEqual([]);
    expect(nsUrl.searchParams.getAll("container")).toEqual(["api"]);
    expect(nsUrl.searchParams.getAll("hostname")).toEqual(["node-1"]);
  });
});
