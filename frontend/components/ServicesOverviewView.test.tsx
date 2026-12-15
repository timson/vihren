import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as api from "../lib/api";
import ServicesOverviewView from "./ServicesOverviewView";

beforeAll(() => {
  if (typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn()
      }))
    });
  }
});

describe("ServicesOverviewView", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders fleet rows, profile badges, PSI peaks, and invokes Explore / Compare", async () => {
    vi.spyOn(api, "fetchServicesOverview").mockResolvedValue([
      {
        service: "payments-core",
        nodes: 6,
        avg_cpu: 42.5,
        max_cpu: 78.0,
        current_cpu: 46.0,
        avg_memory: 61.2,
        max_memory: 74.0,
        current_memory: 63.0,
        cpu_samples: 185000,
        offcpu_us: 12500000,
        profile_types: ["cpu", "offcpu"],
        last_seen: new Date().toISOString(),
        max_psi_cpu: 1.2,
        max_psi_io: 6.4,
        max_psi_memory: 0.4
      },
      {
        service: "auth-gateway",
        nodes: 3,
        avg_cpu: 14.0,
        max_cpu: 32.0,
        current_cpu: 15.2,
        avg_memory: 38.5,
        max_memory: 45.0,
        current_memory: 39.1,
        cpu_samples: 42000,
        offcpu_us: 0,
        profile_types: ["cpu"],
        last_seen: new Date().toISOString(),
        max_psi_cpu: 0,
        max_psi_io: 0,
        max_psi_memory: 0
      }
    ]);

    const onOpenService = vi.fn();
    const onCompareService = vi.fn();

    render(
      <MantineProvider forceColorScheme="dark">
        <ServicesOverviewView
          onOpenService={onOpenService}
          onCompareService={onCompareService}
        />
      </MantineProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("payments-core")).toBeTruthy();
      expect(screen.getByText("auth-gateway")).toBeTruthy();
      expect(screen.getByText("6.4%")).toBeTruthy();
    });

    // Clicking Off-CPU badge on payments-core opens it in offcpu mode
    const offcpuBadge = screen.getByRole("button", { name: "Off-CPU" });
    fireEvent.click(offcpuBadge);
    expect(onOpenService).toHaveBeenCalledWith("payments-core", "offcpu");

    // Clicking Compare button on payments-core opens compare view for that service
    const compareButtons = screen.getAllByTitle("Open Diff / Compare for this service");
    fireEvent.click(compareButtons[0]);
    expect(onCompareService).toHaveBeenCalledWith("payments-core", "cpu");
  });
});
