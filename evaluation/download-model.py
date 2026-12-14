"""Download the evaluated revision; never select latest or upload dataset content."""
import argparse
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.environ.setdefault('HF_HOME', str(ROOT / '.cache' / 'huggingface'))
LOCKS = {'wolf': 'model-lock.wolf.json', 'horizon': 'model-lock.horizon.json',
         'prompt-guard': 'model-lock.json'}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model', choices=LOCKS, nargs='?', default='wolf')
    args = parser.parse_args()
    info = json.loads((ROOT / LOCKS[args.model]).read_text(encoding='utf-8'))
    from huggingface_hub import snapshot_download
    snapshot_download(repo_id=info['model_id'], revision=info['revision'],
                      local_dir=ROOT / info['local_path'],
                      allow_patterns=['*.json', '*.safetensors', '*.model', '*.txt', '*.md'],
                      ignore_patterns=['onnx/*', 'onnx/**'])
    print(json.dumps({'model': info['model_id'], 'revision': info['revision'],
                      'status': 'downloaded'}))

if __name__ == '__main__':
    main()
