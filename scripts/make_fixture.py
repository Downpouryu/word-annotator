from docx import Document
from docx.shared import Cm, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
from PIL import Image, ImageDraw, ImageFont
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, 'fixtures')
os.makedirs(FIX, exist_ok=True)

# A simple embedded PNG so the demo also exercises image rendering.
img = Image.new('RGB', (900, 380), '#ecfeff')
d = ImageDraw.Draw(img)
for i in range(900):
    t = i / 899
    d.line([(i, 0), (i, 380)], fill=(int(224 + 31 * t), int(242 + 5 * t), int(254 - 20 * t)))
d.rounded_rectangle((36, 36, 864, 344), radius=30, outline='#0f766e', width=6)
d.ellipse((100, 100, 260, 260), fill='#f59e0b', outline='#0b5e58', width=5)
d.rounded_rectangle((310, 110, 790, 166), radius=18, fill='#0f766e')
d.rounded_rectangle((310, 196, 680, 232), radius=14, fill='#64748b')
d.rounded_rectangle((310, 256, 760, 292), radius=14, fill='#94a3b8')
try:
    font = ImageFont.truetype(os.path.join(os.environ.get('WINDIR', 'C:/Windows'), 'Fonts', 'segoeui.ttf'), 34)
    d.text((335, 113), 'DOCX  /  ANNOTATION DEMO', font=font, fill='white')
except Exception:
    pass
image_path = os.path.join(FIX, 'demo-image.png')
img.save(image_path)

doc = Document()
sec = doc.sections[0]
sec.page_width = Cm(21.0)
sec.page_height = Cm(29.7)
sec.top_margin = Cm(2.0)
sec.bottom_margin = Cm(2.0)
sec.left_margin = Cm(2.1)
sec.right_margin = Cm(2.1)

def set_font(run, name='Microsoft YaHei', size=None, bold=None, color=None):
    run.font.name = name
    run._element.rPr.rFonts.set(qn('w:eastAsia'), name)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if color is not None:
        run.font.color.rgb = RGBColor.from_string(color)

for style_name in ['Normal', 'Title', 'Heading 1', 'Heading 2', 'List Bullet', 'List Number']:
    try:
        st = doc.styles[style_name]
        st.font.name = 'Microsoft YaHei'
        st.element.rPr.rFonts.set(qn('w:eastAsia'), 'Microsoft YaHei')
        if style_name == 'Normal':
            st.font.size = Pt(11)
    except Exception:
        pass

def para(text, style=None, size=11, bold=False, color=None, align=None):
    p = doc.add_paragraph(style=style) if style else doc.add_paragraph()
    r = p.add_run(text)
    set_font(r, size=size, bold=bold, color=color)
    if align is not None:
        p.alignment = align
    p.paragraph_format.space_after = Pt(6)
    return p

def heading(text, level=1):
    p = doc.add_paragraph(style='Heading ' + str(level))
    r = p.add_run(text)
    set_font(r, size=22 if level == 1 else 16, bold=True, color='0F766E' if level == 1 else '0F172A')
    return p

def shade(cell, hex_fill):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), hex_fill)
    tcPr.append(shd)

def table(rows, widths=None):
    t = doc.add_table(rows=len(rows), cols=len(rows[0]))
    t.style = 'Table Grid'
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    for ri, row in enumerate(rows):
        for ci, value in enumerate(row):
            cell = t.cell(ri, ci)
            cell.text = ''
            p = cell.paragraphs[0]
            r = p.add_run(str(value))
            set_font(r, size=10.5, bold=(ri == 0), color='FFFFFF' if ri == 0 else '0F172A')
            if ri == 0:
                shade(cell, '0F766E')
            elif ri % 2 == 0:
                shade(cell, 'F0FDFA')
    if widths:
        for row in t.rows:
            for i, w in enumerate(widths):
                row.cells[i].width = Cm(w)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)
    return t

# ---------------- Page 1 ----------------
para('WordAnnotator', size=12, bold=True, color='0F766E')
para('教学白板批注示例', style='Title', size=32, bold=True, color='0F172A')
para('只读文档  ×  自由手绘  ×  触控优化', size=15, bold=True, color='475569')
para('这是一份用于验收和演示的多页文档。你可以在页面上方用触控笔、手指或鼠标自由书写；原文档的每一个字节都不会被修改。', size=11.5)
para('本页包含：标题、段落、表格和列表。批注保存为同目录下的“教学示例.docx.annotations.json”。', size=11.5)
table([
    ['验收项目', '预期表现', '备注'],
    ['文档渲染', '段落 / 标题 / 表格 / 图片', '只读显示'],
    ['批注保存', '独立 sidecar 文件', '不改写 .docx'],
    ['触控书写', '笔优先 / 手掌忽略 / 多指并发', '白板重点'],
    ['缩放对齐', '缩放、滚动后批注仍贴合页面', '页面坐标系'],
], widths=[3.6, 7.8, 4.5])
para('操作提示：所有功能都通过顶部工具栏按钮完成，不需要键盘快捷键。', size=11, bold=True, color='B45309')
para('滚轮只负责上下滚动文档；缩放请点击工具栏的“缩小 / 放大”按钮，或在绘制模式下使用双指手势。', size=11)
doc.add_page_break()

