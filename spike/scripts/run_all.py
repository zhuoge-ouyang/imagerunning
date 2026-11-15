
"""Run repeatable P0-2 experiments against the local H3 Image ComfyUI."""
import argparse
import hashlib
import json
import mimetypes
import os
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener

from PIL import Image

from experiments import EXPERIMENTS, cases_for, skirt_path

REPO = Path(__file__).resolve().parents[2]
FIXTURES = REPO / "client" / "tests" / "fixtures" / "trial"
MAIN = Path(r"D:\yunying_project\aicg学习\imagerunning")
TRIAL = Path(r"C:\Users\ouyan\.codex\visualizations\2026\11\14\01a1d8ce-f10b-7592-a4fa-de10b26b17c6")
TIMEOUT = 1200
OPENER = build_opener(ProxyHandler({}))


class ExperimentError(RuntimeError):
    pass


class Comfy:
    def __init__(self, port, mock=False):
        self.base = f"http://127.0.0.1:{port}"
        self.mock = mock

    def request(self, path, data=None, content_type=None):
        if isinstance(data, dict):
            data = json.dumps(data, ensure_ascii=False).encode("utf-8")
            content_type = "application/json"
        headers = {"Content-Type": content_type} if content_type else {}
        request = Request(self.base + path, data=data, headers=headers)
        try:
            with OPENER.open(request, timeout=20) as response:
                return response.read()
        except HTTPError as error:
            detail = error.read().decode("utf-8", errors="replace")
            raise ExperimentError(f"{path}: HTTP {error.code} {detail}") from error
        except (URLError, OSError) as error:
            raise ExperimentError(f"{path}: {error}") from error

    def json(self, path, data=None):
        return json.loads(self.request(path, data))

    def upload(self, path, folder):
        content = path.read_bytes()
        digest = hashlib.sha256(content).hexdigest()[:20]
        filename = f"{digest}{path.suffix.lower()}"
        boundary = uuid.uuid4().hex
        mime = mimetypes.guess_type(filename)[0] or "application/octet-stream"
        parts = [
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode()
            for name, value in {"type": "input", "subfolder": folder}.items()
        ]
        parts.extend([
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{filename}\"\r\n"
            f"Content-Type: {mime}\r\n\r\n".encode(),
            content,
            f"\r\n--{boundary}--\r\n".encode(),
        ])
        payload = self.request("/upload/image", b"".join(parts), f"multipart/form-data; boundary={boundary}")
        response = json.loads(payload)
        return f"{response['subfolder']}/{response['name']}"

    def wait(self, prompt_id):
        deadline = time.monotonic() + TIMEOUT
        while time.monotonic() < deadline:
            history = self.json(f"/history/{prompt_id}")
            if prompt_id in history:
                return history[prompt_id]
            time.sleep(0.5)
        raise ExperimentError(f"等待 {prompt_id} 超过 {TIMEOUT} 秒")

    def idle(self):
        queue = self.json("/queue")
        return not (queue["queue_running"] or queue["queue_pending"])

    def cancel_owned(self, prompt_id):
        if self.mock:
            self.json("/queue", {"delete": [prompt_id]})
            self.json("/interrupt", {"prompt_id": prompt_id})
        else:
            self.json(f"/api/jobs/{prompt_id}/cancel", {})
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            queue = self.json("/queue")
            if all(item[1] != prompt_id for name in ("queue_pending", "queue_running") for item in queue[name]):
                return
            time.sleep(0.5)
        raise ExperimentError(f"本轮任务 {prompt_id} 未能确认停止，请检查 8189 队列")


@contextmanager
def gpu_lock(path):
    owner = f"P0-2 | Codex | {datetime.now().astimezone().isoformat(timespec='seconds')}\n"
    try:
        with path.open("x", encoding="utf-8") as handle:
            handle.write(owner)
    except FileExistsError as error:
        raise ExperimentError(f"GPU 锁已被占用：{path}") from error
    try:
        yield
    finally:
        if path.read_text(encoding="utf-8") == owner:
            path.unlink()
        else:
            print("GPU 锁的持有者发生变化，请检查锁文件。", file=sys.stderr)


