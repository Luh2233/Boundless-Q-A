"""Fetch the optional local E5 assets. Does not read any application documents."""
import hashlib
import os
import argparse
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


def install(root=ROOT, base=BASE, files=FILES):
    root.mkdir(parents=True, exist_ok=True)
    for remote, name, expected in files:
        path = root / name
        if path.exists() and digest(path) == expected:
            print('Verified', name)
            continue
        with NamedTemporaryFile(dir=root, delete=False) as tmp:
            staging = Path(tmp.name)
        try:
            with urlopen(base + remote, timeout=90) as response, staging.open('wb') as out:
                for chunk in iter(lambda: response.read(1024 * 1024), b''):
                    out.write(chunk)
            if digest(staging) != expected:
                raise ValueError('Model checksum mismatch for ' + name)
            os.replace(staging, path)
            print('Installed', name)
        finally:
            staging.unlink(missing_ok=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--reranker', action='store_true', help='Also install the optional BGE cross-encoder')
    args = parser.parse_args()
    install()
    if args.reranker:
        install(ROOT.parent / 'bge', 'https://huggingface.co/Xenova/bge-reranker-base/resolve/280bcc27a84e0b898c251e06fddb25171bd9b101/', [
            ('tokenizer.json', 'tokenizer.json', '48564c5c7d3fa64d85d95e65414a542385f88b0f128fd8d4163fd7a57f2be05c'),
            ('onnx/model_quantized.onnx', 'model.onnx', 'dd98f3e67837d23210a6b7550c08cced4f61845b940ac45be3565840a10f3244'),
        ])
