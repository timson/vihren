import { useState } from "react";
import {
  Button,
  Group,
  Modal,
  NumberInput,
  SegmentedControl,
  Stack,
  Text,
  Tooltip,
  useMantineColorScheme
} from "@mantine/core";
import {
  Database,
  Flame,
  GitCompareArrows,
  HelpCircle,
  Keyboard,
  LayoutGrid,
  Monitor,
  Moon,
  Settings,
  Sun
} from "lucide-react";
import VihrenIcon from "./VihrenIcon";
import type { ActivePage } from "../types";

interface SidebarProps {
  activePage: ActivePage;
  onPageChange: (page: ActivePage) => void;
  stacksNum: number;
  onStacksNumChange: (value: number) => void;
}

const STACK_PRESETS = [5000, 10000, 25000, 50000, 100000];

function Sidebar({
  activePage,
  onPageChange,
  stacksNum,
  onStacksNumChange
}: SidebarProps) {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const [aboutOpen, setAboutOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [draftStacksNum, setDraftStacksNum] = useState(stacksNum);

  const cycleTheme = () => {
    if (colorScheme === "light") setColorScheme("dark");
    else if (colorScheme === "dark") setColorScheme("auto");
    else setColorScheme("light");
  };

  const themeMeta =
    colorScheme === "dark"
      ? { label: "Theme: Dark (click for System)", icon: <Moon size={18} /> }
      : colorScheme === "light"
        ? { label: "Theme: Light (click for Dark)", icon: <Sun size={18} /> }
        : { label: "Theme: System (click for Light)", icon: <Monitor size={18} /> };

  return (
    <aside className="sidebar-rail" aria-label="Primary navigation">
      <div className="rail-section">
        <Tooltip label="Vihren Profiler" position="right" withArrow>
          <button
            className="rail-logo"
            type="button"
            aria-label="Vihren Home"
            onClick={() => onPageChange("profiler")}
          >
            <VihrenIcon size={22} />
          </button>
        </Tooltip>

        <div className="rail-divider" aria-hidden="true" />

        <Tooltip label="Services Overview" position="right" withArrow>
          <button
            className={`rail-item ${activePage === "services" ? "active" : ""}`}
            type="button"
            aria-label="Services Overview"
            aria-current={activePage === "services" ? "page" : undefined}
            onClick={() => onPageChange("services")}
          >
            <LayoutGrid size={18} />
          </button>
        </Tooltip>

        <Tooltip label="CPU Flamegraph & Profiler" position="right" withArrow>
          <button
            className={`rail-item ${activePage === "profiler" ? "active" : ""}`}
            type="button"
            aria-label="Profiler"
            aria-current={activePage === "profiler" ? "page" : undefined}
            onClick={() => onPageChange("profiler")}
          >
            <Flame size={19} />
          </button>
        </Tooltip>

        <Tooltip label="Compare / Diff Flamegraph" position="right" withArrow>
          <button
            className={`rail-item ${activePage === "compare" ? "active" : ""}`}
            type="button"
            aria-label="Compare"
            aria-current={activePage === "compare" ? "page" : undefined}
            onClick={() => onPageChange("compare")}
          >
            <GitCompareArrows size={18} />
          </button>
        </Tooltip>

        <Tooltip label="Storage & Database Status" position="right" withArrow>
          <button
            className={`rail-item ${activePage === "storage" ? "active" : ""}`}
            type="button"
            aria-label="Storage Status"
            aria-current={activePage === "storage" ? "page" : undefined}
            onClick={() => onPageChange("storage")}
          >
            <Database size={18} />
          </button>
        </Tooltip>
      </div>

      <div className="rail-wordmark" aria-hidden="true">
        VIHREN
      </div>

      <div className="rail-section">
        <Tooltip label={themeMeta.label} position="right" withArrow>
          <button
            className="rail-item"
            type="button"
            aria-label={themeMeta.label}
            onClick={cycleTheme}
          >
            {themeMeta.icon}
          </button>
        </Tooltip>

        <Tooltip label="Keyboard Shortcuts" position="right" withArrow>
          <button
            className="rail-item"
            type="button"
            aria-label="Keyboard Shortcuts"
            onClick={() => setShortcutsOpen(true)}
          >
            <Keyboard size={18} />
          </button>
        </Tooltip>

        <Tooltip label="Settings" position="right" withArrow>
          <button
            className="rail-item"
            type="button"
            aria-label="Settings"
            onClick={() => {
              setDraftStacksNum(stacksNum);
              setSettingsOpen(true);
            }}
          >
            <Settings size={18} />
          </button>
        </Tooltip>

        <Tooltip label="About Vihren" position="right" withArrow>
          <button
            className="rail-item"
            type="button"
            aria-label="About Vihren"
            onClick={() => setAboutOpen(true)}
          >
            <HelpCircle size={18} />
          </button>
        </Tooltip>
      </div>

      <Modal
        opened={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="Settings"
        centered
        size="sm"
      >
        <Stack gap="md">
          <div>
            <Text size="sm" fw={500} mb={6}>
              Appearance
            </Text>
            <SegmentedControl
              fullWidth
              value={colorScheme}
              onChange={(val) =>
                setColorScheme(val as "light" | "dark" | "auto")
              }
              data={[
                { label: "Light", value: "light" },
                { label: "Dark", value: "dark" },
                { label: "System", value: "auto" }
              ]}
            />
          </div>

          <div>
            <NumberInput
              label="Max stacks per query"
              description="Number of top stack frames fetched from ClickHouse (1,000 – 100,000)"
              value={draftStacksNum}
              onChange={(val) =>
                setDraftStacksNum(typeof val === "number" ? val : 10000)
              }
              min={1000}
              max={100000}
              step={1000}
              thousandSeparator=","
            />
            <Group gap={6} mt={8}>
              {STACK_PRESETS.map((preset) => (
                <Button
                  key={preset}
                  size="compact-xs"
                  variant={draftStacksNum === preset ? "filled" : "light"}
                  onClick={() => setDraftStacksNum(preset)}
                >
                  {preset / 1000}k
                </Button>
              ))}
            </Group>
          </div>

          <Button
            fullWidth
            onClick={() => {
              onStacksNumChange(draftStacksNum);
              setSettingsOpen(false);
            }}
          >
            Apply settings
          </Button>
        </Stack>
      </Modal>

      <Modal
        opened={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        title="Keyboard Shortcuts"
        centered
        size="sm"
      >
        <div className="shortcut-list">
          <div className="shortcut-row">
            <span>Focus function / frame search</span>
            <kbd className="search-kbd">/</kbd>
          </div>
          <div className="shortcut-row">
            <span>Reset flamegraph zoom</span>
            <kbd className="search-kbd">Esc</kbd>
          </div>
          <div className="shortcut-row">
            <span>Refresh current view</span>
            <kbd className="search-kbd">r</kbd>
          </div>
          <div className="shortcut-row">
            <span>Zoom time range on timeline</span>
            <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
              Click &amp; drag
            </span>
          </div>
          <div className="shortcut-row">
            <span>Frame actions (Copy / Highlight / Zoom)</span>
            <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
              Right-click frame
            </span>
          </div>
        </div>
      </Modal>

      <Modal
        opened={aboutOpen}
        onClose={() => setAboutOpen(false)}
        title="About Vihren"
        centered
        size="sm"
      >
        <div className="about-dialog">
          <VihrenIcon size={64} className="about-logo" />

          <Text size="lg" fw={700}>
            <a
              href="https://github.com/timson/vihren"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "inherit", textDecoration: "none" }}
            >
              Vihren
            </a>
          </Text>

          <Text size="sm" c="dimmed">
            Continuous Profiling Platform
          </Text>

          <Text size="sm" mt="md">
            Collect, store and visualize CPU flamegraphs from{" "}
            <a
              href="https://github.com/intel/gProfiler"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--accent)" }}
            >
              Intel gProfiler
            </a>
            . Powered by embedded{" "}
            <a
              href="https://github.com/ClickHouse/ClickHouse"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--accent)" }}
            >
              ClickHouse
            </a>
            .
          </Text>

          <Text size="xs" c="dimmed" mt="lg">
            Copyright 2026 Tim Sleptsov. Apache License 2.0.
            <br />
            Includes code from{" "}
            <a
              href="https://github.com/intel/gprofiler-performance-studio"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--accent)" }}
            >
              Intel gprofiler-performance-studio
            </a>
            .
          </Text>
        </div>
      </Modal>
    </aside>
  );
}

export default Sidebar;
