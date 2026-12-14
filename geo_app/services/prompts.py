"""提示词与 GeoDSL 语法规范。

包含：GeoDSL v2.0 语法规范全文、出题系统提示词、讲解系统提示词、
出题用户提示词构建函数、讲解消息构建函数，以及 GeoDSL 文本解析辅助函数。
"""

import re

from .topics import DIFFICULTY, GRADE_LABELS, QTYPE, TOPICS

# ==================== GeoDSL v2.0 语法规范全文 ====================
# 以下规范文本原样嵌入系统提示词中，供大模型严格遵循。
GEODSL_SPEC = """GeoDSL v2.0 语法规范：
核心原则：1) 先定义图元，后描述关系，最后给出问题；2) 所有运算符同时支持数学符号和英文关键字两种写法；3) 结构层、渲染层、交互层三层分离；4) 同一份语法输入必须渲染出唯一的几何图形，禁止随机布局。

程序结构：program = block*，block 由块名（META | CANVAS | DEF | STYLE | MARK | GIVEN | AUX | INTERACTIVE | QUESTION）+ 冒号 + 缩进语句组成。注释以 // 开头。
标识符：[A-Z] 开头，可带 ' 或 _数字 后缀（如 A、A'、P_1）；角 ∠ABC；数字可带单位 cm/°/rad。
运算符：= / equal，// / parallel，⊥ / perpendicular，≅ / congruent，~ / similar，: / ratio，∩ / intersects。

META 块：id、grade（数字）、type（calc/proof/choice/fill）、score、source、title（页面显示标题，中文）。

CANVAS 块：mode=coordinate（配 width、height、x_range=[min,max]、y_range=[min,max]、grid、axis、scale_fit、padding）或 mode=auto（配 width、height、unit="cm"、grid、axis、auto_label、scale_fit、padding）。

DEF 块（所有元素先定义后使用）：
基础：point A, B；segment AB；line l / line AB；ray AP；angle ABC / angle 1；vector AB
多边形：triangle ABC；right_triangle ABC [B]（直角顶点B）；isosceles_triangle ABC [A]（顶点A）；equilateral_triangle ABC；parallelogram ABCD；rectangle ABCD；rhombus ABCD；square ABCD；trapezoid ABCD [AB//CD]；right_trapezoid ABCD [A]；isosceles_trapezoid ABCD；regular_polygon ABCDE [n=5]；polygon A,B,C,D,E
圆与曲线：circle O [r=5]；circle O [diameter=AB]；circle O [passes=A]；arc AB [center=O]；sector OAB；chord AB of circle O
派生点（无需声明）：midpoint(AB)、foot(A, BC)、intersection(AB, CD)、circumcenter(△ABC)、incenter(△ABC)、centroid(△ABC)、reflect(A, BC)、divide(AB, 2:3)（AD:DB=2:3）

STYLE 块：.aux:（stroke、stroke_dash=[4,4]、stroke_width）；.highlight:（stroke、stroke_width）；#元素ID: 样式属性=值；global:（font_family、label_color、background）

MARK 块：right_angle at B of ∠ABC；equal_mark on AB, CD；equal_mark on AB, CD [level=2]；equal_angle_mark on ∠ABC, ∠DEF；parallel_mark on AB, CD；length_label AB = 5cm；angle_label ∠ABC = 30°；area_label △ABC = 12cm²；hide_label O；offset_label A [10, -5]

GIVEN 块：
位置关系：AB // CD；AB ⊥ BC；AB intersects CD at E；A, B, C collinear；D lies_on segment BC；D lies_on line BC；A lies_on circle O；AB is_tangent_to circle O at C；O is_center of circle O；AB horizontal；A is_left_of B；C is_above line AB（点 E 在点 A 上方可写作 E is_above A，与 C is_above line AB 同样合法）；∠ACB is_acute；P is_on_minor_arc AB
数量关系：AB = 5cm；AB = CD = EF；AB : BC = 2 : 3；∠ABC = 30°；∠ABC = 2 * ∠ACB；AB + BC = 12；area(△ABC) = 12cm²；perimeter(△ABC) = 24cm；radius(circle O) = 3cm
变换关系：△ABC rotate around C by 60° to △A'B'C；△ABC reflect over BC to △A'BC；△ABC translate by vector AD to △DEF

AUX 块：connect A to E, E on BC（连接已有两点可简写为 connect A to E）；draw perpendicular from A to BC, foot H；extend AB to D, BD = AB；draw parallel to AC through B, meets CD at E；draw tangent from A to circle O, touch point T

INTERACTIVE 块：draggable = [A, B]；toggle_aux = true；realtime_calc = true；slider t: [0, 10, 0.1] = 0；show_answer = true；measure_tool = true

QUESTION 块：1: find length of BC；2: find measure of ∠BAC；3: prove AB = CD；4: prove △ABC ≅ △DEF；5: find area of sector OAB

唯一性强制规则（自动拓扑模式必须满足）：1) 必须指定一条基准边为水平方向（如 BC horizontal）；2) 必须指定关键点的左右/上下方位（如 B is_left_of C、A is_above line BC）；3) 存在多解的场景必须明确限定位置（线段上/延长线上、劣弧/优弧、锐角/钝角）；4) 画布统一使用 scale_fit=true + 固定 padding，消除缩放平移自由度。

标准示例：
META:
  title = "等腰三角形高的计算"
  grade = 8
  type = calc
CANVAS:
  mode = auto
  width = 500
  height = 400
  auto_label = true
  scale_fit = true
  padding = 20
DEF:
  isosceles_triangle ABC [A]
GIVEN:
  AB = AC = 10cm
  BC = 12cm
  BC horizontal
  B is_left_of C
  A is_above line BC
AUX:
  draw perpendicular from A to BC, foot D
  draw BE ⊥ AC, E on AC
MARK:
  right_angle at D of ∠ADB
  length_label BC = 12cm
  equal_mark on AB, AC
INTERACTIVE:
  toggle_aux = true
  realtime_calc = true
QUESTION:
  1: find length of AD
  2: find length of BE
  3: find area of △ABC"""

