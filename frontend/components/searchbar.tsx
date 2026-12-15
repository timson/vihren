import type { RefObject } from "react";
import { Search } from "lucide-react";

type SearchBarProps = {
  value: string;
  onChange: (value: string) => void;
  onReset: () => void;
  onSubmit: (value: string) => void;
  inputRef?: RefObject<HTMLInputElement>;
  matchCount?: number;
  matchedPercent?: number;
  useRegex?: boolean;
  onToggleRegex?: () => void;
  regexError?: string | null;
};

function SearchBar({
  value,
  onChange,
  onReset,
  onSubmit,
  inputRef,
  matchCount,
  matchedPercent,
  useRegex = false,
  onToggleRegex,
  regexError
}: SearchBarProps) {
  const hasQuery = value.trim().length > 0;
  const showBadge =
    hasQuery &&
    !regexError &&
    typeof matchCount === "number" &&
    typeof matchedPercent === "number";

  return (
    <div className={`search-inline ${regexError ? "has-error" : ""}`}>
      <span className="search-icon-wrap" aria-hidden="true">
        <Search size={14} />
      </span>
      <input
        ref={inputRef}
        className="search-input"
        placeholder={
          useRegex
            ? "Regex search (e.g. json|malloc)"
            : "Search for functions or frames"
        }
        aria-label="Search for functions or frames"
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            onSubmit(value);
          } else if (event.key === "Escape" && value) {
            onReset();
          }
        }}
      />
      {regexError ? (
        <span className="search-match-badge empty" title={regexError}>
          Invalid regex
        </span>
      ) : showBadge ? (
        <span
          className={`search-match-badge ${matchCount === 0 ? "empty" : ""}`}
          title={`${matchCount} matching frames covering ${matchedPercent.toFixed(1)}% of view`}
        >
          {matchCount === 0
            ? "No matches"
            : `${matchedPercent.toFixed(1)}% · ${matchCount}`}
        </span>
      ) : !value ? (
        <kbd className="search-kbd" aria-hidden="true">
          /
        </kbd>
      ) : null}
      {onToggleRegex ? (
        <button
          type="button"
          className={`search-regex-btn ${useRegex ? "active" : ""}`}
          onClick={onToggleRegex}
          aria-pressed={useRegex}
          aria-label="Toggle regular expression search"
          title={useRegex ? "Regex search enabled" : "Enable regex search"}
        >
          .*
        </button>
      ) : null}
      {value ? (
        <button className="search-reset" type="button" onClick={onReset}>
          Reset
        </button>
      ) : null}
    </div>
  );
}

export default SearchBar;
