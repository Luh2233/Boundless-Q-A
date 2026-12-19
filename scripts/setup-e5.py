"""Fetch the optional local E5 assets. Does not read any application documents."""
import hashlib
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1] / 'server' / 'data' / 'models' / 'e5'
BASE = 'https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/'
FILES = [
    ('tokenizer.json', 'tokenizer.json', '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39'),
    ('onnx/model_quantized.onnx', 'model.onnx', 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193'),
]


def digest(source):
    checksum = hashlib.sha256()
    with source.open('rb') as stream:
        for part in iter(lambda: stream.read(1024 * 1024), b''):
            checksum.update(part)
    return checksum.hexdigest()


def install():
    ROOT.mkdir(parents=True, exist_ok=True)
    for remote, name, expected in FILES:
        path = ROOT / name
        if path.exists() and digest(path) == expected:
            print('Verified', name)
            continue
        with NamedTemporaryFile(dir=ROOT, delete=False) as tmp:
            staging = Path(tmp.name)
        try:
            with urlopen(BASE + remote, timeout=90) as response, staging.open('wb') as out:
                for chunk in iter(lambda: response.read(1024 * 1024), b''):
                    out.write(chunk)
            if digest(staging) != expected:
                raise ValueError('Model checksum mismatch for ' + name)
            os.replace(staging, path)
            print('Installed', name)
        finally:
            staging.unlink(missing_ok=True)


if __name__ == '__main__':
    install()
