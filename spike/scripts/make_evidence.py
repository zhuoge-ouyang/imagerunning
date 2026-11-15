
"""Create labeled JPG comparisons and a measurement table from real P0-2 results."""
import argparse
import json
import re
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageEnhance

from experiments import ANGLES, DETAIL_BOXES, unit_crop
from run_all import REPO, TRIAL

EVIDENCE = REPO / "evidence" / "P0-2"
CELL_WIDTH = 432
HEADER_HEIGHT = 49
FOOTER_HEIGHT = 10
OUTPUT_DETAILS = ((0.40, 0.193, 0.60, 0.30), (0.56, 0.43, 0.755, 0.595))
# Conservative box around the original corset, with room for the seam edges.
CORSET = (0.32, 0.30, 0.68, 0.44)
JOB = re.compile(r"(?m)^.*?got prompt\s*$")
DURATION = re.compile(r"Prompt executed in ([\d.]+) seconds")
SAMPLER_RATE = re.compile(r"6/6[^\n]*?([\d.]+)s/it")


@dataclass
class Panel:
    label: str
    image: Image.Image | None
    note: str


def read_image(path):
    with Image.open(path) as image:
        return image.convert("RGB")


def reference(label, path):
    image = read_image(path)
    return Panel(label, image, f"{image.width} x {image.height} | reference")


def read_results(run_dirs):
    results = {}
    for run_dir in run_dirs:
        if run_dir.parent.name != "real":
            raise ValueError(f"Evidence requires real output: {run_dir}")
        for path in sorted(run_dir.glob("*.result.json")):
            row = json.loads(path.read_text(encoding="utf-8"))
            row["run_dir"] = run_dir
            results[(row["experiment"], row["variant"])] = row
    if not results:
        raise ValueError("No real results found")
    return results


def comparison(results, experiment, variant):
    label = f"{experiment} / {variant}"
    row = results.get((experiment, variant))
    if row is None:
        return Panel(label, None, "Not run")
    if not row["success"]:
        return Panel(label, None, f"Failed | {row['wall_seconds']:.2f}s wall")
    image = read_image(row["run_dir"] / row["image"])
    return Panel(label, image, f"{image.width} x {image.height} | {row['comfy_seconds']:.2f}s ComfyUI")


def detail(panel, label, boxes):
    if panel.image is None:
        return Panel(f"{panel.label} / {label}", None, panel.note)
    image = unit_crop(panel.image, boxes)
    return Panel(f"{panel.label} / {label}", image, panel.note)


