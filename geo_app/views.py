"""视图：页面入口 + JSON API（出题、讲解、历史记录）。

设计说明：本项目是纯 JSON API，前端通过 fetch 调用、不依赖 Cookie 会话，
因此所有写接口使用 @csrf_exempt 关闭 CSRF 校验；接口通过进程内限流器
（geo_app.services.rate_limit）按客户端 IP 限流保护。
"""

import json

from django.http import JsonResponse, StreamingHttpResponse
from django.shortcuts import render
from django.views.decorators.csrf import csrf_exempt

from .models import ExplanationRecord, QuestionRecord
from .services.deepseek_client import DeepSeekError, generate_geodsl, stream_chat
from .services.prompts import (
    SYSTEM_EXPLAIN,
    build_explain_messages,
    build_generate_user_prompt,
    extract_meta_title,
    extract_question_lines,
)
from .services.rate_limit import EXPLAIN_LIMITER, GENERATE_LIMITER, HISTORY_LIMITER
from .services.topics import TOPICS, get_topic_label, get_topics_payload


def json_error(status, message):
    """统一的错误响应：{"code": 1, "message": ...}。"""
    return JsonResponse({'code': 1, 'message': message}, status=status)


def _client_ip(request):
    """取客户端 IP（开发环境直接使用 REMOTE_ADDR）。"""
    return request.META.get('REMOTE_ADDR') or 'unknown'


def _parse_json_body(request):
    """解析 JSON 请求体：成功返回 (data, None)，失败返回 (None, 400 响应)。"""
    try:
        data = json.loads(request.body.decode('utf-8') or '{}')
    except (ValueError, UnicodeDecodeError):
        return None, json_error(400, '参数错误：请求体必须是有效的 JSON')
    if not isinstance(data, dict):
        return None, json_error(400, '参数错误：请求体必须是 JSON 对象')
    return data, None


def _to_int(value):
    """宽松转整数：int 或纯数字字符串，失败返回 None。"""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return None


def _to_bool(value):
    """宽松转布尔：bool / '1' / 'true' / 'yes' 视为真。"""
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in ('1', 'true', 'yes', 'on')
    return bool(value)


def _record_to_item(record):
    """题目记录 → 接口返回字典。"""
    try:
        questions = json.loads(record.questions or '[]')
    except ValueError:
        questions = []
    return {
        'id': record.id,
        'title': record.title,
        'geodsl': record.geodsl,
        'stage': record.stage,
        'grade': record.grade,
        'topic': record.topic,
        'difficulty': record.difficulty,
        'qtype': record.qtype,
        'questions': questions,
        'source': record.source,
        'is_favorite': record.is_favorite,
        'created_at': record.created_at.isoformat(),
    }


# ==================== 页面入口 ====================

def index(request):
    """主页：渲染 geo_app/index.html（模板由前端提供）。"""
    try:
        return render(request, 'geo_app/index.html')
    except Exception:
        return json_error(500, '服务器内部错误，请稍后再试')


# ==================== 基础接口 ====================

def health(request):
    """GET /api/health：健康检查。"""
    try:
        return JsonResponse({'code': 0, 'data': {'status': 'ok', 'service': 'geodsl-math'}})
    except Exception:
        return json_error(500, '服务器内部错误，请稍后再试')


def topics(request):
    """GET /api/topics：知识点目录（前端下拉框数据源）。"""
    try:
        return JsonResponse({'code': 0, 'data': get_topics_payload()})
    except Exception:
        return json_error(500, '服务器内部错误，请稍后再试')


# ==================== AI 出题 ====================

@csrf_exempt
def generate(request):
    """POST /api/generate：调用 DeepSeek 生成一道 GeoDSL 几何题并保存。"""
    try:
        if request.method != 'POST':
            return json_error(405, '请求方法不允许')
        if not GENERATE_LIMITER.allow(_client_ip(request)):
            return json_error(429, '出题请求过于频繁，请稍后再试')
        body, err = _parse_json_body(request)
        if err:
            return err

        # ---- 参数校验 ----
        stage = body.get('stage')
        if stage not in ('primary', 'junior'):
            return json_error(400, '参数错误：stage 不合法（可选 primary/junior）')
        grade = _to_int(body.get('grade'))
        grade_map = TOPICS[stage]['grades']
        if grade not in grade_map:
            return json_error(400, f"参数错误：年级 {body.get('grade')} 不属于该学段（合法年级：{sorted(grade_map)}）")
        topic = body.get('topic')
        if topic not in {key for key, _label in grade_map[grade]}:
            return json_error(400, '参数错误：topic 不属于该年级的知识点目录')
        difficulty = body.get('difficulty')
        if difficulty not in ('easy', 'medium', 'hard'):
            return json_error(400, '参数错误：difficulty 不合法（可选 easy/medium/hard）')
        qtype = body.get('qtype')
        if qtype not in ('calc', 'proof', 'fill'):
            return json_error(400, '参数错误：qtype 不合法（可选 calc/proof/fill）')

        # ---- 调用 AI 生成 ----
        user_prompt = build_generate_user_prompt({
            'stage': stage, 'grade': grade, 'topic': topic,
            'difficulty': difficulty, 'qtype': qtype,
        })
        geodsl = generate_geodsl(user_prompt)

        # ---- 提取问题列表与标题并入库 ----
        questions = extract_question_lines(geodsl)
        topic_label = get_topic_label(stage, grade, topic)
        title = extract_meta_title(geodsl) or f'{topic_label}练习题'
        record = QuestionRecord.objects.create(
            title=title,
            geodsl=geodsl,
            stage=stage,
            grade=grade,
            topic=topic,
            difficulty=difficulty,
            qtype=qtype,
            questions=json.dumps(questions, ensure_ascii=False),
            source=QuestionRecord.Source.AI,
        )
        return JsonResponse({'code': 0, 'data': _record_to_item(record)})
    except DeepSeekError as exc:
        return json_error(502, str(exc))
    except Exception:
        return json_error(500, '服务器内部错误，请稍后再试')


