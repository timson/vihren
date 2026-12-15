import { buildFlamegraphUrl } from "./api";

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function buildExportFilename(
  service: string,
  start: string,
  ext: string
): string {
  const ts = start.replace(/[:\s]/g, "-").replace(/[^a-zA-Z0-9\-_]/g, "");
  const svc = service || "flamegraph";
  return `${svc}_${ts}.${ext}`;
}

export function triggerBackendDownload(
  params: {
    service: string;
    profileType?: string;
    start: string;
    end: string;
    stacksNum: number;
    filters: string[];
  },
  format: "svg" | "collapsed_file",
  filename: string
) {
  const url = buildFlamegraphUrl({ ...params, format });
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}
