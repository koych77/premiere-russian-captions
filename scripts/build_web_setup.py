"""Build the compact installer after scripts/build.py. Pass the path to ISCC.exe."""
from pathlib import Path
import subprocess
import sys
import hashlib

ROOT = Path(__file__).resolve().parents[1]
out = ROOT / 'dist' / 'web'
out.mkdir(exist_ok=True, parents=True)
panel = ROOT / 'build' / 'payload' / 'panel'
checks = []
for file in sorted(panel.rglob('*')):
    if not file.is_file():
        continue
    rel = file.relative_to(panel)
    if (ROOT / rel).read_bytes() != file.read_bytes():
        raise RuntimeError(f'Stale file in panel payload: {rel}')
    digest = hashlib.sha256(file.read_bytes()).hexdigest()
    checks.append(f"      VerifyPanelFile('{rel}', '{digest}');")
(ROOT / 'build' / 'verify-panel.iss').write_text('\n'.join(checks), encoding='utf-8-sig')
subprocess.run([sys.argv[1], '/Q', '/O' + str(out), str(ROOT/'installer'/'web.iss')], check=True, cwd=ROOT)
