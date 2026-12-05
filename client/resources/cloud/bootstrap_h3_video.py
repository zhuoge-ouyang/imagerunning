#!/usr/bin/env python3
"""
云端 Google Colab G4 (RTX PRO 6000 96GB) 幂等一键部署并拉起 MiniMax-H3 视频 ComfyUI 服务。

特点：
1. 幂等：模型、ComfyUI 与 cloudflared 已存在时自动跳过，快速拉起服务；
2. 非交互：适用于 google-colab-cli (`colab exec`) 无人值守远程执行；
3. 后台常驻：将 ComfyUI (8188) 与 cloudflared 隧道放进独立后台进程，等待公网 HTTPS 就绪后输出
   `READY_COMFY_URL=https://xxxx.trycloudflare.com` 并正常退出，避免阻塞 Colab 内核。
"""

import os
import re
import socket
import subprocess
import sys
import time
import urllib.request

COMFY_DIR = "/content/ComfyUI"
MODELS_DIR = os.path.join(COMFY_DIR, "models")
STATE_DIR = "/content/.garment_video_worker"
URL_FILE = os.path.join(STATE_DIR, "tunnel_url.txt")
COMFY_LOG = os.path.join(STATE_DIR, "comfy.log")
TUNNEL_LOG = os.path.join(STATE_DIR, "cloudflared.log")
PORT = 8188
REPO_ID = "Comfy-Org/MiniMax-H3"

os.makedirs(STATE_DIR, exist_ok=True)


def log(msg: str) -> None:
    print(f"[cloud-worker] {msg}", flush=True)


def port_open(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1):
            return True
    except OSError:
        return False


def probe_url(url: str) -> bool:
    try:
        req = urllib.request.Request(f"{url.rstrip('/')}/system_stats", headers={"User-Agent": "GarmentStudio/1.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            return resp.status == 200
    except Exception:
        return False


# 1. 硬件检查
import torch

if not torch.cuda.is_available():
    raise RuntimeError("云端机器未检测到 GPU，请确认 Colab 运行时选择了 GPU（如 G4 / RTX PRO 6000）。")

gpu_name = torch.cuda.get_device_name(0)
vram_gb = torch.cuda.get_device_properties(0).total_memory / (1024 ** 3)
print(f"CLOUD_GPU_NAME={gpu_name}", flush=True)
print(f"CLOUD_GPU_VRAM_GB={vram_gb:.1f}", flush=True)
log(f"检测到云端显卡：{gpu_name} ({vram_gb:.1f} GB)")

# 校验 BF16 兼容性（Blackwell sm_120 需新版 cu128 PyTorch）
try:
    _t = torch.zeros((16, 16), device="cuda", dtype=torch.bfloat16)
    _ = (_t @ _t).sum().item()
except Exception as exc:
    log(f"当前 PyTorch 与显卡架构不兼容 ({exc})，正在升级支持 Blackwell 的 PyTorch (cu128)...")
    subprocess.check_call([
        sys.executable, "-m", "pip", "install", "-q", "--upgrade",
        "torch", "torchvision", "torchaudio",
        "--index-url", "https://download.pytorch.org/whl/cu128",
    ])
    log("PyTorch 升级完成，建议触发一次内核重启以加载新版驱动。")

# 如果已有健康运行中的 ComfyUI + 隧道，直接复用秒返回
if port_open(PORT) and os.path.exists(URL_FILE):
    existing_url = open(URL_FILE, "r", encoding="utf-8").read().strip()
    if existing_url and probe_url(existing_url):
        log(f"复用已就绪的云端 ComfyUI 服务：{existing_url}")
        print(f"READY_COMFY_URL={existing_url}", flush=True)
        sys.exit(0)

# 2. 安装 ComfyUI 与依赖（幂等）
if not os.path.exists(os.path.join(COMFY_DIR, "main.py")):
    log("正在克隆最新版 ComfyUI...")
    subprocess.check_call(["git", "clone", "--depth", "1", "https://github.com/Comfy-Org/ComfyUI.git", COMFY_DIR])

deps_marker = os.path.join(STATE_DIR, "deps_ok")
if not os.path.exists(deps_marker):
    log("正在安装 ComfyUI 依赖与高速下载组件...")
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "-U", "huggingface_hub", "hf_transfer"])
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "-r", os.path.join(COMFY_DIR, "requirements.txt")])
    with open(deps_marker, "w", encoding="utf-8") as f:
        f.write("ok\n")

