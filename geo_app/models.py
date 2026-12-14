from django.db import models


class QuestionRecord(models.Model):
    """题目记录：AI 出题或手动录入的 GeoDSL 题目。"""

    class Stage(models.TextChoices):
        """学段。"""

        PRIMARY = 'primary', '小学'
        JUNIOR = 'junior', '初中'

    class Difficulty(models.TextChoices):
        """难度。"""

        EASY = 'easy', '简单'
        MEDIUM = 'medium', '中等'
        HARD = 'hard', '困难'

    class QType(models.TextChoices):
        """题型。"""

        CALC = 'calc', '计算'
        PROOF = 'proof', '证明'
        FILL = 'fill', '填空'

    class Source(models.TextChoices):
        """题目来源。"""

        AI = 'ai', 'AI出题'
        MANUAL = 'manual', '手动录入'
        EXAMPLE = 'example', '示例题'

    title = models.CharField('标题', max_length=200)
    geodsl = models.TextField('GeoDSL 代码')
    stage = models.CharField('学段', max_length=20, choices=Stage.choices)
    grade = models.IntegerField('年级')
    topic = models.CharField('知识点', max_length=50)
    difficulty = models.CharField('难度', max_length=10, choices=Difficulty.choices)
    qtype = models.CharField('题型', max_length=10, choices=QType.choices)
    questions = models.TextField('问题列表（JSON 数组字符串）', default='[]')
    source = models.CharField('来源', max_length=10, choices=Source.choices, default=Source.MANUAL)
    is_favorite = models.BooleanField('是否收藏', default=False)
    created_at = models.DateTimeField('创建时间', auto_now_add=True)

    class Meta:
        ordering = ['-created_at']
        verbose_name = '题目记录'
        verbose_name_plural = '题目记录'

    def __str__(self):
        return self.title


class ExplanationRecord(models.Model):
    """讲解记录：某道题目的 AI 讲解内容。"""

    question = models.ForeignKey(
        QuestionRecord,
        verbose_name='题目',
        on_delete=models.CASCADE,
        related_name='explanations',
    )
    content = models.TextField('讲解内容')
    created_at = models.DateTimeField('创建时间', auto_now_add=True)

    class Meta:
        ordering = ['-created_at']
        verbose_name = '讲解记录'
        verbose_name_plural = '讲解记录'

    def __str__(self):
        return f'《{self.question.title}》的讲解记录'
