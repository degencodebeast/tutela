export type Segment =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "file"; label: string; path: string }
  | { t: "external"; label: string; href: string }
  | { t: "anchor"; label: string; id: string };

const TOKEN = /`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g;

/** Turns one markdown table cell into text, code and link segments. An escaped pipe inside code reads as a pipe. */
export function cellSegments(cell: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of cell.matchAll(TOKEN)) {
    if (m.index > last) out.push({ t: "text", v: cell.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: "code", v: m[1].replaceAll("\\|", "|") });
    else {
      const label = m[2] ?? "";
      const target = m[3] ?? "";
      if (target.startsWith("#")) out.push({ t: "anchor", label, id: target.slice(1) });
      else if (/^https?:\/\//.test(target)) out.push({ t: "external", label, href: target });
      else out.push({ t: "file", label, path: target });
    }
    last = m.index + m[0].length;
  }
  if (last < cell.length) out.push({ t: "text", v: cell.slice(last) });
  return out;
}

function splitRow(line: string): string[] {
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/);
  return cells.map((c) => c.trim());
}

/** The first table after a marker line: its header cells and its rows, with cell text left as written. */
export function tableAfter(markdown: string, marker: string): { header: string[]; rows: string[][] } {
  const lines = markdown.split("\n");
  const at = lines.findIndex((l) => l.startsWith(marker));
  if (at < 0) throw new Error(`marker not found: ${marker}`);
  let i = at + 1;
  while (i < lines.length && !(lines[i] ?? "").startsWith("|")) i++;
  const header = splitRow(lines[i] ?? "");
  const rows: string[][] = [];
  for (i += 2; i < lines.length && (lines[i] ?? "").startsWith("|"); i++) rows.push(splitRow(lines[i] ?? ""));
  return { header, rows };
}