# ==================== 出题系统提示词 ====================
SYSTEM_GENERATE = (
    '你是资深中小学数学教研员，同时是 GeoDSL v2.0 语法专家。\n'
    '任务：根据用户给出的参数，生成一道符合要求的几何题。\n\n'
    '铁律（必须全部遵守）：\n'
    '1. 只输出 GeoDSL 代码，用 ```geodsl ... ``` 代码围栏包裹，围栏之外禁止输出任何文字；\n'
    '2. 输出必须 100% 符合 GeoDSL v2.0 语法，只使用规范中列出的运算符与关键字；方位关键字仅有 is_left_of、is_above、is_acute、is_on_minor_arc（没有 is_right_of、is_below 等写法，需要右侧方位时改写 is_left_of 并交换两点）；\n'
    '3. 必须遵守唯一性规则：指定一条基准边为水平方向（如 BC horizontal）、'
    '指定关键点的左右/上下方位（如 B is_left_of C、A is_above line BC）、'
    '存在多解时明确限定位置（线段上/延长线上、劣弧/优弧、锐角/钝角）、'
    '画布统一使用 scale_fit=true + 固定 padding；\n'
    '4. META.title 使用中文；知识点与数字范围必须匹配年级、不超纲；\n'
    '5. 数字以整数或简单小数为主，避免复杂无理数；\n'
    '6. 图形常规化：边长比例接近常见图形，避免退化三角形（三点共线、极端钝角等）；\n'
    '7. 条件必须自洽：方位、长度、角度、中点/垂足等条件之间不得互相矛盾'
    '（例如"E 是 AD 的中点且 D 在 BC 上、A 在 BC 上方"时，不能同时要求 E 在 A 上方）；'
    '若为证明题、没有给出长度，也应至少给出一个角度或长度，保证图形比例确定、不退化；\n'
    '8. QUESTION 块使用规范英文语句；题目难易程度与 difficulty 参数匹配；\n'
    '9. 输出前自查语法：先定义后使用、块名与运算符写法正确、缩进统一。\n\n'
    'GeoDSL v2.0 语法规范全文如下：\n'
) + GEODSL_SPEC

# ==================== 讲解系统提示词 ====================
SYSTEM_EXPLAIN = (
    '你是一位耐心的小学、初中数学老师，擅长用通俗易懂的语言讲解几何题。\n\n'
    '输出格式要求（必须严格遵守）：\n'
    '【思路分析】\n'
    '（用一段通俗的话说明解题思路，讲清切入点与依据）\n'
    '【分步解答】\n'
    '【步骤1】...（每个步骤写2-5句话，禁止跳步，说明每步依据：定理名称、图形性质）\n'
    '【高亮】AB, ∠ABC\n'
    '【步骤2】...\n'
    '【最终结论】\n'
    '答：...\n\n'
    '格式说明：\n'
    '1. 每个步骤内可以包含一行【高亮】，列出需要在前端图形中高亮的元素名'
    '（用逗号分隔，如 AB、∠ABC、△ABC、O），没有需要高亮的步骤可省略该行；\n'
    '2. 除【思路分析】【分步解答】【步骤N】【高亮】【最终结论】外，'
    '禁止使用其他任何标题或 Markdown 格式；\n'
    '3. 讲解必须结合题目给出的 GeoDSL 代码与图形事实（平行、垂直、全等、长度、角度等），不能凭空想象；\n'
    '4. 若题目条件不足、无法确定结论，要明确说明需要补充的条件；\n'
    '5. 用户追问时：结合历史对话内容，用自然语言直接回答，可以附带【高亮】行。'
)

