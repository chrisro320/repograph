import argparse
from io import BytesIO
import json
import math
from pathlib import Path
import random
import shutil
import struct
import subprocess
import wave

from PIL import Image, ImageDraw, ImageFont

DEMO = Path(__file__).resolve().parents[2] / 'examples/demo-project'
MAP = 'reference/pier-chart.png'
MARKUP = 'reference/pier-chart-markup.png'
CONTOURS = 'design/studies/contours-detail.png'
BASELINE = 'reference/contours-baseline.png'
RAIN = 'scratch/shots/rain-overlay.png'
COPY_SOURCE = 'viewer/public/controls/scale-toggle.png'
COPY = 'viewer/dist/controls/scale-toggle.png'
PALETTES = [('#0a2432', '#14394b', '#2c6272', '#93cfc0', '#ffc877'),
            ('#262846', '#473963', '#766477', '#efc9ac', '#f4ae6f'),
            ('#163a36', '#285c4e', '#4c7964', '#d2e1a5', '#f0bb83'),
            ('#21304b', '#355468', '#627e85', '#b8d8df', '#ef9b7e')]


def label(draw, at, text, color, size=15):
    draw.text(at, text, font=ImageFont.load_default(size=size), fill=color)


def chart(name, serial, family=0, edition=0):
    rng = random.Random(serial)
    width, height = (480, 300) if family != 1 else (340, 400)
    deep, mid, land, line, accent = PALETTES[serial % len(PALETTES)]
    im = Image.new('RGB', (width, height), deep)
    draw = ImageDraw.Draw(im)
    for x in range(0, width, 24):
        draw.line((x, 0, x, height), fill=mid)
    for y in range(0, height, 24):
        draw.line((0, y, width, y), fill=mid)
    draw.rectangle((14, 14, width - 15, height - 15), outline=land)
    if family == 1:
        cx, cy = width // 2, 175
        draw.ellipse((cx-104, cy-95, cx+104, cy+113), fill=mid, outline=line, width=2)
        draw.polygon([(cx-91, cy+112), (cx-61, cy+48), (cx-22, cy+31), (cx+22, cy+31), (cx+63, cy+52), (cx+91, cy+112)], fill=land)
        draw.ellipse((cx-36, cy-39, cx+36, cy+39), fill=accent)
        draw.polygon([(cx-49, cy-20), (cx-24, cy-50), (cx+24, cy-50), (cx+51, cy-20)], fill=line)
        draw.line((cx-49, cy-20, cx+51, cy-20), fill=deep, width=4)
        for side in (-1, 1):
            draw.ellipse((cx+18*side-2, cy-3, cx+18*side+2, cy+2), fill=deep)
        draw.arc((cx-11, cy+10, cx+11, cy+23), 17, 163, fill=deep, width=2)
    elif family == 2:
        cx, cy = width // 2, 128
        for radius in (42, 68, 90):
            draw.ellipse((cx-radius, cy-radius, cx+radius, cy+radius), outline=land)
        shape = [(cx+(34 + 23*(k%2))*math.cos(k*math.pi/6), cy+(34+23*(k%2))*math.sin(k*math.pi/6)) for k in range(12)]
        draw.polygon(shape, fill=mid, outline=line, width=3)
        draw.rounded_rectangle((cx-21, cy-21, cx+21, cy+21), 8, outline=accent, width=3)
        draw.line((cx-109, cy, cx-61, cy), fill=line, width=2)
        draw.line((cx+60, cy, cx+109, cy), fill=line, width=2)
    else:
        phase = rng.uniform(0, 2*math.pi)
        for layer in range(22):
            contour = [(x, 42+layer*8+int(29*math.sin(x/76+phase+layer/12)+19*math.cos(x/109-layer/9))) for x in range(-2, width+4, 4)]
            if layer in (2, 11, 21):
                draw.polygon([*contour, (width, height), (0, height)], fill=land if layer != 11 else mid)
            draw.line(contour, fill=line if layer%5 == 1 else mid, width=2 if layer%5 == 1 else 1)
        stops = [(72, 160), (140, 126), (222, 142), (314, 94+edition*13), (397, 120)]
        if family == 3 or edition:
            draw.line(stops, fill=accent, width=3)
        for i, (x, y) in enumerate(stops):
            draw.ellipse((x-7, y-7, x+7, y+7), fill=deep, outline=accent, width=2)
            if edition:
                label(draw, (x+11, y-10), f'{i+1:02}', accent, 12)
    draw.rectangle((15, height-61, width-16, height-16), fill=deep)
    draw.line((16, height-61, width-16, height-61), fill=accent, width=2)
    label(draw, (25, 23), 'TERNLINE / FIELD ATLAS', line, 12)
    label(draw, (25, height-51), name.replace('-', ' ').upper(), accent, 18)
    label(draw, (26, height-31), f'FIELD SHEET  /  {serial:03}   •   {"REVISED" if edition else "BASELINE"}', line, 11)
    return im