# ---------------- Page 2 ----------------
heading('一、阅读理解：抓住关键词')
para('请阅读下面的短文，并用笔在关键句下方画线。可以切换颜色和粗细，让不同层次的信息更容易区分。')
para('清晨的校园很安静，只有风吹过树叶的沙沙声。第一缕阳光越过教学楼，落在操场的跑道上。同学们陆续走进校门，新的一天开始了。', size=12)
para('老师常说：“读书要像寻宝，先找到线索，再慢慢拼出完整的答案。”于是，我们在每一段话里圈出人物、时间、地点和事件，再把它们连成一条清楚的线。', size=12)
doc.add_picture(image_path, width=Cm(15.2))
doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
para('图 1  演示图片（课程封面示意图）', size=9.5, color='64748B', align=WD_ALIGN_PARAGRAPH.CENTER)
para('学习任务', style='Heading 2')
for item in ['用红色笔圈出表示时间的词语。', '用蓝色笔画出两句你最喜欢的描写。', '用荧光笔标出文章的中心句。']:
    para(item, style='List Bullet', size=11.5)
doc.add_page_break()

# ---------------- Page 3 ----------------
heading('二、数学探究：从图形到规律')
para('下面是“图形与规律”课堂活动的记录表。请在表格右侧或页面空白处写出你的发现，并用不同颜色的笔标注推导过程。')
table([
    ['序号', '图形名称', '边数', '内角和', '发现'],
    ['1', '三角形', '3', '180°', '……'],
    ['2', '四边形', '4', '360°', '……'],
    ['3', '五边形', '5', '540°', '……'],
    ['4', '六边形', '6', '720°', '……'],
    ['n', 'n 边形', 'n', '(n − 2) × 180°', '……'],
], widths=[1.5, 3.6, 2.0, 4.0, 4.8])
para('想一想：为什么每增加一条边，内角和就增加 180°？', size=12, bold=True)
para('你可以在这一页画出辅助线，把多边形分成若干个三角形，再把你的推理过程写下来。每种颜色可以代表一种思路。')
para('提示：荧光笔是半透明的，适合标记但不遮挡下方文字；橡皮擦按整笔擦除，误擦后可以立即点击“撤销”。', size=11, color='475569')
para('挑战题', style='Heading 2')
para('一个多边形的内角和为 1260°，它有几条边？请写出完整的计算过程。', size=12)
doc.add_page_break()

# ---------------- Page 4 ----------------
heading('三、课堂练习：用自己的话讲清楚')
para('请独立完成下面的练习，然后在小组内交流：你是怎样找到答案的？')
for i, item in enumerate([
    '用一句话概括文章的主要内容。',
    '找出文中的两个比喻句，并说明它们分别把什么比作什么。',
    '如果删去最后一段，文章的表达效果会有什么变化？',
    '联系生活实际，谈谈你对“读书如寻宝”的理解。',
], 1):
    para(str(i) + '. ' + item, size=12)
para('我的答案', style='Heading 2')
for _ in range(4):
    para('_' * 74, size=12, color='94A3B8')
doc.add_page_break()

# ---------------- Page 5 ----------------
heading('四、板书设计：让思路看得见')
para('一块好的白板，不只写下答案，更要留下思考的足迹。')
para('中心主题：____________________________', size=13, bold=True)
para('分支一：____________________________________________________________')
para('分支二：____________________________________________________________')
para('分支三：____________________________________________________________')
para('分支四：____________________________________________________________')
para('请用箭头把相关的关键词连接起来，形成一张概念图。可以使用至少三种颜色：红色表示重点，蓝色表示例子，绿色表示自己的疑问。')
para('温馨提示', style='Heading 2')
para('点击“清屏”会清除当前文档的全部批注并要求二次确认；确认后仍然可以点击“撤销”恢复。清屏之后继续书写，撤销栈会按操作顺序正常工作。', size=11.5)
para('关闭窗口时，如果存在未保存的改动，会出现“保存 / 不保存 / 取消”三个选择。没有改动时会直接关闭，不会打扰你。', size=11.5)
doc.add_page_break()

# ---------------- Page 6 ----------------
heading('五、课后延伸')
para('把今天的发现带回生活：观察一件小事，用三步把它讲清楚——先说什么，再说什么，最后留下什么。')
para('')
para('—— 本页是文档的最后一页 ——', size=14, bold=True, color='0F766E', align=WD_ALIGN_PARAGRAPH.CENTER)
para('可以在本页自由练习：切换颜色、调整粗细、开启荧光笔，或用激光笔做一次课堂演示。', size=11.5, align=WD_ALIGN_PARAGRAPH.CENTER)

out = os.path.join(FIX, '教学示例.docx')
doc.save(out)
print('fixture written:', out, os.path.getsize(out))