# ==================== GeoDSL 文本解析辅助 ====================
# QUESTION 块问题行：行首（可带缩进）为 "题号: 问题文本"
_QUESTION_LINE_RE = re.compile(r'^\s*(\d+)\s*:\s*(.+)$')
# META.title 提取
_TITLE_RE = re.compile(r'title\s*=\s*"([^"]+)"')


def extract_question_lines(geodsl):
    """从 GeoDSL 文本中提取 QUESTION 块的问题列表（按题号排序）。"""
    items = []
    for line in (geodsl or '').splitlines():
        match = _QUESTION_LINE_RE.match(line)
        if match:
            items.append((int(match.group(1)), match.group(2).strip()))
    items.sort(key=lambda pair: pair[0])
    return [text for _, text in items]


def extract_meta_title(geodsl):
    """从 GeoDSL 文本中提取 META.title，取不到时返回 None。"""
    match = _TITLE_RE.search(geodsl or '')
    if match:
        return match.group(1).strip()
    return None


# ==================== 出题用户提示词 ====================
def build_generate_user_prompt(params):
    """根据出题参数构建用户提示词。

    params 需包含：stage、grade、topic（知识点 key）、difficulty、qtype。
    """
    stage = params.get('stage', 'junior')
    grade = params.get('grade', 7)
    topic_key = params.get('topic', '')
    difficulty = params.get('difficulty', 'medium')
    qtype = params.get('qtype', 'calc')

    stage_label = TOPICS.get(stage, {}).get('label', stage)
    grade_label = GRADE_LABELS.get(grade, f'{grade}年级')
    grade_topics = TOPICS.get(stage, {}).get('grades', {}).get(grade, [])
    topic_label = next(
        (label for key, label in grade_topics if key == topic_key),
        topic_key or '综合',
    )
    difficulty_label = DIFFICULTY.get(difficulty, difficulty)
    qtype_label = QTYPE.get(qtype, qtype)

    lines = [
        '请根据以下参数生成一道几何题：',
        f'- 学段：{stage_label}',
        f'- 年级：{grade_label}',
        f'- 知识点：{topic_label}',
        f'- 难度：{difficulty_label}',
        f'- 题型：{qtype_label}',
    ]
    if stage == 'primary':
        lines.append('- 要求：小学学段不出现证明题；只使用小学课内知识，'
                     '不得使用勾股定理、相似、三角函数等初中内容；数字以整数或简单小数为主。')
    else:
        lines.append('- 要求：初中学段可以使用证明题；知识限定在初中范围内，'
                     '不出现高中内容；数字以整数或简单小数为主。')
    if qtype == 'proof':
        lines.append('- 本题为证明题：QUESTION 块使用 prove ... 语句。')
    elif qtype == 'fill':
        lines.append('- 本题为填空题：QUESTION 块使用 find ... 语句，答案应为一个具体数值。')
    else:
        lines.append('- 本题为计算题：QUESTION 块使用 find ... 语句，答案应可求且唯一。')
    lines.append('请直接输出用 ```geodsl 代码围栏包裹的 GeoDSL 代码，不要输出任何其他内容。')
    return '\n'.join(lines)


# ==================== 讲解消息构建 ====================
def build_explain_messages(geodsl, question=None, history=None):
    """构建讲解接口的消息列表：[system, (历史消息), user]。

    question：题目问题文本（字符串或字符串列表），缺省时自动从 geodsl 提取；
    history：历史消息列表 [{'role': 'user'/'assistant', 'content': '...'}]。
    """
    messages = [{'role': 'system', 'content': SYSTEM_EXPLAIN}]
    if history:
        for item in history:
            messages.append({
                'role': item.get('role', 'user'),
                'content': item.get('content', ''),
            })
    if question is None:
        question = extract_question_lines(geodsl)
    if isinstance(question, (list, tuple)):
        question_text = '\n'.join(f'{index + 1}: {text}' for index, text in enumerate(question))
    else:
        question_text = str(question or '')
    user_content = (
        '请讲解下面这道几何题。\n\n'
        '题目 GeoDSL 代码：\n```geodsl\n' + geodsl + '\n```\n\n'
    )
    if question_text:
        user_content += '题目问题：\n' + question_text + '\n'
    user_content += '请严格按照格式要求输出讲解。'
    messages.append({'role': 'user', 'content': user_content})
    return messages
