
"""Inputs, controlled variants, and seed choices for the P0-2 experiments."""
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageOps

EXPERIMENTS = ("S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10")
SEED = 5942031
ANGLES = {"front": "the original straight-on front view",
          "side": "the original right-facing 90-degree side profile",
          "back": "the original straight-on rear view"}

ZH_FRONT = (
    "原地编辑 <Picture 1>，生成真实的电商试穿照片。保持图中的同一位模特，保留她的脸、发型、"
    "身材比例、站姿、手部、拍摄角度、白色影棚背景、灯光、白色运动鞋和从头到脚的全身取景。"
    "用 <Picture 2> 中的蓝白短款连衣裙替换白背心与黑短裤。还原白色高领细花蕾丝上片、修身长蕾丝袖、"
    "圆形泡泡肩、不透的冰蓝与白色束身胸衣及粉蓝色骨位线、多层白色波浪边荷叶裙摆、"
    "胯部的粉蓝蝴蝶结和长飘带。匹配参考裙装的真实颜色、裙长和轮廓，保留浅纹理蕾丝、"
    "柔和褶皱和面料透度差异。保持头发原本的垂落位置及自然遮挡，保留原图裸露双腿和白色运动鞋。"
    "服装参考只用于服装结构。保持原来的正面姿势，还原有明确轮廓的正面蕾丝上片、"
    "领口小椭圆吊坠、束身胸衣上缘的扇贝形开口、胸衣正中扣合和蓝色丝带。"
)
ZH_SHORT = "将模特身上的衣服换成参考图中的连衣裙，按参考还原颜色、版型、蕾丝和丝带细节。"

# Normalized crop boxes in dress-front.png. These are crops of the same reference, with no new fabric detail.
DETAIL_BOXES = ((0.44, 0.065, 0.64, 0.185), (0.74, 0.65, 0.87, 0.77))


@dataclass(frozen=True)
class Case:
    experiment: str
    name: str
    prompt: str
    refs: tuple[Path, ...]
    width: int = 768
    height: int = 1280
    seed: int = SEED


def unit_crop(image, box):
    return image.crop(tuple(round(ratio * side) for ratio, side in zip(box, image.size * 2)))


