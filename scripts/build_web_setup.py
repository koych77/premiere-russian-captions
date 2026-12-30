"""Build the compact installer after scripts/build.py. Pass the path to ISCC.exe."""
from pathlib import Path
import subprocess
import sys
import json
import hashlib

ROOT = Path(__file__).resolve().parents[1]
if json.loads((ROOT / 'release.json').read_text(encoding='utf-8-sig'))['version'] != '4.0.1':
    raise RuntimeError('Revalidate the runtime dependency before changing the web installer version')
out = ROOT / 'dist' / 'web'
out.mkdir(exist_ok=True, parents=True)
base = (ROOT / 'installer' / 'setup.iss').read_text(encoding='utf-8-sig').splitlines()
skip = ('Source: "..\\build\\payload\\runtime\\', 'Source: "..\\build\\payload\\models\\speakers\\')
patch = [line for line in base if not line.startswith(skip)]
assert len(patch) == len(base) - 2
script = ROOT / 'build' / 'panel-update.iss'
script.write_text('\n'.join(patch) + '\n', encoding='utf-8-sig')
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
for src, name in [(script, 'PanelUpdate'), (ROOT / 'installer' / 'web.iss', 'RussianCaptions-Setup')]:
    subprocess.run([sys.argv[1], '/Q', '/O' + str(out), '/F' + name, str(src)], check=True, cwd=ROOT)
