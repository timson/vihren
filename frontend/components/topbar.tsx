import {
  Badge,
  Button,
  Checkbox,
  Menu,
  Popover,
  Select,
  TextInput,
  Tooltip
} from "@mantine/core";
import {
  Check,
  Clock,
  Cpu,
  Filter,
  HardDrive,
  Layers,
  Link2,
  RefreshCw,
  Timer
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import TimePicker from "./timepicker";
import { getProfileTypeLabel } from "../lib/format";
import type {
  AutoRefreshInterval,
  FilterGroup,
  ProfileType,
  TimeRangeOption
} from "../types";

export type TopBarProps = {
  loadingServices: boolean;
  loadingGraph: boolean;
  loadingFilters: boolean;
  serviceOptions: { value: string; label: string }[];
  filterOptions: FilterGroup[];
  selectedService: string;
  profileType: ProfileType;
  availableProfileTypes: ProfileType[];
  onProfileTypeChange: (value: ProfileType) => void;
  selectedFilters: string[];
  onFiltersChange: (value: string[]) => void;
  onServiceChange: (value: string) => void;
  onRefreshAll: () => void;
  timeRanges: TimeRangeOption[];
  timeRange: string;
  timePickerOpen: boolean;
  onToggleTimePicker: () => void;
  onCloseTimePicker: () => void;
  onTimeRangeChange: (value: string) => void;
  onApplyTimeSelection: (
    nextStart?: string,
    nextEnd?: string,
    nextRange?: string
  ) => void;
  startTime: string;
  endTime: string;
  onStartTimeChange: (value: string) => void;
  onEndTimeChange: (value: string) => void;
  autoRefreshMs: AutoRefreshInterval;
  onAutoRefreshChange: (ms: AutoRefreshInterval) => void;
};

const AUTO_REFRESH_OPTIONS: { label: string; value: AutoRefreshInterval }[] = [
  { label: "Off", value: 0 },
  { label: "Every 15s", value: 15000 },
  { label: "Every 30s", value: 30000 },
  { label: "Every 1m", value: 60000 },
  { label: "Every 5m", value: 300000 }
];

function TopBar({
  loadingServices,
  loadingGraph,
  loadingFilters,
  serviceOptions,
  selectedService,
  profileType,
  availableProfileTypes,
  onProfileTypeChange,
  filterOptions,
  selectedFilters,
  onFiltersChange,
  onServiceChange,
  onRefreshAll,
  timeRanges,
  timeRange,
  timePickerOpen,
  onToggleTimePicker,
  onCloseTimePicker,
  onTimeRangeChange,
  onApplyTimeSelection,
  startTime,
  endTime,
  onStartTimeChange,
  onEndTimeChange,
  autoRefreshMs,
  onAutoRefreshChange
}: TopBarProps) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [activeEntity, setActiveEntity] = useState("");
  const [filterSearch, setFilterSearch] = useState("");
  const [draftFilters, setDraftFilters] = useState<string[]>([]);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    setDraftFilters(selectedFilters);
  }, [filtersOpen, selectedFilters]);

  useEffect(() => {
    if (!filterOptions.length) {
      setActiveEntity("");
      return;
    }
    const isActiveValid = filterOptions.some(
      (group) => group.lookupFor === activeEntity
    );
    if (!isActiveValid) {
      setActiveEntity(filterOptions[0].lookupFor);
    }
  }, [filterOptions, activeEntity]);

  const activeGroup = useMemo(
    () => filterOptions.find((group) => group.lookupFor === activeEntity),
    [filterOptions, activeEntity]
  );

  const filteredItems = useMemo(() => {
    if (!activeGroup) return [];
    const query = filterSearch.trim().toLowerCase();
    if (!query) return activeGroup.items;
    return activeGroup.items.filter((item) =>
      item.label.toLowerCase().includes(query)
    );
  }, [activeGroup, filterSearch]);

  const toggleFilter = (value: string, checked: boolean) => {
    if (checked) {
      setDraftFilters((prev) =>
        prev.includes(value) ? prev : [...prev, value]
      );
      return;
    }
    setDraftFilters((prev) => prev.filter((item) => item !== value));
  };

  const hasFilterChanges = useMemo(() => {
    if (draftFilters.length !== selectedFilters.length) return true;
    const draftSet = new Set(draftFilters);
    return selectedFilters.some((value) => !draftSet.has(value));
  }, [draftFilters, selectedFilters]);

  const countForGroup = (lookupFor: string) =>
    draftFilters.filter((f) => f.startsWith(`${lookupFor}:`)).length;

  const autoRefreshLabel =
    AUTO_REFRESH_OPTIONS.find((o) => o.value === autoRefreshMs)?.label ?? "Off";

  // Always offer CPU and Off-CPU (plus any additional types reported by the service)
  // so users can easily switch or inspect off-CPU data as soon as it arrives.
  const switcherTypes = useMemo<ProfileType[]>(() => {
    const base: ProfileType[] = ["cpu", "offcpu"];
    const set = new Set<ProfileType>(base);
    for (const t of availableProfileTypes) {
      set.add(t);
    }
    if (profileType) {
      set.add(profileType);
    }
    return Array.from(set);
  }, [availableProfileTypes, profileType]);

  const availableSet = useMemo(
    () => new Set(availableProfileTypes),
    [availableProfileTypes]
  );

  const renderProfileIcon = (type: ProfileType) => {
    if (type === "offcpu") return <Clock size={13} aria-hidden="true" />;
    if (type === "allocation") return <HardDrive size={13} aria-hidden="true" />;
    return <Cpu size={13} aria-hidden="true" />;
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="service-select">
          <Select
            aria-label="Select service"
            placeholder={
              loadingServices
                ? "Loading services…"
                : serviceOptions.length === 0
                  ? "No services found"
                  : "Select a service"
            }
            leftSection={<Layers size={15} />}
            data={serviceOptions}
            value={selectedService || null}
            searchable
            size="sm"
            onChange={(value) => onServiceChange(value || "")}
            disabled={loadingServices || serviceOptions.length === 0}
          />
        </div>

        <div
          className="timeline-tabs"
          role="tablist"
          aria-label="Profile type"
          style={{ height: 36 }}
        >
          {switcherTypes.map((type) => {
            const isActive = profileType === type;
            const hasData = availableSet.has(type);
            return (
              <button
                key={type}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`timeline-tab ${isActive ? "active" : ""}`}
                onClick={() => onProfileTypeChange(type)}
                style={{
                  height: 28,
                  opacity: isActive || hasData ? 1 : 0.6
                }}
                title={
                  hasData
                    ? `View ${getProfileTypeLabel(type)} profile`
                    : `Switch to ${getProfileTypeLabel(type)} profile (no data in current window)`
                }
              >
                {renderProfileIcon(type)}
                <span>{getProfileTypeLabel(type)}</span>
              </button>
            );
          })}
        </div>

        <Popover
          opened={filtersOpen}
          onChange={setFiltersOpen}
          position="bottom-start"
          shadow="lg"
          width={520}
          radius="md"
        >
          <Popover.Target>
            <button
              type="button"
              className={`icon-btn ${selectedFilters.length > 0 ? "active-accent" : ""}`}
              onClick={() => setFiltersOpen((prev) => !prev)}
              disabled={
                loadingFilters || filterOptions.length === 0 || !selectedService
              }
              title="Filter by namespace, workload, container, hostname, or instance type"
            >
              <Filter size={14} />
              <span>Filters</span>
              {selectedFilters.length > 0 ? (
                <Badge size="xs" circle variant="filled">
                  {selectedFilters.length}
                </Badge>
              ) : null}
            </button>
          </Popover.Target>
          <Popover.Dropdown>
            <div className="filter-panel">
              <div className="filter-entities">
                {filterOptions.map((group) => {
                  const cnt = countForGroup(group.lookupFor);
                  return (
                    <button
                      key={group.lookupFor}
                      type="button"
                      className={`filter-entity ${
                        group.lookupFor === activeEntity ? "active" : ""
                      }`}
                      onClick={() => {
                        setActiveEntity(group.lookupFor);
                        setFilterSearch("");
                      }}
                    >
                      <span>{group.group}</span>
                      {cnt > 0 ? (
                        <Badge size="xs" variant="light">
                          {cnt}
                        </Badge>
                      ) : null}
                    </button>
                  );
                })}
              </div>
              <div className="filter-values">
                <TextInput
                  placeholder={`Search ${activeGroup?.group.toLowerCase() ?? "values"}…`}
                  size="xs"
                  value={filterSearch}
                  onChange={(event) => setFilterSearch(event.currentTarget.value)}
                />
                <div className="filter-list">
                  {filteredItems.map((item) => {
                    const checked = draftFilters.includes(item.value);
                    return (
                      <label key={item.value} className="filter-item">
                        <Checkbox
                          size="xs"
                          checked={checked}
                          onChange={(event) =>
                            toggleFilter(item.value, event.currentTarget.checked)
                          }
                        />
                        <span
                          className="mono"
                          style={{
                            fontSize: 12,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap"
                          }}
                          title={item.label}
                        >
                          {item.label}
                        </span>
                      </label>
                    );
                  })}
                  {filteredItems.length === 0 ? (
                    <div
                      style={{
                        color: "var(--text-muted)",
                        fontSize: 12,
                        padding: "12px 4px"
                      }}
                    >
                      No matching values
                    </div>
                  ) : null}
                </div>
                <div className="filter-actions">
                  <button
                    type="button"
                    className="search-reset"
                    onClick={() => setDraftFilters([])}
                    disabled={draftFilters.length === 0}
                  >
                    Clear selection
                  </button>
                  <Button
                    size="xs"
                    onClick={() => {
                      onFiltersChange(draftFilters);
                      setFiltersOpen(false);
                    }}
                    disabled={!hasFilterChanges}
                  >
                    Apply filters
                  </Button>
                </div>
              </div>
            </div>
          </Popover.Dropdown>
        </Popover>
      </div>

      <div className="topbar-right">
        <TimePicker
          timeRanges={timeRanges}
          timeRange={timeRange}
          open={timePickerOpen}
          onToggle={onToggleTimePicker}
          onClose={onCloseTimePicker}
          onTimeRangeChange={onTimeRangeChange}
          onApply={onApplyTimeSelection}
          startTime={startTime}
          endTime={endTime}
          onStartTimeChange={onStartTimeChange}
          onEndTimeChange={onEndTimeChange}
        />

        <Menu position="bottom-end" width={150} shadow="md">
          <Menu.Target>
            <Tooltip label={`Auto-refresh: ${autoRefreshLabel}`} withArrow>
              <button
                type="button"
                className={`icon-btn ${autoRefreshMs > 0 ? "active-accent" : ""}`}
                aria-label="Auto-refresh interval"
              >
                <Timer size={14} />
                {autoRefreshMs > 0 ? (
                  <span style={{ fontSize: 12 }}>
                    {autoRefreshMs < 60000
                      ? `${autoRefreshMs / 1000}s`
                      : `${autoRefreshMs / 60000}m`}
                  </span>
                ) : null}
              </button>
            </Tooltip>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Label>Auto-refresh</Menu.Label>
            {AUTO_REFRESH_OPTIONS.map((opt) => (
              <Menu.Item
                key={opt.value}
                onClick={() => onAutoRefreshChange(opt.value)}
                rightSection={
                  autoRefreshMs === opt.value ? <Check size={14} /> : null
                }
              >
                {opt.label}
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>

        <Tooltip
          label={copiedLink ? "Link copied!" : "Copy shareable deep link"}
          withArrow
        >
          <button
            type="button"
            className={`icon-btn square ${copiedLink ? "active-accent" : ""}`}
            onClick={() => {
              navigator.clipboard?.writeText(window.location.href);
              setCopiedLink(true);
              setTimeout(() => setCopiedLink(false), 1600);
            }}
            aria-label="Copy shareable link"
          >
            {copiedLink ? <Check size={15} /> : <Link2 size={15} />}
          </button>
        </Tooltip>

        <Tooltip label="Refresh data (r)" withArrow>
          <button
            type="button"
            className="icon-btn primary square"
            onClick={onRefreshAll}
            disabled={loadingServices && loadingGraph}
            aria-label="Refresh profiling data"
          >
            <RefreshCw
              size={15}
              className={loadingGraph || loadingServices ? "spin" : ""}
            />
          </button>
        </Tooltip>
      </div>
    </header>
  );
}

export default TopBar;
