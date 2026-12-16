import {
  Badge,
  Button,
  Checkbox,
  Loader,
  Popover,
  TextInput
} from "@mantine/core";
import { Filter, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FilterGroup } from "../types";

type FilterOption = FilterGroup["items"][number];

export type FilterPopoverProps = {
  disabled: boolean;
  loading: boolean;
  filterOptions: FilterGroup[];
  allFilterOptions?: FilterGroup[];
  selectedFilters: string[];
  onFiltersChange: (value: string[]) => void;
};

const KEY_LABELS: Record<string, string> = {
  namespace: "Namespace",
  workload: "Workload",
  container: "Container",
  hostname: "Host",
  instance_type: "Instance"
};

function formatFilterChip(value: string): { keyLabel: string; val: string } {
  const sep = value.indexOf(":");
  if (sep <= 0) return { keyLabel: "Filter", val: value };
  const key = value.slice(0, sep);
  return {
    keyLabel: KEY_LABELS[key] ?? key,
    val: value.slice(sep + 1)
  };
}

function mergeGroupItems(
  primary: FilterOption[],
  selectedValues: string[],
  lookupFor: string
): FilterOption[] {
  const seen = new Set<string>();
  const merged: FilterOption[] = [];
  for (const item of primary) {
    if (!seen.has(item.value)) {
      seen.add(item.value);
      merged.push(item);
    }
  }
  const prefix = `${lookupFor}:`;
  for (const val of selectedValues) {
    if (val.startsWith(prefix) && !seen.has(val)) {
      seen.add(val);
      merged.push({ value: val, label: val.slice(prefix.length) });
    }
  }
  return merged;
}

