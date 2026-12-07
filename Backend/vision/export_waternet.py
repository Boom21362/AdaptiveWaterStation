"""Export the trained water branch. The lab's source is needed only at export time."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import tarfile
import tempfile

import torch
from torch import nn
import torch.nn.functional as F


class WaterOnly(nn.Module):
    def __init__(self, net):
        super().__init__()
        self.stem, self.layer1 = net.stem, net.layer1
        self.layer2, self.layer3 = net.layer2, net.layer3
        self.head, self.none_out = net.head, net.none_out
        self.row = nn.Conv1d(net.rows_out.in_channels, 1, 1)
        self.row.load_state_dict({k: v[:1] for k, v in net.rows_out.state_dict().items()})

    def forward(self, image):
        f1 = self.layer1(self.stem(image))
        f2 = self.layer2(f1)
        f3 = self.layer3(f2)
        rows = f1.shape[2]
        features = [F.adaptive_avg_pool2d(f, (rows, 4)) for f in (f1, f2, f3)]
        z = torch.cat(features, 1).permute(0, 1, 3, 2).reshape(image.shape[0], -1, rows)
        z = self.head(z)
        water = F.interpolate(self.row(z), size=image.shape[2], mode='linear', align_corners=False)
        none = self.none_out(torch.cat([z.mean(2), z.amax(2)], 1))
        return torch.cat([water[:, 0], none], 1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('lab', type=Path, help='directory containing the training waternet.py')
    parser.add_argument('checkpoint', type=Path)
    parser.add_argument('archive', type=Path)
    args = parser.parse_args()
    sys.path.insert(0, str(args.lab.resolve()))
    import waternet

    torch.set_num_threads(2)
    net, _ = waternet.load(args.checkpoint)
    model = WaterOnly(net).eval()
    example = torch.randn(1, 3, waternet.H_IN, waternet.W_IN)
    with torch.no_grad(), tempfile.TemporaryDirectory() as tmp:
        compiled = torch.jit.freeze(torch.jit.trace(model, example))
        for tensor in (example, torch.zeros_like(example), torch.randn_like(example)):
            torch.testing.assert_close(compiled(tensor), net(tensor)[0], atol=2e-5, rtol=1e-5)
        path = Path(tmp)
        compiled.save(str(path / 'water.pt'))
        (path / 'model.json').write_text(json.dumps({
            'checkpoint_sha256': hashlib.sha256(args.checkpoint.read_bytes()).hexdigest(),
            'input_height': waternet.H_IN, 'input_width': waternet.W_IN,
            'mean': waternet.MEAN.tolist(), 'std': waternet.STD.tolist(),
        }))
        with tarfile.open(args.archive, 'w:gz') as out:
            for name in ('water.pt', 'model.json'):
                out.add(path / name, arcname=name)


if __name__ == '__main__':
    main()
