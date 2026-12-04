#!/usr/bin/env python3
"""L31 phase 2: local-only SigLIP2 pass for the photo atlas (no hosted inference,
no image upload). Reuses the pinned B12 model (route-luna-local-vision.py).

stdin : {"prompts": [...2-24 strings], "images": [{"id": str, "data": base64}, ...<=256]}
stdout: {"model", "revision", "results": [{"id", "scores": [...], "embedding": base64 int8[768]}]}

The embedding is L2-normalised and quantised to int8 (x127); cosine similarity
of two photos is dot(a,b)/127^2. Scores are SigLIP sigmoid image-text scores.
"""
import argparse, base64, importlib.util, json, pathlib, sys

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("route_b12", HERE / "route-luna-local-vision.py")
b12 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b12)
MAX_INPUT = 64 * 1024 * 1024


def run(directory, request):
    prompts = request["prompts"]
    images = request["images"]
    if not isinstance(prompts, list) or not 2 <= len(prompts) <= 24 or any(not isinstance(x, str) or len(x) > 200 for x in prompts):
        raise ValueError("Invalid prompts")
    if not isinstance(images, list) or not 1 <= len(images) <= 256:
        raise ValueError("Invalid batch")
    processor, model, torch = b12.load(directory)
    text = processor(text=prompts, padding="max_length", max_length=64, truncation=True, return_tensors="pt")
    with torch.inference_mode():
        text_features = model.get_text_features(**text)
        text_features = text_features / text_features.norm(dim=-1, keepdim=True)
    results = []
    for start in range(0, len(images), 8):
        group = []
        for item in images[start:start + 8]:
            try:
                if not isinstance(item["id"], str) or len(item["id"]) > 180:
                    continue
                group.append((item["id"], b12.decode(item["data"])))
            except Exception:
                continue
        if not group:
            continue
        batch = processor(images=[x[1] for x in group], return_tensors="pt")
        with torch.inference_mode():
            features = model.get_image_features(**batch)
            features = features / features.norm(dim=-1, keepdim=True)
            logits = features @ text_features.T * model.logit_scale.exp() + model.logit_bias
            scores = logits.float().sigmoid().tolist()
        for (ident, _), vector, values in zip(group, features.tolist(), scores):
            q = bytes((max(-127, min(127, round(v * 127))) & 0xFF) for v in vector)
            results.append({"id": ident, "scores": [round(v, 5) for v in values],
                            "embedding": base64.b64encode(q).decode("ascii")})
    return {"model": b12.MODEL_ID, "revision": b12.REVISION, "results": results}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-dir", required=True, type=pathlib.Path)
    ap.add_argument("mode", choices=["embed"])
    args = ap.parse_args()
    raw = sys.stdin.buffer.read(MAX_INPUT + 1)
    if len(raw) > MAX_INPUT:
        raise ValueError("Input exceeds bound")
    print(json.dumps(run(args.model_dir, json.loads(raw)), allow_nan=False))


if __name__ == "__main__":
    main()