# ==================== AI 讲解（SSE 流式） ====================

@csrf_exempt
def explain(request):
    """POST /api/explain：流式 SSE 讲解（支持追问）。

    可选 body 字段：followup（布尔）、messages（追问时的对话历史）、
    question_id（讲解结束后绑定保存 ExplanationRecord 的题目 id）。
    """
    if request.method != 'POST':
        return json_error(405, '请求方法不允许')
    try:
        if not EXPLAIN_LIMITER.allow(_client_ip(request)):
            return json_error(429, '讲解请求过于频繁，请稍后再试')
        body, err = _parse_json_body(request)
        if err:
            return err

        # ---- 参数校验 ----
        geodsl = body.get('geodsl')
        if not isinstance(geodsl, str) or not geodsl.strip() or 'META:' not in geodsl:
            return json_error(400, '参数错误：缺少有效的GeoDSL题目代码')
        followup = _to_bool(body.get('followup', False))

        history_messages = []
        messages_raw = body.get('messages')
        if messages_raw is not None:
            if not isinstance(messages_raw, list):
                return json_error(400, '参数错误：messages 必须是数组')
            for item in messages_raw:
                if not isinstance(item, dict):
                    return json_error(400, '参数错误：messages 每条必须是含 role/content 的对象')
                role = item.get('role')
                content = item.get('content')
                if role not in ('user', 'assistant') or not isinstance(content, str):
                    return json_error(400, '参数错误：messages 每条需含 role（user/assistant）与字符串 content')
                history_messages.append({'role': role, 'content': content})
            # 只保留最后 20 条历史
            history_messages = history_messages[-20:]
        if followup and not history_messages:
            return json_error(400, '参数错误：追问模式必须携带 messages 对话历史')

        question_id = None
        if body.get('question_id') is not None:
            question_id = _to_int(body.get('question_id'))
            if question_id is None:
                return json_error(400, '参数错误：question_id 必须是整数')

        # ---- 构建消息 ----
        if followup:
            messages = [{'role': 'system', 'content': SYSTEM_EXPLAIN}] + history_messages
        else:
            question = extract_question_lines(geodsl)
            messages = build_explain_messages(geodsl, question, history=None)

        # 首次讲解（非追问）且传了 question_id 时，流正常结束保存讲解记录
        save_explanation = (not followup) and question_id is not None

        def event_stream():
            """SSE 事件流生成器：start → delta* → done；出错时发 error 事件。"""
            accumulated = []
            yield 'data: {"status":"start"}\n\n'
            try:
                for delta in stream_chat(messages):
                    accumulated.append(delta)
                    yield f"data: {json.dumps({'delta': delta}, ensure_ascii=False)}\n\n"
                yield 'data: {"done":true}\n\n'
                if save_explanation:
                    try:
                        question_record = QuestionRecord.objects.get(pk=question_id)
                    except QuestionRecord.DoesNotExist:
                        question_record = None
                    if question_record is not None:
                        ExplanationRecord.objects.create(
                            question=question_record,
                            content=''.join(accumulated),
                        )
            except DeepSeekError as exc:
                yield f"data: {json.dumps({'error': str(exc)}, ensure_ascii=False)}\n\n"
            except Exception:
                yield 'data: {"error":"服务器内部错误，请稍后再试"}\n\n'

        response = StreamingHttpResponse(
            event_stream(),
            content_type='text/event-stream; charset=utf-8',
        )
        response['Cache-Control'] = 'no-cache'
        return response
    except DeepSeekError as exc:
        return json_error(502, str(exc))
    except Exception:
        return json_error(500, '服务器内部错误，请稍后再试')


# ==================== 历史记录 ====================