function FilterPopover({
  disabled,
  loading,
  filterOptions,
  allFilterOptions,
  selectedFilters,
  onFiltersChange
}: FilterPopoverProps) {
  const [opened, setOpened] = useState(false);
  const [activeEntity, setActiveEntity] = useState("");
  const [search, setSearch] = useState("");
  const [showAllValues, setShowAllValues] = useState(false);
  const [draftFilters, setDraftFilters] = useState<string[]>(selectedFilters);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const fullGroups = useMemo(
    () =>
      allFilterOptions && allFilterOptions.length > 0
        ? allFilterOptions
        : filterOptions,
    [allFilterOptions, filterOptions]
  );

  // Sync draft state and reset transient search/scope toggles on open.
  useEffect(() => {
    if (opened) {
      setDraftFilters(selectedFilters);
      setSearch("");
      setShowAllValues(false);
      // Focus search input after popover mounts
      const timer = window.setTimeout(() => searchRef.current?.focus(), 20);
      return () => window.clearTimeout(timer);
    }
    setDraftFilters(selectedFilters);
  }, [opened, selectedFilters]);

  // Build unified entity list so tabs never disappear while scoped filters are active.
  const entityTabs = useMemo(() => {
    const byKey = new Map<
      string,
      {
        lookupFor: string;
        group: string;
        scopedItems: FilterOption[];
        allItems: FilterOption[];
      }
    >();

    for (const g of fullGroups) {
      byKey.set(g.lookupFor, {
        lookupFor: g.lookupFor,
        group: g.group,
        scopedItems: [],
        allItems: g.items
      });
    }
    for (const g of filterOptions) {
      const existing = byKey.get(g.lookupFor);
      if (existing) {
        existing.scopedItems = g.items;
      } else {
        byKey.set(g.lookupFor, {
          lookupFor: g.lookupFor,
          group: g.group,
          scopedItems: g.items,
          allItems: g.items
        });
      }
    }

    // Ensure any facet that currently has a selected filter remains accessible.
    for (const val of draftFilters) {
      const sep = val.indexOf(":");
      if (sep <= 0) continue;
      const key = val.slice(0, sep);
      if (!byKey.has(key)) {
        byKey.set(key, {
          lookupFor: key,
          group: KEY_LABELS[key] ?? key,
          scopedItems: [],
          allItems: []
        });
      }
    }

    return Array.from(byKey.values());
  }, [fullGroups, filterOptions, draftFilters]);

  useEffect(() => {
    if (entityTabs.length === 0) {
      setActiveEntity("");
      return;
    }
    const valid = entityTabs.some((t) => t.lookupFor === activeEntity);
    if (!valid) {
      setActiveEntity(entityTabs[0].lookupFor);
    }
  }, [entityTabs, activeEntity]);

  const activeTab = useMemo(
    () => entityTabs.find((t) => t.lookupFor === activeEntity) ?? null,
    [entityTabs, activeEntity]
  );

  const scopedItems = useMemo(() => {
    if (!activeTab) return [];
    const base =
      activeTab.scopedItems.length > 0
        ? activeTab.scopedItems
        : activeTab.allItems;
    return mergeGroupItems(base, draftFilters, activeTab.lookupFor);
  }, [activeTab, draftFilters]);

  const allItems = useMemo(() => {
    if (!activeTab) return [];
    return mergeGroupItems(activeTab.allItems, draftFilters, activeTab.lookupFor);
  }, [activeTab, draftFilters]);

  const isNarrowedByOtherFacets = useMemo(() => {
    if (!activeTab) return false;
    const hasOtherApplied = selectedFilters.some(
      (f) => !f.startsWith(`${activeTab.lookupFor}:`)
    );
    return hasOtherApplied && allItems.length > scopedItems.length;
  }, [activeTab, selectedFilters, allItems.length, scopedItems.length]);

  const draftSet = useMemo(() => new Set(draftFilters), [draftFilters]);

  const { visibleItems, outsideMatchItems } = useMemo(() => {
    const query = search.trim().toLowerCase();
    const baseList =
      showAllValues || !isNarrowedByOtherFacets ? allItems : scopedItems;

    const matchQuery = (item: FilterOption) =>
      !query || item.label.toLowerCase().includes(query);

    const matched = baseList.filter(matchQuery);
    // Pin checked items to the top while preserving alphabetical order within each group.
    matched.sort((a, b) => {
      const aChecked = draftSet.has(a.value) ? 0 : 1;
      const bChecked = draftSet.has(b.value) ? 0 : 1;
      if (aChecked !== bChecked) return aChecked - bChecked;
      return a.label.localeCompare(b.label);
    });

    // When searching in scoped mode, still surface matching values from the full list below
    // so users never have to clear filters just to find another host/container/namespace.
    let extra: FilterOption[] = [];
    if (query && !showAllValues && isNarrowedByOtherFacets) {
      const inVisible = new Set(matched.map((i) => i.value));
      extra = allItems.filter(
        (item) => !inVisible.has(item.value) && matchQuery(item)
      );
    }

    return { visibleItems: matched, outsideMatchItems: extra };
  }, [
    search,
    showAllValues,
    isNarrowedByOtherFacets,
    allItems,
    scopedItems,
    draftSet
  ]);

  const toggleFilter = (value: string, checked: boolean) => {
    setDraftFilters((prev) => {
      if (checked) {
        return prev.includes(value) ? prev : [...prev, value];
      }
      return prev.filter((item) => item !== value);
    });
  };

  const selectAllVisible = () => {
    const toAdd = visibleItems.map((i) => i.value);
    setDraftFilters((prev) => {
      const next = new Set(prev);
      for (const v of toAdd) next.add(v);
      return Array.from(next);
    });
  };

  const clearActiveEntity = () => {
    if (!activeTab) return;
    const prefix = `${activeTab.lookupFor}:`;
    setDraftFilters((prev) => prev.filter((f) => !f.startsWith(prefix)));
  };

  const hasFilterChanges = useMemo(() => {
    if (draftFilters.length !== selectedFilters.length) return true;
    return selectedFilters.some((value) => !draftSet.has(value));
  }, [draftFilters.length, selectedFilters, draftSet]);

  const countForGroup = (lookupFor: string) => {
    const prefix = `${lookupFor}:`;
    return draftFilters.filter((f) => f.startsWith(prefix)).length;
  };

  const activeSelectedCount = activeTab ? countForGroup(activeTab.lookupFor) : 0;
  const allVisibleSelected =
    visibleItems.length > 0 && visibleItems.every((i) => draftSet.has(i.value));

  const applyAndClose = () => {
    onFiltersChange(draftFilters);
    setOpened(false);
  };

  const applyButtonLabel =
    draftFilters.length === 0 && selectedFilters.length > 0
      ? "Clear filters"
      : draftFilters.length > 0
        ? `Apply (${draftFilters.length})`
        : "Apply filters";

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="bottom-start"
      shadow="lg"
      width={580}
      radius="md"
    >
      <Popover.Target>
        <button
          type="button"
          className={`icon-btn ${selectedFilters.length > 0 ? "active-accent" : ""}`}
          onClick={() => setOpened((prev) => !prev)}
          disabled={disabled}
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
          <div className="filter-entities" role="tablist" aria-label="Filter dimensions">
            {entityTabs.map((tab) => {
              const cnt = countForGroup(tab.lookupFor);
              const isActive = tab.lookupFor === activeEntity;
              return (
                <button
                  key={tab.lookupFor}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`filter-entity ${isActive ? "active" : ""}`}
                  onClick={() => {
                    setActiveEntity(tab.lookupFor);
                    setSearch("");
                    setShowAllValues(false);
                  }}
                >
                  <span>{tab.group}</span>
                  {cnt > 0 ? (
                    <Badge size="xs" variant="filled">
                      {cnt}
                    </Badge>
                  ) : (
                    <span className="filter-entity-total">
                      {tab.allItems.length}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="filter-values">
            <TextInput
              ref={searchRef}
              aria-label={`Search ${activeTab?.group.toLowerCase() ?? "filter"} values`}
              placeholder={`Search ${activeTab?.group.toLowerCase() ?? "values"}…`}
              size="xs"
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && hasFilterChanges) {
                  event.preventDefault();
                  applyAndClose();
                }
              }}
              leftSection={<Search size={13} />}
              rightSection={
                search ? (
                  <button
                    type="button"
                    className="filter-search-clear"
                    aria-label="Clear filter search"
                    onClick={() => setSearch("")}
                  >
                    <X size={12} />
                  </button>
                ) : loading ? (
                  <Loader size={12} />
                ) : null
              }
            />

            <div className="filter-list-header">
              <div className="filter-list-meta">
                {isNarrowedByOtherFacets ? (
                  <div className="filter-scope-toggle" role="group" aria-label="Value scope">
                    <button
                      type="button"
                      className={`filter-scope-btn ${!showAllValues ? "active" : ""}`}
                      onClick={() => setShowAllValues(false)}
                    >
                      Matching ({scopedItems.length})
                    </button>
                    <button
                      type="button"
                      className={`filter-scope-btn ${showAllValues ? "active" : ""}`}
                      onClick={() => setShowAllValues(true)}
                    >
                      All ({allItems.length})
                    </button>
                  </div>
                ) : (
                  <span className="filter-list-count">
                    {visibleItems.length}{" "}
                    {visibleItems.length === 1 ? "value" : "values"}
                  </span>
                )}
              </div>
              <div className="filter-list-quick-actions">
                {visibleItems.length > 0 &&
                !allVisibleSelected &&
                (Boolean(search.trim()) || visibleItems.length <= 25) ? (
                  <button
                    type="button"
                    className="filter-link-btn"
                    onClick={selectAllVisible}
                  >
                    Select {search.trim() ? "matching" : "all"} ({visibleItems.length})
                  </button>
                ) : null}
                {activeSelectedCount > 0 ? (
                  <button
                    type="button"
                    className="filter-link-btn"
                    onClick={clearActiveEntity}
                  >
                    Clear {activeTab?.group.toLowerCase()} ({activeSelectedCount})
                  </button>
                ) : null}
              </div>
            </div>

            <div className="filter-list">
              {visibleItems.map((item) => {
                const checked = draftSet.has(item.value);
                return (
                  <label
                    key={item.value}
                    className={`filter-item ${checked ? "selected" : ""}`}
                  >
                    <Checkbox
                      size="xs"
                      checked={checked}
                      onChange={(event) =>
                        toggleFilter(item.value, event.currentTarget.checked)
                      }
                    />
                    <span
                      className="mono filter-item-label"
                      title={item.label}
                    >
                      {item.label}
                    </span>
                  </label>
                );
              })}

              {outsideMatchItems.length > 0 ? (
                <>
                  <div className="filter-list-divider">
                    Outside active filters ({outsideMatchItems.length})
                  </div>
                  {outsideMatchItems.map((item) => {
                    const checked = draftSet.has(item.value);
                    return (
                      <label
                        key={item.value}
                        className={`filter-item filter-item-outside ${checked ? "selected" : ""}`}
                      >
                        <Checkbox
                          size="xs"
                          checked={checked}
                          onChange={(event) =>
                            toggleFilter(item.value, event.currentTarget.checked)
                          }
                        />
                        <span
                          className="mono filter-item-label"
                          title={item.label}
                        >
                          {item.label}
                        </span>
                      </label>
                    );
                  })}
                </>
              ) : null}

              {visibleItems.length === 0 && outsideMatchItems.length === 0 ? (
                <div className="filter-empty-state">
                  {loading
                    ? "Loading filter values…"
                    : entityTabs.length === 0
                      ? "No filter dimensions available in this time range"
                      : "No matching values"}
                </div>
              ) : null}
            </div>

            {draftFilters.length > 0 ? (
              <div className="filter-draft-chips" aria-label="Selected filters">
                {draftFilters.map((val) => {
                  const { keyLabel, val: label } = formatFilterChip(val);
                  return (
                    <span key={val} className="filter-draft-chip">
                      <span className="filter-chip-key">{keyLabel}:</span>
                      <span className="mono">{label}</span>
                      <button
                        type="button"
                        className="filter-chip-remove"
                        aria-label={`Remove ${val}`}
                        onClick={() => toggleFilter(val, false)}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : null}

            <div className="filter-actions">
              <button
                type="button"
                className="search-reset"
                onClick={() => setDraftFilters([])}
                disabled={draftFilters.length === 0}
              >
                Clear all
              </button>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Button
                  size="xs"
                  variant="subtle"
                  color="gray"
                  onClick={() => {
                    setDraftFilters(selectedFilters);
                    setOpened(false);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  size="xs"
                  onClick={applyAndClose}
                  disabled={!hasFilterChanges}
                >
                  {applyButtonLabel}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </Popover.Dropdown>
    </Popover>
  );
}

export default FilterPopover;
