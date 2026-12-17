"""Build the standalone skill from the current working tree (Python stdlib only)."""
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / 'dist/dev-workflow.zip'
LIMIT = 10 * 1024 * 1024
FILES = '''LICENSE LICENSES/collaborating-skills-MIT.txt LICENSES/grill-me-MIT.txt
bin/doctor scripts/confirmation_contract.py scripts/platform_review_contract.py
scripts/external_agent.py scripts/glossary-resolve.py scripts/codegraph-judge.sh
scripts/lib.sh scripts/learnings.sh scripts/dependency-doctor.sh scripts/workflow-state.sh
templates/workflow-state.yaml templates/LEARNINGS.md assets/kimi-readonly-reviewer.md
skills/grill-me/SKILL.md skills/grilling/SKILL.md skills/external-agent/SKILL.md'''.split()


def build():
    entries = {name: ROOT / name for name in FILES}
    skill = ROOT / 'skills/dev-workflow'
    entries['SKILL.md'] = skill / 'SKILL.md'
    for name in ('concept-brief', 'design-lenses', 'ubiquitous-language', 'workflow-policy'):
        relative = f'references/{name}.md'
        entries[relative] = skill / relative
    if len(entries) > 200 or sum(p.stat().st_size for p in entries.values()) > LIMIT:
        raise ValueError('skill exceeds 200 files or 10 MiB unpacked')
    buf = BytesIO()
    with ZipFile(buf, 'w') as archive:
        for name, path in sorted(entries.items()):
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = (path.stat().st_mode & 0xffff) << 16
            archive.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED)
    if buf.tell() > LIMIT:
        raise ValueError('zip exceeds 10 MiB')
    OUTPUT.parent.mkdir(exist_ok=True)
    OUTPUT.write_bytes(buf.getvalue())
    print(OUTPUT)


if __name__ == '__main__':
    build()
