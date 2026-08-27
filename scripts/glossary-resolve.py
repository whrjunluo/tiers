#!/usr/bin/env python3
"""Discover one project glossary and load exact Markdown sections."""
from __future__ import annotations
import argparse, os, re, sys
from dataclasses import dataclass
from pathlib import Path
MARKER = re.compile(r"^\s*Ubiquitous Language:\s*(.+?)\s*$")
HEADING = re.compile(r"^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$")
FENCE = re.compile(r"^( {0,3})((?:`{3,})|(?:~{3,}))([^\n]*)$")
class GlossaryBlocked(Exception):
    def __init__(self, reason, detail, exit_code): self.reason, self.detail, self.exit_code = reason, detail, exit_code
@dataclass(frozen=True)
class MarkdownHeading:
    level: int; title: str; line: int; start: int; end: int
def _blocked(reason, detail, exit_code): return GlossaryBlocked(reason, detail, exit_code)
def _resolve_path(path, *, strict, reason, detail, exit_code):
    try: return path.resolve(strict=strict)
    except (OSError, RuntimeError) as exc: raise _blocked(reason, f"{detail}: {exc}", exit_code) from exc
def _expand_declared_path(declared, *, detail):
    try: return Path(declared).expanduser()
    except RuntimeError as exc: raise _blocked("glossary-target-unavailable", f"{detail}: {exc}", 4) from exc
def _read_lines(path, *, reason, detail, exit_code):
    try: return path.read_text(encoding="utf-8").splitlines(keepends=True)
    except UnicodeDecodeError as exc: raise _blocked(reason, f"{detail}: {exc}", exit_code) from exc
    except OSError as exc: raise _blocked(reason, f"{detail}: {exc}", exit_code) from exc
def _outside_fences(lines):
    fence = None
    for index, line in enumerate(lines):
        match = FENCE.match(line)
        if match:
            marker, suffix = match.group(2), match.group(3)
            current = marker[0]
            if fence is None: fence = current, len(marker)
            elif fence[0] == current and len(marker) >= fence[1] and suffix.strip() == "": fence = None
            yield index, line, False; continue
        yield index, line, fence is None
def _applicable_agents(repo, scope):
    repo = _resolve_path(repo, strict=True, reason="glossary-input-invalid", detail=str(repo), exit_code=5)
    scope = _resolve_path(scope, strict=True, reason="glossary-input-invalid", detail=str(scope), exit_code=5)
    scope_dir = scope if scope.is_dir() else scope.parent
    try: scope_dir.relative_to(repo)
    except ValueError as exc: raise _blocked("glossary-input-invalid", f"scope {scope_dir} is outside repo {repo}", 5) from exc
    directories=[]; current=scope_dir
    while True:
        directories.append(current)
        if current == repo: break
        current=current.parent
    return [d / "AGENTS.md" for d in reversed(directories) if (d / "AGENTS.md").is_file()]
def _entry_markers(entry):
    if not entry.is_file(): raise _blocked("glossary-input-invalid", f"knowledge entry unavailable: {entry}", 5)
    return [m.group(1).strip() for _, line, visible in _outside_fences(_read_lines(entry, reason="glossary-input-invalid", detail=str(entry), exit_code=5)) if visible and (m := MARKER.match(line.rstrip("\n")))]
def _canonical_target(entry, declared):
    candidate=_expand_declared_path(declared, detail=f"{entry} declares unavailable target {declared}"); candidate = entry.parent / candidate if not candidate.is_absolute() else candidate
    canonical=_resolve_path(candidate, strict=False, reason="glossary-target-unavailable", detail=f"{entry} declares unavailable target {candidate}", exit_code=4)
    if not canonical.is_file() or not os.access(canonical, os.R_OK): raise _blocked("glossary-target-unavailable", f"{entry} declares unavailable target {canonical}", 4)
    return _resolve_path(canonical, strict=True, reason="glossary-target-unavailable", detail=f"{entry} declares unavailable target {canonical}", exit_code=4)
def _markdown_headings(source):
    lines=_read_lines(source, reason="glossary-target-unavailable", detail=str(source), exit_code=4); raw=[]
    for index,line,visible in _outside_fences(lines):
        if visible and (m:=HEADING.match(line.rstrip("\n"))): raw.append((index,len(m.group(1)),m.group(2).strip()))
    headings=[]
    for position,(start,level,title) in enumerate(raw):
        end=len(lines)
        for next_start,next_level,_ in raw[position+1:]:
            if next_level <= level: end=next_start; break
        headings.append(MarkdownHeading(level,title,start+1,start,end))
    return lines, headings
def discover(repo, scope, explicit_entries):
    entries=_applicable_agents(repo,scope); entries.extend(_resolve_path(e, strict=False, reason="glossary-input-invalid", detail=str(e), exit_code=5) for e in explicit_entries); entries=list(dict.fromkeys(entries)); declarations=[]
    for entry in entries: declarations.extend((entry,m) for m in _entry_markers(entry))
    if not declarations: raise _blocked("glossary-declaration-missing", "no applicable `Ubiquitous Language:` declaration", 2)
    targets={_canonical_target(e,d) for e,d in declarations}
    if len(targets)!=1: raise _blocked("glossary-authority-conflict", ", ".join(str(p) for p in sorted(targets)), 3)
    source=next(iter(targets)); _,headings=_markdown_headings(source); print(f"SOURCE: {source}")
    for h in headings: print(f"HEADING: {h.level}|{h.title}|{h.line}")
    return 0
def load_sections(source, requested):
    source=_resolve_path(source, strict=False, reason="glossary-target-unavailable", detail=str(source), exit_code=4)
    if not source.is_file() or not os.access(source,os.R_OK): raise _blocked("glossary-target-unavailable",str(source),4)
    lines,headings=_markdown_headings(source); selected=[]
    for title in requested:
        matches=[h for h in headings if h.title==title]
        if len(matches)!=1: raise _blocked("glossary-section-missing",f"{title}: found {len(matches)} exact headings",6)
        selected.append(matches[0])
    print("\n\n".join("".join(lines[h.start:h.end]).rstrip() for h in selected)); return 0
def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__); commands=parser.add_subparsers(dest="command",required=True)
    d=commands.add_parser("discover"); d.add_argument("--repo",required=True,type=Path); d.add_argument("--scope",required=True,type=Path); d.add_argument("--entry",action="append",default=[],type=Path)
    l=commands.add_parser("load"); l.add_argument("--source",required=True,type=Path); l.add_argument("--section",required=True,action="append")
    args=parser.parse_args(argv)
    try: return discover(args.repo,args.scope,args.entry) if args.command=="discover" else load_sections(args.source,args.section)
    except GlossaryBlocked as exc: print(f"BLOCKED {exc.reason}: {exc.detail}",file=sys.stderr); return exc.exit_code
if __name__ == "__main__": raise SystemExit(main())
