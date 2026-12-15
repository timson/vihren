import { Download, FileCode, FileImage } from "lucide-react";

export type ExportBarProps = {
  onExportPng: () => void;
  onExportSvg: () => void;
  onExportCollapsed: () => void;
  disabled: boolean;
};

function ExportBar({
  onExportPng,
  onExportSvg,
  onExportCollapsed,
  disabled
}: ExportBarProps) {
  return (
    <div className="export-bar" role="group" aria-label="Export flamegraph">
      <button
        type="button"
        className="export-button"
        disabled={disabled}
        onClick={onExportPng}
        title="Export high-resolution PNG"
      >
        <FileImage size={13} aria-hidden="true" />
        PNG
      </button>
      <button
        type="button"
        className="export-button"
        disabled={disabled}
        onClick={onExportSvg}
        title="Export interactive SVG from server"
      >
        <FileCode size={13} aria-hidden="true" />
        SVG
      </button>
      <button
        type="button"
        className="export-button"
        disabled={disabled}
        onClick={onExportCollapsed}
        title="Export folded/collapsed stack file"
      >
        <Download size={13} aria-hidden="true" />
        Collapsed
      </button>
    </div>
  );
}

export default ExportBar;
