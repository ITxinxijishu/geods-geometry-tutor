from django.contrib import admin

from .models import ExplanationRecord, QuestionRecord


@admin.register(QuestionRecord)
class QuestionRecordAdmin(admin.ModelAdmin):
    """题目记录管理。"""

    list_display = ('id', 'title', 'stage', 'grade', 'topic', 'difficulty', 'qtype', 'source', 'is_favorite', 'created_at')
    list_filter = ('stage', 'grade', 'difficulty', 'qtype', 'source', 'is_favorite')
    search_fields = ('title', 'topic')


@admin.register(ExplanationRecord)
class ExplanationRecordAdmin(admin.ModelAdmin):
    """讲解记录管理。"""

    list_display = ('id', 'question', 'created_at')
    list_filter = ('created_at',)
    search_fields = ('question__title',)
