#!/usr/bin/env bash
set -euo pipefail
# Run explicitly on the research computer. Never called by paid research.
root="$(cd "$(dirname "$0")/.." && pwd)"
target="${ROUTE_B12_HOME:-$HOME/.cache/route-b12}"
python="${ROUTE_B12_SETUP_PYTHON:-python3}"
"$python" -m venv "$target/venv"
p="$target/venv/bin/python"
if [[ "$(uname -s)" == Linux ]]; then
  "$p" -m pip install --disable-pip-version-check --index-url https://download.pytorch.org/whl/cpu 'torch==2.8.0'
else
  "$p" -m pip install --disable-pip-version-check 'torch==2.8.0'
fi
"$p" -m pip install --disable-pip-version-check 'transformers==4.57.1' 'huggingface-hub==0.36.0' 'Pillow==11.3.0' 'safetensors==0.6.2' 'sentencepiece==0.2.1' 'protobuf==6.32.1'
"$p" "$root/scripts/route-luna-local-vision.py" --model-dir "$target/model" install
"$p" "$root/scripts/route-luna-local-vision.py" --model-dir "$target/model" smoke
printf 'B12 local model ready at %s\n' "$target"
