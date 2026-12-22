"""Offline multilingual E5 encoder. Requests and normalized vectors use JSON lines."""
import json
import os
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[2] / 'data' / 'models'
sys.path.insert(0, str(root / 'runtime'))
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

model = Path(sys.argv[1])
rerank = sys.argv[2:3] == ['rerank']
tokenizer = Tokenizer.from_file(str(model / 'tokenizer.json'))
tokenizer.enable_truncation(max_length=512)
tokenizer.enable_padding(pad_id=1, pad_token='<pad>')
options = ort.SessionOptions()
options.intra_op_num_threads = min(4, os.cpu_count() or 1)
session = ort.InferenceSession(str(model / 'model.onnx'), options, providers=['CPUExecutionProvider'])
names = [item.name for item in session.get_inputs()]

for line in sys.stdin.buffer:
    try:
        batch = json.loads(line)
        if rerank:
            batch = [tuple(pair) for pair in batch]
        items = tokenizer.encode_batch(batch)
        ids = np.asarray([x.ids for x in items], dtype=np.int64)
        mask = np.asarray([x.attention_mask for x in items], dtype=np.int64)
        feed = {'input_ids': ids, 'attention_mask': mask, 'token_type_ids': np.zeros_like(ids)}
        hidden = session.run(None, {key: feed[key] for key in names})[0]
        if rerank:
            print(json.dumps(hidden.reshape(-1).tolist(), allow_nan=False), flush=True)
            continue
        pooled = (hidden * mask[..., None]).sum(axis=1)
        pooled /= np.maximum(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-12)
        print(json.dumps(pooled.round(6).tolist(), allow_nan=False), flush=True)
    except Exception:
        print('null', flush=True)
