"""Resident SageMaker HTTP handler for the shoulder camera."""
import io
import json
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, HTTPServer

import numpy as np
from PIL import Image
import torch

MAX_BYTES = 1024 * 1024


class Predictor:
    def __init__(self, directory, roi):
        self.meta = json.loads((directory / 'model.json').read_text())
        self.model = torch.jit.load(str(directory / 'water.pt'), map_location='cpu').eval()
        self.roi = tuple(map(float, roi.split(',')))
        x0, y0, x1, y1 = self.roi
        if not (0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1):
            raise ValueError('VISION_ROI must be normalized left,top,right,bottom')

    @torch.inference_mode()
    def predict(self, jpeg):
        with Image.open(io.BytesIO(jpeg)) as image:
            w, h = image.size
            if image.format != 'JPEG' or w * h > 4_000_000:
                raise ValueError('Expected a camera JPEG of at most four megapixels')
            box = tuple(round(v * n) for v, n in zip(self.roi, (w, h, w, h)))
            if box[0] >= box[2] or box[1] >= box[3]:
                raise ValueError('Crop too small')
            crop = image.crop(box).convert('RGB').resize(
                (self.meta['input_width'], self.meta['input_height']), Image.Resampling.BILINEAR)
        pixels = np.asarray(crop, dtype=np.float32) / 255
        tensor = (pixels - np.array(self.meta['mean'], np.float32)) / np.array(self.meta['std'], np.float32)
        logits = self.model(torch.from_numpy(tensor.transpose(2, 0, 1).copy()).unsqueeze(0))
        probs = logits.softmax(-1)[0].numpy()
        if not np.isfinite(probs).all():
            raise RuntimeError('Non-finite prediction')
        p_none = float(probs[-1])
        row = None
        if p_none < .5:
            peak = int(np.argmax(probs[:-1]))
            rows = np.arange(max(0, peak - 6), min(len(probs) - 1, peak + 7))
            local = np.average(rows, weights=probs[rows])
            row = float(np.clip(box[1] + (local + .5) * (box[3] - box[1]) / (len(probs) - 1) - .5,
                                box[1], box[3] - 1))
        return dict(water_y=row, p_no_visible_water=p_none, frame_size=[w, h], crop_px=box,
                    checkpoint_sha256=self.meta['checkpoint_sha256'])


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, data):
        body = json.dumps(data, allow_nan=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(200 if self.path == '/ping' else 404, {})

    def do_POST(self):
        if self.path != '/invocations':
            return self.reply(404, {})
        if self.headers.get('Content-Type', '').split(';')[0] != 'image/jpeg':
            return self.reply(415, {'error': 'expected_jpeg'})
        try:
            count = int(self.headers.get('Content-Length', '0'))
            if not 0 < count <= MAX_BYTES:
                return self.reply(413, {'error': 'invalid_size'})
            result = self.server.predictor.predict(self.rfile.read(count))
        except (OSError, ValueError, Image.DecompressionBombError):
            return self.reply(400, {'error': 'invalid_image'})
        except Exception:
            return self.reply(500, {'error': 'inference_failed'})
        self.reply(200, result)


if __name__ == '__main__':
    torch.set_num_threads(max(1, min(4, os.cpu_count() or 1)))
    model = Predictor(Path(os.getenv('MODEL_DIR', '/opt/ml/model')), os.getenv('VISION_ROI', '0,0,1,1'))
    with HTTPServer(('0.0.0.0', 8080), Handler) as server:
        server.predictor = model
        server.serve_forever()
