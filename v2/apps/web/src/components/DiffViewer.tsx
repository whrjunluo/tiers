import { useMemo, useState } from "react";
import type { DiffFileEntry, DiffResponse } from "@tiers/contracts";

interface ParsedDiffLine {
  kind: "hdr" | "hunk" | "add" | "del" | "ctx";
  text: string;
  oldLine: number | null;
  newLine: number | null;
  lineNumber: number | null;
}

interface ParsedFileSection {
  path: string;
  entry?: DiffFileEntry;
  lines: ParsedDiffLine[];
}

export interface InlineDiffComment {
  id: string;
  filePath: string;
  lineNumber: number | null;
  linePreview: string;
  comment: string;
}

interface DiffViewerProps {
  diff: DiffResponse | null;
  loading: boolean;
  onSendCommentsToThread?: (promptText: string) => void;
}

function parsePatchByFile(
  patch: string,
  files: DiffFileEntry[],
): ParsedFileSection[] {
  const entryMap = new Map<string, DiffFileEntry>();
  for (const f of files) entryMap.set(f.path, f);

  const rawLines = patch.split("\n");
  const sections: ParsedFileSection[] = [];
  let current: ParsedFileSection | null = null;
  let oldNum = 0;
  let newNum = 0;

  for (const line of rawLines) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const filePath = match?.[2] ?? match?.[1] ?? "unknown";
      current = {
        path: filePath,
        entry: entryMap.get(filePath),
        lines: [{ kind: "hdr", text: line, oldLine: null, newLine: null, lineNumber: null }],
      };
      sections.push(current);
      oldNum = 0;
      newNum = 0;
      continue;
    }

    if (!current) {
      if (!line.trim()) continue;
      current = {
        path: files[0]?.path ?? "patch",
        entry: files[0],
        lines: [],
      };
      sections.push(current);
    }

    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("index ") || line.startsWith("new file mode") || line.startsWith("deleted file mode")) {
      current.lines.push({ kind: "hdr", text: line, oldLine: null, newLine: null, lineNumber: null });
      continue;
    }

    const hunkMatch = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunkMatch) {
      oldNum = Number.parseInt(hunkMatch[1] ?? "1", 10);
      newNum = Number.parseInt(hunkMatch[2] ?? "1", 10);
      current.lines.push({ kind: "hunk", text: line, oldLine: null, newLine: null, lineNumber: null });
      continue;
    }

    if (line.startsWith("+")) {
      const n = newNum;
      newNum += 1;
      current.lines.push({ kind: "add", text: line, oldLine: null, newLine: n, lineNumber: n });
    } else if (line.startsWith("-")) {
      const o = oldNum;
      oldNum += 1;
      current.lines.push({ kind: "del", text: line, oldLine: o, newLine: null, lineNumber: o });
    } else {
      const o = oldNum;
      const n = newNum;
      oldNum += 1;
      newNum += 1;
      current.lines.push({ kind: "ctx", text: line, oldLine: o, newLine: n, lineNumber: n });
    }
  }

  return sections;
}

