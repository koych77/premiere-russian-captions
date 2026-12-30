"""Build an isolated, relocatable Windows runtime and explicit release payload."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PANEL_FILES = ['index.html', 'style.css', 'core.js', 'editor-state.js', 'panel.js',
               'host.jsx',
               'runtime.js', 'release.json', 'updater.js', 'updates-ui.js', 'install-update.ps1']


def build(existing_packages=None, compact=False):
    if sys.version_info[:2] != (3, 11) or sys.platform != 'win32':
        raise RuntimeError('Build with 64-bit Python 3.11 on Windows')
    stage = ROOT / 'build' / 'payload'
    if stage.exists():
        raise RuntimeError('Use a fresh build/payload directory')
    stage.mkdir(parents=True)
    panel = stage / 'panel'
    panel.mkdir()
    for name in PANEL_FILES:
        shutil.copy2(ROOT / name, panel / name)
    for name in ['lib', 'presets', 'CSXS']:
        shutil.copytree(ROOT / name, panel / name)
    for name in ['transcribe.py', 'speakers.py', 'render_video.py', 'prepare.py']:
        shutil.copy2(ROOT / 'engine' / name, stage / name)
    for name in ['README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md']:
        shutil.copy2(ROOT / name, stage / name)
    runtime = stage / 'runtime'
    runtime.mkdir()
    archive = ROOT / 'build' / 'python-3.11.9-embed-amd64.zip'
    url = 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip'
    if not archive.exists():
        urllib.request.urlretrieve(url, archive)
    expected = '009d6bf7e3b2ddca3d784fa09f90fe54336d5b60f0e0f305c37f400bf83cfd3b'
    if hashlib.sha256(archive.read_bytes()).hexdigest() != expected:
        raise RuntimeError('Embedded Python download failed SHA-256 verification')
    with zipfile.ZipFile(archive) as z:
        z.extractall(runtime)
    (runtime / 'python311._pth').write_text('python311.zip\n.\nLib/site-packages\nimport site\n')
    shutil.copy2(Path(os.environ['WINDIR']) / 'System32' / 'msvcp140.dll', runtime)
    shutil.copytree(runtime, stage / 'bootstrap')
    shutil.copy2(ROOT / 'licenses' / '3D-Speaker-LICENSE', stage)
    shutil.copy2(ROOT / 'installer' / 'windows-wheels.json', stage)
    config = json.loads((ROOT / 'release.json').read_text(encoding='utf-8-sig'))
    files = json.loads((ROOT / 'installer' / 'model-files.json').read_text(encoding='utf-8-sig'))
    for item in files:
        item['url'] = f"https://huggingface.co/{config['modelRepository']}/resolve/{config['modelRevision']}/{item['name']}"
    (stage / 'model-files.json').write_text(json.dumps(files), encoding='utf-8')
    if compact:
        return
    packages = runtime / 'Lib' / 'site-packages'
    if existing_packages:
        shutil.copytree(existing_packages, packages, ignore=shutil.ignore_patterns('__pycache__', 'pip', 'pip-*', 'setuptools', 'setuptools-*', '_distutils_hack', 'pkg_resources', 'distutils-precedence.pth'))
    else:
        subprocess.run([sys.executable, '-m', 'pip', 'install', '--only-binary=:all:', '--no-compile',
                        '--target', str(packages), '-r', str(ROOT / 'installer' / 'requirements.lock')], check=True)
    subprocess.run([str(runtime / 'python.exe'), '-I', '-c',
                    'import av,ctranslate2,faster_whisper,numpy,sherpa_onnx;print("Portable runtime OK")'], check=True)
    from speaker_models import prepare
    prepare(stage / 'models' / 'speakers', ROOT / 'build' / 'speakers')
    statements = []
    for item in files:
        url = item['url']
        statements.append(f"  EnsureModelFile('{item['name']}', '{url}', '{item['sha256']}');")
    (ROOT / 'build' / 'model-downloads.iss').write_text('\n'.join(statements), encoding='utf-8')
    print('Payload ready:', stage)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--existing-packages', type=Path)
    parser.add_argument('--compact', action='store_true')
    args = parser.parse_args()
    build(args.existing_packages, args.compact)