@csrf_exempt
def history(request):
    """GET /api/history：查询历史记录（POST 由 URL 分派到 history_create）。

    query 参数：favorite='1' 只查收藏；limit 默认 20 最大 100；offset 默认 0。
    """
    try:
        if not HISTORY_LIMITER.allow(_client_ip(request)):
            return json_error(429, '请求过于频繁，请稍后再试')
        favorite = request.GET.get('favorite') == '1'
        limit = _to_int(request.GET.get('limit'))
        if limit is None or limit < 1:
            limit = 20
        limit = min(limit, 100)
        offset = _to_int(request.GET.get('offset'))
        if offset is None or offset < 0:
            offset = 0

        queryset = QuestionRecord.objects.all()
        if favorite:
            queryset = queryset.filter(is_favorite=True)
        total = queryset.count()
        items = [_record_to_item(record) for record in queryset[offset:offset + limit]]
        return JsonResponse({'code': 0, 'data': {'total': total, 'items': items}})
    except Exception:
        return json_error(500, '服务器内部错误，请稍后再试')


@csrf_exempt
def history_create(request):
    """POST /api/history：手动保存一道题目。

    必填：geodsl（须含 "META:"）；可选：title、grade、stage、topic、
    difficulty、qtype、questions、source（manual/example）。
    """
    if request.method != 'POST':
        return json_error(405, '请求方法不允许')
    try:
        if not HISTORY_LIMITER.allow(_client_ip(request)):
            return json_error(429, '请求过于频繁，请稍后再试')
        body, err = _parse_json_body(request)
        if err:
            return err

        geodsl = body.get('geodsl')
        if not isinstance(geodsl, str) or not geodsl.strip() or 'META:' not in geodsl:
            return json_error(400, '参数错误：缺少有效的GeoDSL题目代码')

        title = body.get('title')
        if not isinstance(title, str) or not title.strip():
            title = '手动题目'

        grade = _to_int(body.get('grade'))
        if grade is None:
            grade = 7
        # stage 缺省时按 grade 推断：1-6 为小学，其余为初中
        stage = body.get('stage')
        if stage not in ('primary', 'junior'):
            stage = 'primary' if grade <= 6 else 'junior'

        topic = body.get('topic')
        if not isinstance(topic, str):
            topic = ''

        difficulty = body.get('difficulty')
        if difficulty not in ('easy', 'medium', 'hard'):
            difficulty = 'medium'

        qtype = body.get('qtype')
        if qtype not in ('calc', 'proof', 'fill'):
            qtype = 'calc'

        source = body.get('source')
        if source not in ('manual', 'example'):
            source = 'manual'

        questions = body.get('questions')
        if isinstance(questions, list):
            questions_text = json.dumps([str(q) for q in questions], ensure_ascii=False)
        else:
            # 未提供 questions 时从 GeoDSL 的 QUESTION 块自动提取
            questions_text = json.dumps(extract_question_lines(geodsl), ensure_ascii=False)

        record = QuestionRecord.objects.create(
            title=title,
            geodsl=geodsl,
            stage=stage,
            grade=grade,
            topic=topic,
            difficulty=difficulty,
            qtype=qtype,
            questions=questions_text,
            source=source,
        )
        return JsonResponse({'code': 0, 'data': _record_to_item(record)})
    except Exception:
        return json_error(500, '服务器内部错误，请稍后再试')


@csrf_exempt
def history_delete(request, pk):
    """DELETE /api/history/<pk>：删除一条记录。"""
    if request.method != 'DELETE':
        return json_error(405, '请求方法不允许')
    try:
        try:
            record = QuestionRecord.objects.get(pk=pk)
        except QuestionRecord.DoesNotExist:
            return json_error(404, '记录不存在或已删除')
        record.delete()
        return JsonResponse({'code': 0, 'message': '已删除'})
    except Exception:
        return json_error(500, '服务器内部错误，请稍后再试')


@csrf_exempt
def history_favorite(request, pk):
    """POST /api/history/<pk>/favorite：切换收藏状态。"""
    if request.method != 'POST':
        return json_error(405, '请求方法不允许')
    try:
        try:
            record = QuestionRecord.objects.get(pk=pk)
        except QuestionRecord.DoesNotExist:
            return json_error(404, '记录不存在或已删除')
        record.is_favorite = not record.is_favorite
        record.save(update_fields=['is_favorite'])
        return JsonResponse({'code': 0, 'data': {'is_favorite': record.is_favorite}})
    except Exception:
        return json_error(500, '服务器内部错误，请稍后再试')


# ==================== 404 兜底 ====================

def api_404(request, exception=None):
    """全局 404 兜底：未匹配到的接口统一返回 JSON。

    同时用作根 URLconf 的 handler404（传入 exception）与 geo_app 内的
    api/* 兜底路由（不传 exception）。
    """
    return json_error(404, '接口不存在')