if not os.path.exists("/usr/local/bin/cloudflared"):
    log("正在安装 cloudflared 隧道工具...")
    subprocess.check_call([
        "wget", "-q",
        "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64",
        "-O", "/usr/local/bin/cloudflared",
    ])
    os.chmod("/usr/local/bin/cloudflared", 0o755)

# 3. 谷歌机房内网极速拉取 MiniMax-H3 满血视频模型（幂等跳过已存在）
os.environ["HF_HUB_ENABLE_HF_TRANSFER"] = "1"
from huggingface_hub import hf_hub_download

download_list = [
    ("diffusion_models/minimax_h3_fl2va_pruned_bf16.safetensors", "diffusion_models"),
    ("text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "text_encoders"),
    ("vae/minimax_h3_video_vae_fp16.safetensors", "vae"),
    ("vae/minimax_h3_audio_vae_fp32.safetensors", "vae"),
    ("loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors", "loras"),
    ("loras/minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors", "loras"),
]

for idx, (hf_path, sub) in enumerate(download_list, 1):
    filename = os.path.basename(hf_path)
    target_dir = os.path.join(MODELS_DIR, sub)
    os.makedirs(target_dir, exist_ok=True)
    final_path = os.path.join(target_dir, filename)
    if os.path.exists(final_path) and os.path.getsize(final_path) > 1024:
        log(f"[{idx}/{len(download_list)}] 模型已就绪：{filename}")
        continue
    log(f"[{idx}/{len(download_list)}] 正在拉取模型：{filename} ...")
    hf_hub_download(repo_id=REPO_ID, filename=hf_path, local_dir=MODELS_DIR)
    log(f"[{idx}/{len(download_list)}] 拉取完成：{filename}")

# 4. 启动独立后台 ComfyUI（如尚未在 8188 端口监听）
if not port_open(PORT):
    subprocess.run(["pkill", "-f", "ComfyUI/main.py"], stderr=subprocess.DEVNULL)
    time.sleep(1)
    log("正在后台启动 ComfyUI (8188)...")
    comfy_out = open(COMFY_LOG, "ab")
    subprocess.Popen(
        [
            sys.executable, "main.py",
            "--listen", "127.0.0.1",
            "--port", str(PORT),
            "--enable-cors-header",
            "--dont-print-server",
        ],
        cwd=COMFY_DIR,
        stdout=comfy_out,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    deadline = time.time() + 180
    while time.time() < deadline:
        if port_open(PORT):
            break
        time.sleep(1)
    if not port_open(PORT):
        tail = open(COMFY_LOG, "r", encoding="utf-8", errors="replace").read()[-2000:]
        raise RuntimeError(f"等待 ComfyUI 监听 8188 超时。\n{tail}")
    log("ComfyUI 8188 端口已就绪！")

# 5. 建立或重建 Cloudflare 隧道
subprocess.run(["pkill", "-f", "cloudflared"], stderr=subprocess.DEVNULL)
time.sleep(1)
log("正在建立 Cloudflare 加密访问隧道...")
if os.path.exists(TUNNEL_LOG):
    os.remove(TUNNEL_LOG)
tunnel_out = open(TUNNEL_LOG, "wb")
subprocess.Popen(
    ["cloudflared", "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{PORT}"],
    stdout=tunnel_out,
    stderr=subprocess.STDOUT,
    start_new_session=True,
)

public_url = None
deadline = time.time() + 90
while time.time() < deadline:
    if os.path.exists(TUNNEL_LOG):
        content = open(TUNNEL_LOG, "r", encoding="utf-8", errors="replace").read()
        match = re.search(r"https://[a-zA-Z0-9-]+\.trycloudflare\.com", content)
        if match:
            candidate = match.group(0)
            if probe_url(candidate):
                public_url = candidate
                break
    time.sleep(1.5)

if not public_url:
    tail = open(TUNNEL_LOG, "r", encoding="utf-8", errors="replace").read()[-1500:] if os.path.exists(TUNNEL_LOG) else ""
    raise RuntimeError(f"等待 Cloudflare 隧道就绪超时。\n{tail}")

with open(URL_FILE, "w", encoding="utf-8") as f:
    f.write(public_url + "\n")

log(f"云端 ComfyUI 视频服务完全就绪：{public_url}")
print(f"READY_COMFY_URL={public_url}", flush=True)
