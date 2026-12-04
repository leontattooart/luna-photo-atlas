#!/usr/bin/env python3
"""B12: explicit local-only SigLIP2 scorer. No hosted inference or image upload."""
import argparse, base64, io, json, os, pathlib, sys, warnings, time, resource

MODEL_ID = "google/siglip2-base-patch16-224"
REVISION = "02c35f2c035e0ed4a367fb10a892c1fe2a3f364e"
MAX_INPUT = 52 * 1024 * 1024
MAX_IMAGE = 3 * 1024 * 1024
FILES = ["config.json", "preprocessor_config.json", "tokenizer.json",
         "tokenizer_config.json", "special_tokens_map.json", "tokenizer.model",
         "model.safetensors", "README.md", "LICENSE"]
def install(directory):
    # Explicit setup only; no model download inside the research pipeline.
    from huggingface_hub import snapshot_download
    snapshot_download(repo_id=MODEL_ID, revision=REVISION, local_dir=str(directory),
                      allow_patterns=FILES, token=False, max_workers=2)
    for filename in ["config.json", "preprocessor_config.json", "tokenizer.json", "model.safetensors"]:
        if not (directory / filename).is_file():
            raise RuntimeError("Missing model file " + filename)
    # Write only after all required files exist.
    (directory / "route-model.json").write_text(json.dumps({"model": MODEL_ID, "revision": REVISION, "license": "Apache-2.0"}))
def load(directory):
    os.environ.update({"HF_HUB_OFFLINE":"1", "TRANSFORMERS_OFFLINE":"1",
                       "HF_HUB_DISABLE_TELEMETRY":"1", "TOKENIZERS_PARALLELISM":"false",
                       "OMP_NUM_THREADS":"2", "MKL_NUM_THREADS":"2"})
    from transformers import AutoModel, AutoProcessor
    import torch
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    manifest=json.loads((directory / "route-model.json").read_text())
    if manifest.get("model")!=MODEL_ID or manifest.get("revision")!=REVISION:
        raise RuntimeError("Unrecognized local model revision")
    processor=AutoProcessor.from_pretrained(str(directory), local_files_only=True,
                                            trust_remote_code=False, use_fast=False)
    model=AutoModel.from_pretrained(str(directory), local_files_only=True,
                                    trust_remote_code=False, use_safetensors=True).eval().to("cpu")
    return processor, model, torch
def decode(encoded):
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS=16_777_216
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    raw=base64.b64decode(encoded, validate=True)
    if len(raw)>MAX_IMAGE: raise ValueError("Image exceeds limit")
    with Image.open(io.BytesIO(raw), formats=["JPEG","PNG","WEBP"]) as img:
        if img.width>4096 or img.height>4096: raise ValueError("Image dimensions exceed limit")
        img=ImageOps.exif_transpose(img).convert("RGB")
        img.thumbnail((768,768))
        return img.copy()
def score(directory, request, emit=None):
    prompts=request["prompts"]
    images=request["images"]
    if not isinstance(prompts,list) or not 2<=len(prompts)<=20 or any(not isinstance(x,str) or len(x)>200 for x in prompts):
        raise ValueError("Invalid prompts")
    if not isinstance(images,list) or not 1<=len(images)<=12: raise ValueError("Invalid batch")
    started=time.monotonic()
    processor,model,torch=load(directory)
    loaded=time.monotonic()
    result=[]
    budget=request.get("budget_ms") if emit else None
    budget=budget/1000 if isinstance(budget,(int,float)) and 0<budget<=120000 else None
    i=0
    rate=None
    def snapshot(final):
        return {"model":MODEL_ID,"revision":REVISION,"results":result,
                "load_ms":round((loaded-started)*1000),
                "inference_ms":round((time.monotonic()-loaded)*1000),
                "peak_rss_kib":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss if sys.platform.startswith("linux") else None,
                "final":final,"requested_count":len(images)}
    while i<len(images):
        count=min(3,len(images)-i)
        if budget is not None and rate is not None:
            left=budget-(time.monotonic()-started)-0.25
            count=min(count,max(0,int(left/max(rate,0.05))))
            if count==0: break
        group_started=time.monotonic()
        group=[]
        batch_items=images[i:i+count]
        i+=count
        for item in batch_items:
            try:
                if not isinstance(item["id"],str) or len(item["id"])>180: continue
                group.append((item["id"],decode(item["data"])))
            except Exception:
                continue
        if not group: continue
        batch=processor(text=prompts,images=[x[1] for x in group],padding="max_length",max_length=64,
                        truncation=True,return_tensors="pt")
        with torch.inference_mode():
            logits=model(**batch).logits_per_image.float().sigmoid().tolist()
        for (ident,_),values in zip(group,logits):
            result.append({"id":ident,"scores":values})
        measured=(time.monotonic()-group_started)/count
        rate=measured if rate is None else 0.65*rate+0.35*measured
        if emit: emit(snapshot(False))
    return snapshot(True)
def technical(request):
    from PIL import Image
    images=request["images"]
    if not isinstance(images,list) or not 1<=len(images)<=12: raise ValueError("Invalid batch")
    result=[]
    for item in images:
        try:
            if not isinstance(item["id"],str) or len(item["id"])>180: continue
            gray=decode(item["data"]).convert("L")
            q=gray.resize((48,48),Image.Resampling.LANCZOS).tobytes()
            d=gray.resize((9,8),Image.Resampling.LANCZOS).tobytes()
            result.append({"id":item["id"],"gray":base64.b64encode(q).decode("ascii"),
                           "hash_pixels":base64.b64encode(d).decode("ascii")})
        except Exception:
            continue
    return {"results":result}
def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--model-dir",required=True,type=pathlib.Path)
    ap.add_argument("mode",choices=["install","score","score-stream","technical","smoke"])
    args=ap.parse_args()
    if args.mode=="install":
        args.model_dir.mkdir(parents=True,exist_ok=True)
        install(args.model_dir)
    elif args.mode in ("score","score-stream","technical"):
        raw=sys.stdin.buffer.read(MAX_INPUT+1)
        if len(raw)>MAX_INPUT: raise ValueError("Input exceeds bound")
        request=json.loads(raw)
        if args.mode=="score-stream":
            def emit(row): print(json.dumps(row,allow_nan=False),flush=True)
            emit(score(args.model_dir,request,emit=emit))
        else:
            print(json.dumps(technical(request) if args.mode=="technical" else score(args.model_dir,request),allow_nan=False))
    else:
        from PIL import Image,ImageDraw
        image=Image.new("RGB",(224,224),"white")
        ImageDraw.Draw(image).rectangle((20,20,200,200),fill="red")
        out=io.BytesIO();image.save(out,format="PNG")
        result=score(args.model_dir,{"prompts":["a red square","a blue circle"],
          "images":[{"id":"local-smoke","data":base64.b64encode(out.getvalue()).decode("ascii")}]})
        assert len(result["results"])==1 and len(result["results"][0]["scores"])==2
        assert all(0<=x<=1 for x in result["results"][0]["scores"])
        print(json.dumps(result,allow_nan=False))
if __name__=="__main__":
    main()
