"""P0-3：用 ComfyUI 内置节点 + RealESRGAN_x4plus 把 D 组 2K 结果放大到 2432x4096，并与普通插值放大对比。"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request
import uuid

from PIL import Image

BASE = 'http://127.0.0.1:8189'
MAIN = r'D:\yunying_project\aicg学习\imagerunning'
RAW = os.path.join(MAIN, 'spike', 'outputs', 'p03')
EVIDENCE = os.path.join(MAIN, 'evidence', 'P0-3')
SRC = os.path.join(RAW, 'D-2k-structured-priority.png')
LOCK = os.path.join(MAIN, '.gpu.lock')
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
TARGET = (2432, 4096)


def req(path, data=None, headers=None):
    request = urllib.request.Request(BASE + path, data=data, headers=headers or {})
    with OPENER.open(request, timeout=120) as response:
        return response.read()


def upload(path, subfolder):
    boundary = uuid.uuid4().hex
    name = os.path.basename(path)
    parts = [
        f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
        for key, value in (('type', 'input'), ('subfolder', subfolder), ('overwrite', 'true'))
    ]
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{name}"\r\n'
        f'Content-Type: image/png\r\n\r\n'.encode()
    )
    with open(path, 'rb') as file:
        body = b''.join(parts) + file.read() + f'\r\n--{boundary}--\r\n'.encode()
    result = json.loads(req('/upload/image', body, {'Content-Type': f'multipart/form-data; boundary={boundary}'}))
    return (result['subfolder'] + '/' if result.get('subfolder') else '') + result['name']


def crop_board(images, boxes, out):
    rows = []
    for box in boxes:
        tiles = []
        for image in images:
            width, height = image.size
            tiles.append(image.crop((int(box[0] * width), int(box[1] * height), int(box[2] * width), int(box[3] * height))))
        rows.append(tiles)
    board_width = max(sum(tile.width for tile in row) + 10 * (len(row) - 1) for row in rows)
    board_height = sum(max(tile.height for tile in row) for row in rows) + 10 * (len(rows) - 1)
    board = Image.new('RGB', (board_width, board_height), 'white')
    y = 0
    for row in rows:
        x = 0
        for tile in row:
            board.paste(tile, (x, y))
            x += tile.width + 10
        y += max(tile.height for tile in row) + 10
    board.save(out, quality=92)


def main():
    print('upscale models:', json.loads(req('/models/upscale_models')))
    queue = json.loads(req('/queue'))
    if queue['queue_running'] or queue['queue_pending']:
        sys.exit('ComfyUI 队列里还有其他任务')
    descriptor = os.open(LOCK, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    os.write(descriptor, f'P0-3-upscale | 总控 | {time.strftime("%Y-%m-%dT%H:%M:%S")}\n'.encode('utf-8'))
    os.close(descriptor)
    try:
        image = upload(SRC, 'p03')
        workflow = {
            '1': {'class_type': 'LoadImage', 'inputs': {'image': image}},
            '2': {'class_type': 'UpscaleModelLoader', 'inputs': {'model_name': 'RealESRGAN_x4plus.pth'}},
            '3': {'class_type': 'ImageUpscaleWithModel', 'inputs': {'upscale_model': ['2', 0], 'image': ['1', 0]}},
            '4': {'class_type': 'ImageScale', 'inputs': {
                'image': ['3', 0], 'upscale_method': 'lanczos', 'width': TARGET[0], 'height': TARGET[1], 'crop': 'disabled',
            }},
            '5': {'class_type': 'SaveImage', 'inputs': {'images': ['4', 0], 'filename_prefix': 'p03/D-4k-realesrgan'}},
        }
        started = time.time()
        payload = json.dumps({'prompt': workflow, 'client_id': uuid.uuid4().hex}).encode()
        prompt_id = json.loads(req('/prompt', payload, {'Content-Type': 'application/json'}))['prompt_id']
        while True:
            history = json.loads(req('/history/' + prompt_id))
            entry = history.get(prompt_id)
            if entry and entry.get('status', {}).get('completed') is not None and entry['status'].get('status_str'):
                break
            if time.time() - started > 600:
                sys.exit('放大超时')
            time.sleep(1)
        seconds = round(time.time() - started, 1)
        print('status:', entry['status']['status_str'], 'seconds:', seconds)
        info = entry['outputs']['5']['images'][0]
        query = urllib.parse.urlencode({'filename': info['filename'], 'subfolder': info['subfolder'], 'type': info['type']})
        out = os.path.join(RAW, 'D-4k-realesrgan.png')
        with open(out, 'wb') as file:
            file.write(req('/view?' + query))
    finally:
        os.remove(LOCK)

    upscaled = Image.open(out).convert('RGB')
    plain = Image.open(SRC).convert('RGB').resize(TARGET, Image.LANCZOS)
    print('4K output', upscaled.size, round(os.path.getsize(out) / 1e6, 1), 'MB')
    os.makedirs(EVIDENCE, exist_ok=True)
    # 每行：左为普通插值放大 2 倍，右为 RealESRGAN；第一行脸部，第二行领口与蕾丝，第三行束腰与蝴蝶结
    crop_board([plain, upscaled], [(0.41, 0.05, 0.59, 0.15), (0.30, 0.15, 0.62, 0.27), (0.36, 0.30, 0.64, 0.42)],
               os.path.join(EVIDENCE, 'upscale-4k-compare.jpg'))
    upscaled.save(os.path.join(EVIDENCE, 'D-4k-realesrgan-preview.jpg'), quality=85)
    print('seconds', seconds)


main()