def save_board(name, rows, image_height=620, upscale=False):
    cols = max(map(len, rows))
    height = HEADER_HEIGHT + image_height + FOOTER_HEIGHT
    board = Image.new("RGB", (cols * CELL_WIDTH, len(rows) * height), "#eeeef0")
    text = ImageDraw.Draw(board)
    for row_index, row in enumerate(rows):
        for col_index, panel in enumerate(row):
            x = col_index * CELL_WIDTH
            y = row_index * height
            text.rectangle((x, y, x + CELL_WIDTH - 2, y + HEADER_HEIGHT - 2), fill="white")
            text.text((x + 12, y + 7), panel.label, fill="#171717", font_size=16)
            text.text((x + 12, y + 28), panel.note, fill="#444444", font_size=13)
            if panel.image is not None:
                image = panel.image.copy()
                limit = CELL_WIDTH - 12
                if upscale:
                    scale = min(limit / image.width, image_height / image.height)
                    image = image.resize((max(1, round(image.width * scale)),
                                          max(1, round(image.height * scale))), Image.Resampling.LANCZOS)
                else:
                    image.thumbnail((limit, image_height), Image.Resampling.LANCZOS)
                board.paste(image, (x + (CELL_WIDTH - image.width) // 2,
                                    y + HEADER_HEIGHT + (image_height - image.height) // 2))
    target = EVIDENCE / f"{name}.jpg"
    board.save(target, quality=85, optimize=True)
    if board.width > 2048 or target.stat().st_size > 5_000_000:
        raise ValueError(f"Evidence exceeds limits: {target}")


def outside_diff(before, after):
    if before.size != after.size:
        raise ValueError("S8 requires a pixel-aligned canvas; inspect size mismatch")
    diff = ImageChops.difference(before, after)
    width, height = diff.size
    x1, y1, x2, y2 = (round(ratio * length) for ratio, length in zip(CORSET, (width, height) * 2))
    outside = (diff.crop(box) for box in ((0, 0, width, y1), (0, y2, width, height),
                                         (0, y1, x1, y2), (x2, y1, width, y2)))
    count = changed = noticeable = total = 0
    for area in outside:
        for pixel in area.get_flattened_data():
            count += 1
            changed += max(pixel) > 0
            noticeable += max(pixel) >= 16
            total += sum(pixel)
    return diff, {"outside_pixels": count, "outside_changed_pct": round(100 * changed / count, 2),
                  "outside_max_channel_ge16_pct": round(100 * noticeable / count, 2),
                  "outside_mean_absolute_rgb": round(total / (3 * count), 3),
                  "excluded_box_xyxy": [x1, y1, x2, y2]}


def make_boards(results, source):
    dress = source / "dress-fitting"
    refs = dress / "references"
    dress_front = reference("Garment front", refs / "dress-front.png")

    def variants(experiment, names):
        return [comparison(results, experiment, name) for name in names]

    experiments = {key[0] for key in results}
    if "S1" in experiments:
        panels = variants("S1", ("768x1280", "match-picture-1", "1216x2048"))
        save_board("S1-size", [[*panels, dress_front]])
        crops = [[detail(panel, label, box) for panel in panels] +
                 [detail(dress_front, label, ref_box)]
                 for label, box, ref_box in zip(("pendant", "cuff"), OUTPUT_DETAILS, DETAIL_BOXES)]
        save_board("S1-size-details", crops, image_height=260, upscale=True)
    if "S2" in experiments:
        save_board("S2-candidates", [variants("S2", [f"candidate-{i}" for i in (1, 2, 3)])])
    if "S3" in experiments:
        save_board("S3-language", [variants("S3", ("en-original", "zh-full", "zh-short"))])
    if "S4" in experiments:
        for angle in ("side", "back"):
            real = reference(f"Actual model {angle}", refs / f"model-{angle}.png")
            save_board(f"S4-model-{angle}", [[*variants("S4", (f"{angle}-1", f"{angle}-2")), real]])
    if "S5" in experiments:
        real = reference("Actual garment back", refs / "dress-back.png")
        historical = reference("Historical fitting (true back)", dress / "back-review.png")
        save_board("S5-garment-back", [[*variants("S5", ("a-dress-back-1", "a-dress-back-2")), real]],
                   upscale=True)
        save_board("S5-infer-back", [[*variants("S5", ("b1-infer-back", "b2-describe-back")), historical]])
    if "S6" in experiments:
        panels = variants("S6", ("a-no-details", "b-separate", "c-combined"))
        save_board("S6-details", [panels])
        crops = [[detail(panel, label, box) for panel in panels] +
                 [detail(dress_front, label, ref_box)]
                 for label, box, ref_box in zip(("pendant", "cuff"), OUTPUT_DETAILS, DETAIL_BOXES)]
        save_board("S6-detail-crops", crops, image_height=260, upscale=True)
    if "S7" in experiments:
        front = reference("Historical front anchor", dress / "front.png")
        save_board("S7-three-views", [[front, *variants("S7", (f"{kind}-side", f"{kind}-back"))]
                                      for kind in ("a", "b")], image_height=590)
    if "S8" in experiments:
        before = reference("S8 / before (historical)", dress / "back.png")
        after = comparison(results, "S8", "corset-color")
        panels = [before, after]
        if after.image is not None:
            diff, metrics = outside_diff(before.image, after.image)
            panels.append(Panel("S8 / absolute RGB difference x4", ImageEnhance.Brightness(diff).enhance(4),
                                f"{diff.width} x {diff.height} | amplified for visibility"))
            (EVIDENCE / "S8-diff.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")
        save_board("S8-local-edit", [panels])
    if "S9" in experiments:
        for kind in ("a-top", "b-top-shorts", "c-skirt"):
            names = [f"{kind}-{angle}" for angle in ANGLES]
            if any(("S9", name) in results for name in names):
                save_board(f"S9-{kind}", [variants("S9", names)])
    if "S10" in experiments:
        for language, sizes in (("en", (4096, 8192, 16384)), ("zh", (1024, 2048, 4096))):
            names = [f"{language}-{size}" for size in sizes]
            save_board(f"S10-{language}", [variants("S10", names)])


def attach_sampler_rates(results, log):
    # The existing service log has no prompt ids. Require contiguous job order
    # and matching durations before attributing any rates to a run.
    chunks = JOB.split(log.read_text(encoding="utf-8", errors="replace"))[1:]
    durations = [DURATION.search(chunk) for chunk in chunks]
    runs = {}
    for row in results.values():
        runs.setdefault(row["run_dir"], []).append(row)
    for run_dir, rows in runs.items():
        ordered = [json.loads(path.read_text(encoding="utf-8"))
                   for path in sorted(run_dir.glob("*.result.json"), key=lambda path: path.stat().st_mtime_ns)]
        candidates = []
        for start in range(len(chunks) - len(ordered) + 1):
            segment = durations[start:start + len(ordered)]
            if all(measure and ("comfy_seconds" not in row or
                               abs(float(measure[1]) - row["comfy_seconds"]) < 0.12)
                   for row, measure in zip(ordered, segment)):
                candidates.append(start)
        if len(candidates) != 1:
            print(f"{run_dir.name}: sampler log could not be matched uniquely; leaving rates blank.")
            continue
        by_prompt = {row["prompt_id"]: row for row in rows}
        for index, measured in enumerate(ordered, start=candidates[0]):
            row = by_prompt.get(measured["prompt_id"])
            if row is None:
                continue
            rates = SAMPLER_RATE.findall(chunks[index])
            if rates:
                row["sampler_s_per_step"] = float(rates[-1])


def write_measurements(results):
    lines = [
        "# 实验记录",
        "",
        "显存列为 0.5 秒采样到的最低可用量。墙钟含上传、排队轮询及取图。",
        "",
        "| 实验 | 变体 | 实际尺寸 | 参考数 | ComfyUI (s) | 墙钟 (s) | 最低可用显存 (GiB) | 采样 (s/步) | 节点 4 缓存 | 成功 | 错误 |",
        "|---|---|---|---:|---:|---:|---:|---:|---|---|---|",
    ]
    for (experiment, variant), row in sorted(results.items(), key=lambda item: (int(item[0][0][1:]), item[0][1])):
        size = "×".join(map(str, row.get("output_size", []))) or "—"
        seconds = f"{row['comfy_seconds']:.2f}" if "comfy_seconds" in row else "—"
        free = f"{row['vram_free_min_bytes']/2**30:.2f}" if "vram_free_min_bytes" in row else "—"
        rate = f"{row['sampler_s_per_step']:.2f}" if "sampler_s_per_step" in row else "—"
        cached = {True: "是", False: "否", None: "—"}[row.get("text_encoding_cached")]
        success = "是" if row["success"] else "否"
        error = " ".join(row.get("error", "").replace("|", "／").split())
        lines.append(f"| {experiment} | {variant} | {size} | {row['reference_count']} | {seconds} | "
                     f"{row['wall_seconds']:.2f} | {free} | {rate} | {cached} | {success} | {error} |")
    (EVIDENCE / "measurements.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs", type=Path, nargs="+", help="Real output run directories, newest last")
    parser.add_argument("--trial-dir", type=Path, default=TRIAL)
    parser.add_argument("--comfy-log", type=Path, help="Match sampler speed from the existing service log")
    args = parser.parse_args()
    results = read_results(args.runs)
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    make_boards(results, args.trial_dir)
    if args.comfy_log:
        attach_sampler_rates(results, args.comfy_log)
    write_measurements(results)


if __name__ == "__main__":
    main()