@contextmanager
def vram_monitor(comfy, result):
    stop = threading.Event()

    def collect():
        while not stop.is_set():
            try:
                free = comfy.json("/system_stats")["devices"][0]["vram_free"]
            except (ExperimentError, KeyError, IndexError, ValueError) as error:
                result["vram_sample_error"] = str(error)
                return
            result["vram_free_min_bytes"] = min(free, result.get("vram_free_min_bytes", free))
            result["vram_samples"] = result.get("vram_samples", 0) + 1
            stop.wait(0.5)

    thread = threading.Thread(target=collect, daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join()


def load_fixture(name):
    return json.loads((FIXTURES / f"dress-{name}.json").read_text(encoding="utf-8"))["prompt"]


def build_workflow(case, refs, run_id):
    graph = load_fixture("front")
    graph = {key: node for key, node in graph.items() if int(key) < 21}
    inputs = graph["4"]["inputs"]
    for key in list(inputs):
        if key.startswith("images."):
            del inputs[key]
    inputs.update(prompt=case.prompt, width=case.width, height=case.height)
    graph["6"]["inputs"]["seed"] = case.seed
    graph["8"]["inputs"]["filename_prefix"] = f"spike-p0-2/{case.experiment}/{run_id}-{case.name}"
    for index, ref in enumerate(refs, start=1):
        node = str(20 + index)
        graph[node] = {"class_type": "LoadImage", "inputs": {"image": ref}}
        inputs[f"images.image_{index}"] = [node, 0]
    return graph


def run_case(comfy, case, run_dir, uploads):
    start = time.monotonic()
    prefix = run_dir / f"{case.experiment}-{case.name}"
    result = {"experiment": case.experiment, "variant": case.name, "seed": case.seed,
              "reference_count": len(case.refs), "requested_size": [case.width, case.height],
              "prompt_chars": len(case.prompt), "success": False}
    prompt_id = None
    finished = False
    try:
        refs = []
        folder = f"spike-p0-2/{case.experiment}"
        for source in case.refs:
            key = (source, folder)
            if key not in uploads:
                uploads[key] = comfy.upload(source, folder)
            refs.append(uploads[key])
        graph = build_workflow(case, refs, run_dir.name)
        prefix.with_suffix(".workflow.json").write_text(
            json.dumps({"prompt": graph}, indent=2, ensure_ascii=False), encoding="utf-8",
        )
        prompt_id = str(uuid.uuid4())
        result["prompt_id"] = prompt_id
        response = comfy.json("/prompt", {"prompt": graph, "prompt_id": prompt_id})
        prompt_id = response["prompt_id"]
        result["prompt_id"] = prompt_id
        with vram_monitor(comfy, result):
            history = comfy.wait(prompt_id)
        finished = True
        messages = history["status"]["messages"]
        events = dict(messages)
        for kind in ("execution_error", "execution_interrupted"):
            if kind in events:
                error = events[kind]
                result["error_node"] = error.get("node_id")
                result["error_type"] = error.get("exception_type", kind)
                raise ExperimentError(error.get("exception_message", kind))
        result["comfy_seconds"] = (events["execution_success"]["timestamp"] -
                                   events["execution_start"]["timestamp"]) / 1000
        if "execution_cached" in events:
            nodes = [str(node) for node in events["execution_cached"]["nodes"]]
            result["cached_nodes"] = nodes
            result["text_encoding_cached"] = "4" in nodes
        [output] = history["outputs"]["8"]["images"]
        query = urlencode({key: output[key] for key in ("filename", "subfolder", "type")})
        path = prefix.with_suffix(Path(output["filename"]).suffix)
        path.write_bytes(comfy.request(f"/view?{query}"))
        with Image.open(path) as image:
            result["output_size"] = list(image.size)
            image.verify()
        result["image"] = path.name
        result["success"] = True
    except (ExperimentError, OSError, KeyError, ValueError, KeyboardInterrupt) as error:
        result["error"] = str(error) or type(error).__name__
        if prompt_id and not finished:
            comfy.cancel_owned(prompt_id)
        if isinstance(error, KeyboardInterrupt):
            raise
    finally:
        result["wall_seconds"] = round(time.monotonic() - start, 3)
        prefix.with_suffix(".result.json").write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
        info = result.get("output_size") if result["success"] else result.get("error", "未完成")
        print(f"{case.experiment}/{case.name}: {info} ({result['wall_seconds']:.1f}s)", flush=True)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", nargs="+", choices=EXPERIMENTS, default=list(EXPERIMENTS))
    parser.add_argument("--main-root", type=Path, default=MAIN)
    parser.add_argument("--trial-dir", type=Path, default=TRIAL)
    parser.add_argument("--skirt", type=Path)
    parser.add_argument("--skirt-only", action="store_true", help="Run only the three S9c views")
    parser.add_argument("--mock", action="store_true", help="Use the mock on 8190; never use these outputs as evidence")
    parser.add_argument("--plan", action="store_true", help="Validate selected local inputs without using ComfyUI")
    args = parser.parse_args()
    if not args.main_root.is_dir() or not args.trial_dir.is_dir():
        parser.error("请检查 --main-root 与 --trial-dir")
    if args.skirt_only:
        args.only = ["S9"]
        if skirt_path(args.main_root, args.skirt) is None:
            parser.error("--skirt-only 需要半身裙参考图")
    run_id = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
    run_dir = REPO / "spike" / "outputs" / ("mock" if args.mock else "real") / run_id
    cases = list(cases_for(args.only, args.trial_dir, args.main_root, args.skirt, run_dir, load_fixture,
                           plan=args.plan, skirt_only=args.skirt_only))
    for case in cases:
        for source in case.refs:
            with Image.open(source) as image:
                image.verify()
    if args.plan:
        for case in cases:
            print(f"{case.experiment}/{case.name}: {case.width}x{case.height}, {len(case.refs)} refs, seed {case.seed}")
        return 0
    if args.mock:
        return run(Comfy(8190, mock=True), cases, run_dir, mock=True)
    with gpu_lock(args.main_root / ".gpu.lock"):
        check_video_port()
        return run(Comfy(8189), cases, run_dir, mock=False)


def check_video_port():
    video = Comfy(8188)
    try:
        video.json("/system_stats")
    except ExperimentError as error:
        # An unreachable local socket differs from a server returning an HTTP error.
        cause = error.__cause__
        if not isinstance(cause, URLError) or not isinstance(cause.reason, ConnectionRefusedError):
            raise
    else:
        raise ExperimentError("8188 视频版 ComfyUI 正在运行，请先确认显卡占用")


def run(comfy, cases, run_dir, mock):
    stats = comfy.json("/system_stats")
    expected = "0.45.0-mock" if mock else "0.45.0"
    if stats["system"]["comfyui_version"] != expected:
        raise ExperimentError(f"ComfyUI 版本不匹配，预期 {expected}")
    if not comfy.idle():
        raise ExperimentError("ComfyUI 队列有其他任务")
    run_dir.mkdir(parents=True, exist_ok=True)
    gpu = stats["devices"][0]
    environment = {"version": expected, "gpu": gpu["name"], "vram_free_at_start": gpu["vram_free"],
                   "vram_total": gpu["vram_total"]}
    (run_dir / "environment.json").write_text(json.dumps(environment, indent=2), encoding="utf-8")
    print(f"实验记录：{run_dir}", flush=True)
    uploads = {}
    failed = False
    for case in cases:
        if not comfy.idle():
            raise ExperimentError("发现其他运行或等待中的任务，停止提交")
        result = run_case(comfy, case, run_dir, uploads)
        failed |= not result["success"]
    return int(failed)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ExperimentError, OSError, ValueError) as error:
        sys.exit(str(error))