def swatch(i):
    im = Image.new('RGB', (96, 96), PALETTES[i % 4][0])
    draw = ImageDraw.Draw(im)
    colors = PALETTES[(i // 4) % 4]
    for n in range(4):
        draw.rounded_rectangle((8+n*21, 12, 22+n*21, 64), 4, fill=colors[n+1])
    label(draw, (8, 70), f'ATLAS {i:03}', colors[-1], 12)
    return im


def save(root, path, image, fmt=None):
    target = root / path
    target.parent.mkdir(parents=True, exist_ok=True)
    image.save(target, format=fmt)


def glb(path):
    vertices, colors, indices = [], [], []
    rings = [(-.78, .14, (.08, .24, .28)), (-.50, .44, (.08, .39, .39)),
             (-.27, .47, (.92, .43, .12)), (.02, .36, (.99, .68, .26)),
             (.12, .14, (.16, .57, .54)), (.57, .08, (.78, .85, .65)), (.63, .16, (1, .61, .17)),
             (.78, .10, (1, .82, .39)), (.78, .00, (1, .82, .39))]
    sides = 20
    for level, radius, color in rings:
        for i in range(sides):
            angle = 2*math.pi*i/sides
            vertices.extend([radius*math.cos(angle), level, radius*math.sin(angle)])
            colors.extend([c*(.88 + .12*math.cos(angle)) for c in color])
    for row in range(len(rings)-1):
        for i in range(sides):
            a, b = row*sides+i, row*sides+(i+1)%sides
            indices.extend([a, a+sides, b, b, a+sides, b+sides])
    position = struct.pack(f'<{len(vertices)}f', *vertices)
    color = struct.pack(f'<{len(colors)}f', *colors)
    index = struct.pack(f'<{len(indices)}H', *indices)
    data = position + color + index
    views = [dict(buffer=0, byteOffset=offset, byteLength=length, target=target) for offset, length, target in
             [(0, len(position), 34962), (len(position), len(color), 34962), (len(position)+len(color), len(index), 34963)]]
    model = dict(asset=dict(version='2.0'), scene=0, scenes=[dict(nodes=[0])], nodes=[dict(mesh=0, name='Ternline survey buoy')],
                 meshes=[dict(primitives=[dict(attributes={'POSITION': 0, 'COLOR_0': 1}, indices=2, material=0)])],
                 materials=[dict(doubleSided=True, pbrMetallicRoughness=dict(metallicFactor=0, roughnessFactor=.8))],
                 buffers=[dict(byteLength=len(data))], bufferViews=views,
                 accessors=[dict(bufferView=0, componentType=5126, count=len(vertices)//3, type='VEC3',
                                 min=[min(vertices[i::3]) for i in range(3)], max=[max(vertices[i::3]) for i in range(3)]),
                            dict(bufferView=1, componentType=5126, count=len(colors)//3, type='VEC3'),
                            dict(bufferView=2, componentType=5123, count=len(indices), type='SCALAR')])
    header = json.dumps(model, separators=(',', ':')).encode()
    header += b' ' * (-len(header) % 4)
    data += b'\0' * (-len(data) % 4)
    chunks = struct.pack('<I4s', len(header), b'JSON') + header + struct.pack('<I4s', len(data), b'BIN\0') + data
    path.write_bytes(struct.pack('<4sII', b'glTF', 2, 12+len(chunks)) + chunks)


def training(root):
    folder = root / 'design/training'
    folder.mkdir(parents=True, exist_ok=True)
    rate = 16000
    with wave.open(str(folder / 'station-signal.wav'), 'wb') as audio:
        audio.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        audio.writeframes(b''.join(struct.pack('<h', int(9600*max(0, math.sin(math.pi*(t/rate % .5)*2))**3
                                                           *math.sin(2*math.pi*(440+110*(t//8000))*t/rate)))
                                  for t in range(int(rate*1.5))))
    frames = BytesIO()
    for i in range(24):
        im = chart('Station scan', 8, 2).resize((384, 240))
        draw = ImageDraw.Draw(im)
        x = 34+i*13
        draw.line((x, 42, x, 178), fill='#ffc877', width=2)
        draw.ellipse((x-6, 101, x+6, 113), fill='#ffc877')
        frames.write(im.tobytes())
    subprocess.run(['ffmpeg', '-nostdin', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'rgb24',
                    '-video_size', '384x240', '-framerate', '12', '-i', '-', '-threads', '1', '-an', '-c:v',
                    'libx264', '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(folder / 'station-scan.mp4')],
                   input=frames.getvalue(), check=True)


def generate(root):
    groups = {
        'design/covers': ['cover-a-dusk.jpg', 'cover-b-mist.jpg', 'cover-c-crossing.jpg', 'cover-final.jpg',
                          'cover-export-check.jpg', 'cover-mark-preview.jpg', 'cover-crop-check.jpg'],
        'design/portraits': ['portrait-hydrographer.png', 'portrait-pilot.png', 'portrait-technician.png',
                             'portrait-inspector.png', 'portrait-crew.jpg'],
        'design/storyboards': ['sequence-01-soundings.jpg', 'sequence-02-launch.jpg', 'sequence-03-return.jpg'],
        'design/palette': ['estuary-dusk.jpg', 'estuary-morning.jpg', 'channel-noon.jpg'],
        'design/studies/previews': ['receiver-front.jpg', 'receiver-side.jpg', 'beacon-front.jpg', 'beacon-side.jpg', 'tripod-study.jpg'],
        'design/markers': ['waypoint-diamond.png', 'waypoint-ring.png', 'waypoint-compass.png'],
        'viewer/public/controls': ['scale-toggle.png', 'marker-beacon.png', 'sample-pin.png'],
        'design/widgets': ['widget-receiver.png'],
        'design/models': ['receiver-closed.jpg'],
        'design/studies': ['overview.jpg', 'contours-detail.png'],
        'reference': ['pier-chart.png', 'pier-chart-markup.png', 'archived-route.png'],
        'work-items/route-audit': ['route-sketch.png'],
        'scratch': ['stale-contact-sheet.png'],
        'scratch/shots': ['rain-overlay.png'],
    }
    for n, (folder, names) in enumerate(groups.items()):
        family = 1 if n == 1 else 2 if n in range(4, 9) else 3 if n in (2, 11) else 0
        for i, name in enumerate(names):
            path = f'{folder}/{name}'
            serial = 14 if path in (MAP, MARKUP) else n*11+i
            title = Path(name).stem
            if path in (MAP, MARKUP):
                title = 'Pier chart'
            edition = int(path in (MARKUP, CONTOURS))
            save(root, path, chart(title, serial, family, edition))
    for path, n in [('design/studies/station-proof.png', 40), ('work-items/review/signal-trial/scan-proof.png', 44)]:
        save(root, path, chart('Proof export', n), 'JPEG')
    for i in range(1, 91):
        save(root, f'viewer/public/swatches/swatches-{i:03}.webp', swatch(i))
    for i in range(1, 9):
        save(root, f'design/palette/tones/tone-{i:02}.webp', swatch(99+i))
    save(root, BASELINE, chart('Contours detail', 100))
    for duplicate in ('route-export-copy.png', 'route-export-review.png'):
        shutil.copyfile(root / 'reference/archived-route.png', root / 'reference' / duplicate)
    (root / COPY).parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(root / COPY_SOURCE, root / COPY)
    glb(root / 'design/models/survey-buoy.glb')
    training(root)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', default=DEMO, type=Path)
    generate(parser.parse_args().root)
