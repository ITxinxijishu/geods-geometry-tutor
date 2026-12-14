"""知识点目录：前端下拉框依赖的数据源（键名与前端约定，修改需同步前端）。"""

# 学段 → 年级 → 知识点列表（key, 中文名）
TOPICS = {
    "primary": {"label": "小学", "grades": {
        1: [("shapes-basic", "认识平面图形")],
        2: [("shapes-basic", "认识平面图形")],
        3: [("rect-perimeter", "长方形和正方形的周长")],
        4: [("angle-basic", "角的度量与分类"), ("quad-intro", "平行四边形与梯形认识")],
        5: [("tri-area", "三角形面积"), ("para-area", "平行四边形面积"), ("trap-area", "梯形面积"), ("combo-area", "组合图形面积")],
        6: [("circle-area", "圆的周长与面积"), ("sector", "扇形")]}},
    "junior": {"label": "初中", "grades": {
        7: [("line-angle", "线段与角"), ("parallel-lines", "相交线与平行线"), ("triangle-basic", "三角形初步")],
        8: [("congruent-tri", "全等三角形"), ("isosceles-tri", "等腰三角形"), ("pythagorean", "勾股定理"), ("parallelogram", "平行四边形"), ("special-quad", "特殊平行四边形")],
        9: [("circle", "圆"), ("rotation", "旋转"), ("similar-tri", "相似三角形"), ("trig-basic", "锐角三角函数")]}},
}

# 难度中文名
DIFFICULTY = {"easy": "简单", "medium": "中等", "hard": "困难"}

# 题型中文名
QTYPE = {"calc": "计算", "proof": "证明", "fill": "填空"}

# 年级中文标签（中文数字）
GRADE_LABELS = {
    1: "一年级", 2: "二年级", 3: "三年级", 4: "四年级", 5: "五年级",
    6: "六年级", 7: "七年级", 8: "八年级", 9: "九年级",
}


def get_topics_payload():
    """返回前端下拉框使用的知识点目录字典，grades 按升序排列。"""
    stages = []
    for stage_key in ("primary", "junior"):
        stage = TOPICS[stage_key]
        grades = [
            {
                "grade": grade,
                "label": GRADE_LABELS[grade],
                "topics": [{"key": key, "label": label} for key, label in topics],
            }
            for grade, topics in sorted(stage["grades"].items())
        ]
        stages.append({"key": stage_key, "label": stage["label"], "grades": grades})
    return {"stages": stages}


def get_topic_label(stage, grade, topic_key):
    """根据知识点 key 查中文名，找不到时原样返回 key。"""
    for key, label in TOPICS.get(stage, {}).get("grades", {}).get(grade, []):
        if key == topic_key:
            return label
    return topic_key
