"""Prepare only missing speech components. Compatible with embedded CPython 3.11."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path, PurePosixPath
import argparse
import hashlib
import http.client
import json
import os
import shutil
import sys
import tarfile
import threading
import time
import urllib.request
import zipfile

BASE = Path(__file__).resolve().parent
CACHE = BASE / 'downloads'
PACKS = BASE / 'packs'
SPEECH = BASE / 'models' / 'large-v3-turbo'
VOICES = BASE / 'models' / 'speakers'
SHERPA = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/'
SPEAKER_FILES = [
    dict(name='embedding.onnx', size=39593762,
         url=SHERPA+'speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx',
         sha256='f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498'),
    dict(name='segmentation.tar.bz2', size=6958444,
         url=SHERPA+'speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2',
         sha256='24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488')]


def emit(kind, message, **values):
    print(json.dumps(dict(type=kind, message=message, **values), ensure_ascii=False), flush=True)


def sha(file):
    with file.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


class Progress:
    def __init__(self, items):
        self.total = sum(item['size'] for item in items)
        self.current = {}
        self.lock = threading.Lock()
        self.last = 0

    def report(self, item, position, message='Загрузка компонентов', force=False):
        with self.lock:
            self.current[item['name']] = position
            now = time.monotonic()
            if not force and now - self.last < .25:
                return
            self.last = now
            done = sum(self.current.values())
            emit('download', message, received=done, total=self.total,
                 percent=min(99, int(done*100/max(self.total, 1))))


def fetch_large(item, progress, part):
    # Write disjoint ranges into one file. Only committed ranges survive an interruption.
    index = part.with_suffix('.ranges')
    size = item['size']
    if index.is_file() and part.is_file():
        try:
            completed = json.loads(index.read_text('ascii'))
            if not 0 <= completed['prefix'] <= min(part.stat().st_size, size) or not isinstance(completed['done'], list):
                raise ValueError()
        except (ValueError, TypeError, KeyError):
            completed = {'prefix': 0, 'done': []}
    else:
        prefix = part.stat().st_size if part.exists() else 0
        completed = {'prefix': min(size, prefix), 'done': []}
    temp = index.with_suffix('.new')
    temp.write_text(json.dumps(completed), encoding='ascii')
    temp.replace(index)
    part.touch(exist_ok=True)
    chunk = 32 * 1024 * 1024
    spans = [(s, min(s+chunk, size)) for s in range(completed['prefix'], size, chunk)]
    amounts = {s: end-s for s, end in spans if s in completed['done']}
    guard = threading.Lock()
    def report():
        progress.report(item, completed['prefix']+sum(amounts.values()))
    report()

    def block(span):
        s, end = span
        if s in amounts:
            return
        pos = s
        for attempt in range(4):
            try:
                req = urllib.request.Request(item['url'], headers={
                    'Range': f'bytes={pos}-{end-1}', 'Accept-Encoding':'identity',
                    'User-Agent':'RussianCaptions/4.0'})
                with urllib.request.urlopen(req, timeout=30) as src, part.open('r+b') as dest:
                    if src.status != 206 or src.headers.get('Content-Range') != f'bytes {pos}-{end-1}/{size}':
                        raise ValueError('Сервер не поддерживает загрузку частями')
                    dest.seek(pos)
                    while pos < end:
                        data = src.read(min(256*1024, end-pos))
                        if not data:
                            raise OSError('Incomplete range')
                        dest.write(data)
                        pos += len(data)
                        with guard:
                            amounts[s] = pos-s
                            report()
                break
            except (OSError, http.client.HTTPException):
                if attempt == 3:
                    raise
                time.sleep(2**attempt)
        with guard:
            completed['done'].append(s)
            temp = index.with_suffix('.new')
            temp.write_text(json.dumps(completed), encoding='ascii')
            temp.replace(index)

    try:
        with ThreadPoolExecutor(4) as pool:
            list(pool.map(block, spans))
    except ValueError:
        with part.open('r+b') as f:
            f.truncate(completed['prefix'])
        index.unlink(missing_ok=True)
        return
    index.unlink(missing_ok=True)


def fetch(item, progress):
    part = CACHE / (item['sha256']+'.part')
    size = item['size']
    if size > 256*1024*1024:
        fetch_large(item, progress, part)
    for attempt in range(4):
        try:
            offset = part.stat().st_size if part.exists() else 0
            if offset > size:
                part.unlink()
                offset = 0
            progress.report(item, offset)
            if offset < size:
                headers = {'User-Agent': 'RussianCaptions/4.0', 'Accept-Encoding': 'identity'}
                if offset:
                    headers['Range'] = f'bytes={offset}-'
                request = urllib.request.Request(item['url'], headers=headers)
                with urllib.request.urlopen(request, timeout=35) as response:
                    if response.status == 200:
                        offset = 0
                    elif response.status != 206 or not response.headers.get('Content-Range','').startswith(f'bytes {offset}-'):
                        raise OSError('Некорректный диапазон данных')
                    with part.open('ab' if offset else 'wb') as target:
                        while chunk := response.read(256*1024):
                            if target.tell()+len(chunk) > size:
                                raise OSError('Превышен размер файла')
                            target.write(chunk)
                            progress.report(item, target.tell())
            if part.stat().st_size != size:
                raise OSError('Загрузка прервана')
            progress.report(item, size, 'Проверка файлов', True)
            if sha(part) != item['sha256']:
                part.unlink()
                raise OSError('Не совпала контрольная сумма')
            return part
        except (OSError, EOFError, http.client.HTTPException) as exc:
            if attempt == 3:
                raise RuntimeError(f"Не удалось загрузить {item['name']}. {exc}. Повторите для продолжения.") from exc
            progress.report(item, part.stat().st_size if part.exists() else 0, 'Возобновляю загрузку', True)
            time.sleep(2**attempt)


def unpack_wheel(wheel, destination):
    with zipfile.ZipFile(wheel) as archive:
        for member in archive.infolist():
            if member.is_dir():
                continue
            parts = PurePosixPath(member.filename).parts
            if not parts or '..' in parts or ':' in member.filename or '\\' in member.filename:
                raise ValueError('Некорректный путь пакета')
            if parts[0].endswith('.data'):
                if parts[1] not in ('purelib', 'platlib'):
                    continue
                parts = parts[2:]
            target = destination.joinpath(*parts)
            if not target.resolve().is_relative_to(destination.resolve()):
                raise ValueError('Путь за пределами папки пакета')
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(member) as source, target.open('wb') as out:
                shutil.copyfileobj(source, out, 512*1024)


def prepare(args):
    wheels = json.loads((BASE/'windows-wheels.json').read_text('utf-8-sig'))
    config = json.loads((BASE/'model-files.json').read_text('utf-8-sig'))
    groups = [g for g in ('base','speakers','cuda') if getattr(args, g) and not (PACKS/g/'.complete').exists()]
    files = [item for item in wheels if item['group'] in groups]
    for item in config:
        target = SPEECH/item['name']
        if not target.is_file() or target.stat().st_size != item['size']:
            files.append(item)
    if args.voices:
        for item in SPEAKER_FILES:
            target = VOICES/('segmentation.onnx' if item['name'].endswith('.bz2') else item['name'])
            if not target.is_file() or target.stat().st_size == 0:
                files.append(item)
    if not files:
        return
    progress = Progress(files)
    need = sum(max(0, f['size']-p.stat().st_size) if (p := CACHE/(f['sha256']+'.part')).exists() else f['size'] for f in files)
    need += sum(f['size']*2 for f in files if 'group' in f)
    if shutil.disk_usage(BASE).free < need+32*1024*1024:
        raise RuntimeError(f'Для подготовки освободите место на системном диске. Требуется {need/1e9:.1f} ГБ.')
    CACHE.mkdir(exist_ok=True)
    files.sort(key=lambda f: -f['size'])
    with ThreadPoolExecutor(4) as pool:
        pending = [(f, pool.submit(fetch, f, progress)) for f in files]
        for f, task in pending:
            source = task.result()
            if 'group' in f:
                continue
            if f['name'] == 'segmentation.tar.bz2':
                VOICES.mkdir(parents=True, exist_ok=True)
                with tarfile.open(source, 'r:bz2') as archive:
                    for key, name in [('model.onnx','segmentation.onnx'), ('LICENSE','SEGMENTATION-LICENSE')]:
                        data = archive.extractfile('sherpa-onnx-pyannote-segmentation-3-0/'+key).read()
                        tmp = VOICES/(name+'.new')
                        tmp.write_bytes(data)
                        tmp.replace(VOICES/name)
                source.unlink()
            else:
                folder = VOICES if f['name']=='embedding.onnx' else SPEECH
                folder.mkdir(parents=True, exist_ok=True)
                source.replace(folder/f['name'])
    for group in groups:
        emit('status', 'Подготовка библиотек')
        dest = PACKS/group
        dest.mkdir(parents=True, exist_ok=True)
        selected = [task.result() for f, task in pending if f.get('group')==group]
        for file in selected:
            unpack_wheel(file, dest)
        (dest/'.complete').write_text('1')
        for file in selected:
            file.unlink(missing_ok=True)


if __name__ == '__main__':
    import msvcrt
    sys.stdout.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser()
    for option in ['base','speakers','cuda','voices']:
        parser.add_argument('--'+option, action='store_true')
    args = parser.parse_args()
    try:
        with (BASE/'prepare.lock').open('a+b') as lock:
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                raise RuntimeError('Подготовка уже идёт в другой панели. Дождитесь её завершения.')
            prepare(args)
        emit('done','Компоненты готовы')
    except Exception as exc:
        emit('error',str(exc))
        sys.exit(1)