def detail_refs(front, run_dir):
    with Image.open(front) as image:
        closeups = [unit_crop(image, box).convert("RGB") for box in DETAIL_BOXES]
    run_dir.mkdir(parents=True, exist_ok=True)
    pendant, lace, combined = (run_dir / f"detail-{name}.png" for name in ("pendant", "lace", "combined"))
    for part, path in zip(closeups, (pendant, lace)):
        part.save(path)
    # A neutral seam keeps the crops visually distinct when both are assigned to Picture 3.
    canvas = Image.new("RGB", (sum(part.width for part in closeups) + 12,
                               max(part.height for part in closeups)), "white")
    canvas.paste(closeups[0], (0, (canvas.height - closeups[0].height) // 2))
    canvas.paste(closeups[1], (closeups[0].width + 12, 0))
    canvas.save(combined)
    return pendant, lace, combined


def fitting_prompt(angle, clothing):
    return (
        f"Edit <Picture 1> as a realistic full-body e-commerce studio fitting photo. Preserve {ANGLES[angle]}, "
        "the same subject, facial features wherever visible, hair silhouette, body proportions, exact stance, "
        "arms, hands, white sneakers, framing, white background and lighting. " + clothing
    )


def skirt_path(main_root, explicit):
    if explicit is not None:
        return explicit
    directory = main_root / "data" / "samples" / "skirt"
    images = sorted(path for path in directory.glob("*")
                    if path.is_file() and path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"})
    if len(images) > 1:
        raise ValueError("半身裙目录有多张图，请通过 --skirt 指定本轮使用的图")
    return images[0] if images else None


def cases_for(selected, trial, main_root, skirt, run_dir, load_fixture, *, plan=False, skirt_only=False):
    dress_dir = trial / "dress-fitting"
    refs = dress_dir / "references"
    proof = trial / "fitting-proof"
    mf, ms, mb = (refs / f"model-{angle}.png" for angle in ANGLES)
    df, ds, db = (refs / f"dress-{angle}.png" for angle in ANGLES)
    front, side, back = (load_fixture(angle)["4"]["inputs"]["prompt"] for angle in ANGLES)
    finished_front = dress_dir / "front.png"

    if "S1" in selected:
        yield Case("S1", "768x1280", front, (mf, df))
        yield Case("S1", "match-picture-1", front, (mf, df), width=0, height=0)
        yield Case("S1", "1216x2048", front, (mf, df), width=1216, height=2048)

    if "S2" in selected:
        for offset in range(3):
            yield Case("S2", f"candidate-{offset + 1}", front, (mf, df), seed=SEED + offset)

    if "S3" in selected:
        for name, prompt in (("en-original", front), ("zh-full", ZH_FRONT), ("zh-short", ZH_SHORT)):
            yield Case("S3", name, prompt, (mf, df))

    if "S4" in selected:
        for angle, pose in (("side", "a precise 90-degree side profile facing image right"),
                            ("back", "a precise straight rear view, facing directly away")):
            prompt = (
                f"Use <Picture 1> as the sole reference. Rephotograph this exact adult model in {pose}. "
                "Keep her original head-to-toe frame, body proportions, long brown wavy hair loose, fitted "
                "white tank top, black shorts and white sneakers. Keep the original white studio floor and "
                "background, camera height, even lighting and neutral stance with her arms relaxed. "
                "Show the entire subject with both shoes fully in frame."
            )
            for offset in range(2):
                yield Case("S4", f"{angle}-{offset + 1}", prompt, (mf,), seed=SEED + offset)

    if "S5" in selected:
        supplement = (
            "Rephotograph the dress in <Picture 1> from straight behind in the same studio, worn on a person, "
            "with the entire garment visible. Use <Picture 2> to gauge its side silhouette and layers. "
            "Keep the actual white and powder-blue colors, floral lace, puff shoulders, corset construction, "
            "layered white ruffles, waist bows and long powder-blue side ribbons. Infer its rear construction "
            "from these references. Keep an unobstructed view of the rear yoke and bodice."
        )
        for offset in range(2):
            yield Case("S5", f"a-dress-back-{offset + 1}", supplement, (df, ds), seed=SEED + offset)
        infer = fitting_prompt("back",
            "Replace the white tank and black shorts with the exact blue-and-white short dress from <Picture 2>. "
            "Keep its colors, white floral lace, rounded puff shoulders, short layered white ruffles, "
            "powder-blue side bows and long ribbon tails. Infer a plausible back of the dress from this front view. "
            "Keep the loose hair naturally in front of the garment where it overlaps.")
        yield Case("S5", "b1-infer-back", infer, (mb, df))
        yield Case("S5", "b2-describe-back", infer + " The back has white corset panels with thin powder-blue "
                   "piping, centered crisscross lacing, and a row of tiny buttons on the upper lace panel.", (mb, df))

    if "S6" in selected:
        yield Case("S6", "a-no-details", front, (mf, df))
        if plan:
            pendant = lace = combined = df
        else:
            pendant, lace, combined = detail_refs(df, run_dir)
        yield Case("S6", "b-separate", front + " <Picture 3> is a close-up of the collar pendant, "
                   "and <Picture 4> is a close-up of the sleeve-cuff lace. Use them for fine detail only.",
                   (mf, df, pendant, lace))
        yield Case("S6", "c-combined", front + " <Picture 3> is a detail board. Its left crop is the collar "
                   "pendant and its right crop is the sleeve-cuff lace. Use them for fine detail only.",
                   (mf, df, combined))

    if "S7" in selected:
        for angle, prompt, pictures in (("side", side, (ms, ds, df)), ("back", back, (mb, db))):
            yield Case("S7", f"a-{angle}", prompt, pictures)
            note = (f" <Picture {len(pictures) + 1}> is the front result showing this exact dress worn by "
                    "the same model. Match its garment colors, ribbons and decorations while preserving "
                    "the pose and camera angle of <Picture 1>.")
            yield Case("S7", f"b-{angle}", prompt + note, (*pictures, finished_front))

    if "S8" in selected:
        prompt = (
            "Edit <Picture 1> in place. Change only the rear corset fabric to white with thin pale-blue piping, "
            "as in <Picture 2>. Keep absolutely everything else unchanged, including hair, pose, lace, "
            "ruffles, ribbons, shoes, framing, lighting and background."
        )
        yield Case("S8", "corset-color", prompt, (dress_dir / "back.png", db))

    if "S9" in selected:
        top, shorts = proof / "top.jpg", proof / "model-alt2.jpg"
        skirt_ref = skirt_path(main_root, skirt)
        for angle, model in zip(ANGLES, (mf, ms, mb)):
            top_text = (
                "Replace the tank with the exact royal-blue velvet V-neck short-sleeved wrap top in <Picture 2>. "
                "Match the overlapping front panels, side tie and directional velvet sheen wherever the angle "
                "naturally shows them. Infer a continuous blue velvet back and side construction from the same "
                "front reference; let the arm and hair naturally occlude the garment."
            )
            if not skirt_only:
                yield Case("S9", f"a-top-{angle}",
                           fitting_prompt(angle, top_text + " Keep the original black shorts."), (model, top))
                shorts_text = (
                    " Replace the black shorts with the mid-blue denim shorts in <Picture 3>. Use only "
                    "the denim shorts in Picture 3. Match the wash, cut, pocket seams and lightly frayed hem. "
                    "Infer plain back pockets and side seams from the same material; let the top overlap the waistband."
                )
                yield Case("S9", f"b-top-shorts-{angle}", fitting_prompt(angle, top_text + shorts_text),
                           (model, top, shorts))
            if skirt_ref:
                skirt_text = (
                    "Replace only the black shorts with the skirt shown in <Picture 2>. Keep the original white "
                    "tank. Match the actual fabric, color, silhouette, waistband and hem length. Render naturally "
                    "visible details from this view, inferring hidden construction from the same garment."
                )
                yield Case("S9", f"c-skirt-{angle}", fitting_prompt(angle, skirt_text), (model, skirt_ref))
        if not skirt_ref:
            print("S9c：未提供半身裙参考图，暂跳过。")

    if "S10" in selected:
        # The installed tokenizer's batching ceiling is 99,999,999 tokens. Test a bounded
        # working range without attempting allocations of that size on the shared GPU.
        for language, base, phrase, lengths in (
            ("en", front, " Preserve the original studio pose and garment trim.", (4096, 8192, 16384)),
            ("zh", ZH_FRONT, " 保留原影棚站姿和服装滚边。", (1024, 2048, 4096)),
        ):
            for size in lengths:
                tail = size - len(base)
                extension = (phrase * (1 + tail // len(phrase)))[:tail]
                yield Case("S10", f"{language}-{size}", base + extension, (mf, df))
