from PIL import Image, ImageDraw, ImageFilter
import os

S = 1024
build_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'build')
os.makedirs(build_dir, exist_ok=True)

# Teal gradient rounded-square background
grad = Image.new('RGBA', (S, S), (0, 0, 0, 0))
px = grad.load()
for y in range(S):
    for x in range(S):
        t = (x + y) / (2 * (S - 1))
        r = int(11 + (13 - 11) * t)
        g = int(116 + (148 - 116) * t)
        b = int(110 + (136 - 110) * t)
        px[x, y] = (r, g, b, 255)
mask = Image.new('L', (S, S), 0)
md = ImageDraw.Draw(mask)
md.rounded_rectangle((28, 28, S - 28, S - 28), radius=230, fill=255)
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
img.paste(grad, (0, 0), mask)

# Soft accent glow
glow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.ellipse((610, -220, 1250, 420), fill=(94, 234, 212, 72))
glow = glow.filter(ImageFilter.GaussianBlur(70))
glow_mask = Image.new('L', (S, S), 0)
ImageDraw.Draw(glow_mask).rounded_rectangle((28, 28, S - 28, S - 28), radius=230, fill=255)
img = Image.alpha_composite(img, Image.composite(glow, Image.new('RGBA', (S, S), (0, 0, 0, 0)), glow_mask))

# Paper shadow
shadow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
sd = ImageDraw.Draw(shadow)
sd.rounded_rectangle((190, 210, 700, 860), radius=50, fill=(2, 30, 34, 115))
shadow = shadow.filter(ImageFilter.GaussianBlur(28))
img = Image.alpha_composite(img, shadow)

# Paper sheet
d = ImageDraw.Draw(img)
d.rounded_rectangle((170, 170, 670, 835), radius=44, fill=(248, 252, 253, 255))
d.rounded_rectangle((170, 170, 670, 835), radius=44, outline=(7, 74, 72, 255), width=10)
# Header bar + text lines
d.rounded_rectangle((232, 250, 500, 292), radius=20, fill=(13, 148, 136, 255))
d.rounded_rectangle((232, 354, 600, 390), radius=18, fill=(148, 163, 184, 255))
d.rounded_rectangle((232, 438, 550, 474), radius=18, fill=(148, 163, 184, 255))
d.rounded_rectangle((232, 522, 470, 558), radius=18, fill=(148, 163, 184, 255))
# Little annotation curve on paper
d.line([(238, 700), (320, 650), (392, 720), (456, 642), (530, 700)], fill=(234, 88, 12, 255), width=26, joint='curve')
for cx, cy in [(238, 700), (320, 650), (392, 720), (456, 642), (530, 700)]:
    d.ellipse((cx - 13, cy - 13, cx + 13, cy + 13), fill=(234, 88, 12, 255))

# Pen: dark outline, orange body, dark nib
def round_line(draw, p1, p2, width, fill):
    draw.line([p1, p2], fill=fill, width=width)
    rad = width / 2
    for x, y in (p1, p2):
        draw.ellipse((x - rad, y - rad, x + rad, y + rad), fill=fill)

round_line(d, (612, 760), (838, 410), 132, (5, 56, 58, 255))
round_line(d, (612, 760), (838, 410), 96, (245, 158, 11, 255))
round_line(d, (838, 410), (884, 338), 74, (23, 37, 54, 255))
round_line(d, (677, 704), (770, 558), 20, (253, 230, 138, 255))
# Pen clip/cap ring
round_line(d, (790, 448), (860, 504), 28, (146, 64, 14, 255))

img = img.resize((256, 256), Image.LANCZOS)
img.save(os.path.join(build_dir, 'icon.png'))
sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
img.save(os.path.join(build_dir, 'icon.ico'), format='ICO', sizes=sizes)
print('icon written', img.size)
