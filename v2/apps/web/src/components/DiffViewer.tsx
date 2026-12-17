import type { DiffResponse } from "@tiers/contracts";

interface DiffViewerProps {
  diff: DiffResponse | null;
  loading: boolean;
}

function classifyLine(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git")) {
    return "diff-line diff-line-hdr";
  }
  if (line.startsWith("@@")) {
    return "diff-line diff-line-hunk";
  }
  if (line.startsWith("+")) {
    return "diff-line diff-line-add";
  }
  if (line.startsWith("-")) {
    return "diff-line diff-line-del";
  }
  return "diff-line";
}

export function DiffViewer({ diff, loading }: DiffViewerProps) {
  if (loading) {
    return <div className="empty-state">正在计算 Git Diff...</div>;
  }

  if (!diff || (diff.files.length === 0 && !diff.patch.trim())) {
    return <div className="empty-state">所选快照之间没有代码差异。</div>;
  }

  const lines = diff.patch.split("\n");
  const maxLines = 4000;
  const visibleLines = lines.slice(0, maxLines);

  return (
    <div className="diff-container">
      <div className="diff-file-strip">
        <span className="num" style={{ fontWeight: 600 }}>
          {diff.files.length} files
        </span>
        {diff.files.map((f) => (
          <span key={f.path} className="mono">
            {f.path}{" "}
            <span className="status-ok">+{f.insertions}</span>{" "}
            <span className="status-danger">-{f.deletions}</span>
          </span>
        ))}
      </div>
      <div className="diff-pre scroller" style={{ maxHeight: "calc(100dvh - 285px)" }}>
        {visibleLines.map((line, idx) => (
          <div key={idx} className={classifyLine(line)}>
            {line || " "}
          </div>
        ))}
        {lines.length > maxLines && (
          <div className="diff-line muted" style={{ paddingTop: 8 }}>
            ... diff truncated at {maxLines} lines ({lines.length} total)
          </div>
        )}
      </div>
    </div>
  );
}