export function DiffViewer({
  diff,
  loading,
  onSendCommentsToThread,
}: DiffViewerProps) {
  const [filterText, setFilterText] = useState("");
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [comments, setComments] = useState<InlineDiffComment[]>([]);
  const [draftTarget, setDraftTarget] = useState<{
    key: string;
    filePath: string;
    lineNumber: number | null;
    linePreview: string;
  } | null>(null);
  const [draftText, setDraftText] = useState("");

  const sections = useMemo(() => {
    if (!diff) return [];
    return parsePatchByFile(diff.patch, diff.files);
  }, [diff]);

  const filteredSections = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return sections.filter((sec) =>
      q ? sec.path.toLowerCase().includes(q) : true,
    );
  }, [sections, filterText]);

  const visibleSections = useMemo(() => {
    if (selectedFile) {
      const exact = filteredSections.filter((s) => s.path === selectedFile);
      if (exact.length > 0) return exact;
    }
    return filteredSections;
  }, [filteredSections, selectedFile]);

  if (loading) {
    return <div className="empty-state">正在计算 Git Diff...</div>;
  }

  if (!diff || (diff.files.length === 0 && !diff.patch.trim())) {
    return <div className="empty-state">所选快照之间没有代码差异。</div>;
  }

  const handleAddComment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftTarget || !draftText.trim()) return;
    setComments((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        filePath: draftTarget.filePath,
        lineNumber: draftTarget.lineNumber,
        linePreview: draftTarget.linePreview,
        comment: draftText.trim(),
      },
    ]);
    setDraftTarget(null);
    setDraftText("");
  };

  const handleSendToAgent = () => {
    if (!onSendCommentsToThread || comments.length === 0) return;
    const formatted = [
      "Please address the following inline diff review comments:",
      ...comments.map(
        (c, idx) =>
          `${idx + 1}. \`${c.filePath}${c.lineNumber ? `:${c.lineNumber}` : ""}\`: ${c.comment}\n   Context: \`${c.linePreview.trim().slice(0, 120)}\``,
      ),
    ].join("\n\n");
    onSendCommentsToThread(formatted);
    setComments([]);
  };

  const maxTotalLines = 3500;
  let renderedCount = 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {comments.length > 0 && (
        <div className="diff-comment-bar">
          <span style={{ fontSize: 12, fontWeight: 500 }}>
            待处理行内批注 (<span className="num">{comments.length}</span>)
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setComments([])}
            >
              清空
            </button>
            {onSendCommentsToThread && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={handleSendToAgent}
              >
                发给 Agent 修改
              </button>
            )}
          </div>
        </div>
      )}

      <div className="diff-workbench">
        <aside className="diff-files-panel" aria-label="Changed files">
          <div className="diff-files-header">
            <input
              type="search"
              className="input input-inline"
              style={{ width: "100%" }}
              placeholder={`筛选文件 (${diff.files.length})...`}
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
          </div>
          <div className="diff-files-list scroller">
            <button
              type="button"
              className={`diff-file-btn${selectedFile === null ? " active" : ""}`}
              onClick={() => setSelectedFile(null)}
            >
              <span>全部文件</span>
              <span className="muted num">{filteredSections.length}</span>
            </button>
            {diff.files
              .filter((f) =>
                filterText.trim()
                  ? f.path.toLowerCase().includes(filterText.trim().toLowerCase())
                  : true,
              )
              .map((f) => (
                <button
                  key={f.path}
                  type="button"
                  className={`diff-file-btn${selectedFile === f.path ? " active" : ""}`}
                  title={f.path}
                  onClick={() =>
                    setSelectedFile((prev) => (prev === f.path ? null : f.path))
                  }
                >
                  <span className="diff-file-name mono">{f.path}</span>
                  <span className="num" style={{ fontSize: 10, flexShrink: 0 }}>
                    <span className="status-ok">+{f.insertions}</span>{" "}
                    <span className="status-danger">-{f.deletions}</span>
                  </span>
                </button>
              ))}
          </div>
        </aside>

        <div className="diff-container diff-code-panel">
          <div className="diff-pre scroller" style={{ maxHeight: "calc(100dvh - 300px)" }}>
            {visibleSections.map((sec) => {
              if (renderedCount >= maxTotalLines) return null;
              return (
                <div key={sec.path}>
                  <div className="diff-file-strip">
                    <strong className="mono">{sec.path}</strong>
                    {sec.entry && (
                      <span className="num">
                        <span className="status-ok">+{sec.entry.insertions}</span>{" "}
                        <span className="status-danger">-{sec.entry.deletions}</span>
                      </span>
                    )}
                  </div>
                  {sec.lines.map((line, idx) => {
                    if (renderedCount >= maxTotalLines) return null;
                    renderedCount += 1;
                    const lineKey = `${sec.path}:${idx}`;
                    const lineClass =
                      line.kind === "hdr"
                        ? "diff-line diff-line-hdr"
                        : line.kind === "hunk"
                          ? "diff-line diff-line-hunk"
                          : line.kind === "add"
                            ? "diff-line diff-line-add"
                            : line.kind === "del"
                              ? "diff-line diff-line-del"
                              : "diff-line";
                    const canComment =
                      line.kind === "add" || line.kind === "del" || line.kind === "ctx";
                    const lineComments = comments.filter(
                      (c) =>
                        c.filePath === sec.path &&
                        c.lineNumber === line.lineNumber &&
                        c.linePreview === line.text,
                    );

                    return (
                      <div key={lineKey}>
                        <div className={`${lineClass} diff-row`}>
                          {canComment ? (
                            <button
                              type="button"
                              className="diff-comment-trigger"
                              title="对此行添加批注"
                              onClick={() => {
                                setDraftTarget({
                                  key: lineKey,
                                  filePath: sec.path,
                                  lineNumber: line.lineNumber,
                                  linePreview: line.text,
                                });
                                setDraftText("");
                              }}
                            >
                              +
                            </button>
                          ) : (
                            <span className="diff-gutter-spacer" />
                          )}
                          <span className="diff-lnum num">
                            {line.oldLine ?? ""}
                          </span>
                          <span className="diff-lnum num">
                            {line.newLine ?? ""}
                          </span>
                          <span className="diff-code-text">{line.text || " "}</span>
                        </div>

                        {lineComments.map((c) => (
                          <div key={c.id} className="diff-inline-comment">
                            <span>
                              <strong>
                                {c.filePath}
                                {c.lineNumber ? `:${c.lineNumber}` : ""}
                              </strong>{" "}
                              — {c.comment}
                            </span>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() =>
                                setComments((prev) =>
                                  prev.filter((item) => item.id !== c.id),
                                )
                              }
                            >
                              删除
                            </button>
                          </div>
                        ))}

                        {draftTarget?.key === lineKey && (
                          <form
                            onSubmit={handleAddComment}
                            className="diff-inline-composer"
                          >
                            <input
                              className="input"
                              autoFocus
                              placeholder={`批注 ${sec.path}${line.lineNumber ? `:${line.lineNumber}` : ""}...`}
                              value={draftText}
                              onChange={(e) => setDraftText(e.target.value)}
                            />
                            <button type="submit" className="btn btn-sm btn-primary">
                              添加
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setDraftTarget(null)}
                            >
                              取消
                            </button>
                          </form>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {renderedCount >= maxTotalLines && (
              <div className="diff-line muted" style={{ paddingTop: 8 }}>
                ... diff truncated at {maxTotalLines} lines (click a file on the left to inspect individually)
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
