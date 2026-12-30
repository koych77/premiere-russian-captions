"""Build the small v4.0.0 installer after scripts/build.py. Pass the path to ISCC.exe."""
from pathlib import Path
import subprocess
import sys
import json

ROOT = Path(__file__).resolve().parents[1]
if json.loads((ROOT / 'release.json').read_text(encoding='utf-8-sig'))['version'] != '4.0.0':
    raise RuntimeError('Revalidate the runtime dependency before changing the web installer version')
out = ROOT / 'dist' / 'web'
out.mkdir(exist_ok=True, parents=True)
base = (ROOT / 'installer' / 'setup.iss').read_text(encoding='utf-8-sig').splitlines()
skip = ('Source: "..\\build\\payload\\runtime\\', 'Source: "..\\build\\payload\\models\\speakers\\')
patch = [line for line in base if not line.startswith(skip)]
assert len(patch) == len(base) - 2
script = ROOT / 'build' / 'panel-update.iss'
script.write_text('\n'.join(patch) + '\n', encoding='utf-8-sig')
for src, name in [(script, 'PanelUpdate'), (ROOT / 'installer' / 'web-400.iss', 'RussianCaptions-Setup')]:
    subprocess.run([sys.argv[1], '/Q', '/O' + str(out), '/F' + name, str(src)], check=True, cwd=ROOT)
