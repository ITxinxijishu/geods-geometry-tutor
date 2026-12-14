"""DeepSeek API 客户端：仅使用 Python 标准库 urllib，零第三方依赖。"""

import json
import re
import socket
import time
import urllib.error
import urllib.request

from django.conf import settings

from .prompts import SYSTEM_GENERATE


class DeepSeekError(Exception):
    """DeepSeek 调用错误：message 为可直接展示给用户的中文提示。

    retryable 为 True 表示该错误（429/5xx/网络故障）可安全重试一次。
    """

    def __init__(self, message, retryable=False):
        super().__init__(message)
        self.retryable = retryable


def _endpoint_url(path='chat/completions'):
    """拼接接口完整地址。"""
    base = settings.DEEPSEEK_BASE_URL.rstrip('/')
    return f'{base}/{path}'


def _auth_headers():
    """构造带鉴权的请求头；未配置密钥时直接抛出可展示的中文错误。"""
    if not settings.DEEPSEEK_API_KEY:
        raise DeepSeekError(
            '未配置 AI 密钥：请在项目根目录的 .env 中设置 DEEPSEEK_API_KEY 后重启服务'
        )
    return {
        'Content-Type': 'application/json',
        'Authorization': f"Bearer {settings.DEEPSEEK_API_KEY}",
    }


def _raise_http_error(code):
    """把 HTTP 状态码翻译成中文 DeepSeekError 并抛出。"""
    if code == 429:
        raise DeepSeekError('AI服务请求过于频繁，请稍后再试', retryable=True)
    if code >= 500:
        raise DeepSeekError(f'AI服务暂时不可用（HTTP {code}）', retryable=True)
    raise DeepSeekError(f'AI服务调用失败（HTTP {code}）')


def _post_json(url, payload, timeout):
    """POST JSON 请求并返回解析后的 JSON 对象；出错抛 DeepSeekError。"""
    data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    request = urllib.request.Request(url, data=data, method='POST', headers=_auth_headers())
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read()
    except urllib.error.HTTPError as exc:
        _raise_http_error(exc.code)
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, socket.timeout):
            raise DeepSeekError('AI服务响应超时，请稍后再试', retryable=True)
        raise DeepSeekError('无法连接AI服务，请检查网络后重试', retryable=True)
    except TimeoutError:
        raise DeepSeekError('AI服务响应超时，请稍后再试', retryable=True)
    except OSError:
        raise DeepSeekError('无法连接AI服务，请检查网络后重试', retryable=True)
    try:
        return json.loads(body.decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        raise DeepSeekError('AI服务返回了无法解析的数据，请稍后再试')


# 代码围栏提取正则
_GEODSL_FENCE_RE = re.compile(r'```geodsl\s*\n(.*?)```', re.DOTALL)
_ANY_FENCE_RE = re.compile(r'```[a-zA-Z0-9_-]*\s*\n(.*?)```', re.DOTALL)
_META_START_RE = re.compile(r'META\s*:.*', re.DOTALL)


def _extract_geodsl(text):
    """从 AI 输出文本中提取 GeoDSL 代码。

    优先级：```geodsl 围栏 > 任意 ``` 围栏 > 从 "META:" 开头到文末的原文
    （QUESTION 块是程序最后一个块，其后的非问题行不会命中问题提取正则）。
    """
    if not text:
        return ''
    match = _GEODSL_FENCE_RE.search(text)
    if match:
        return match.group(1).strip()
    match = _ANY_FENCE_RE.search(text)
    if match:
        return match.group(1).strip()
    match = _META_START_RE.search(text)
    if match:
        return match.group(0).strip()
    return ''


def generate_geodsl(user_prompt):
    """调用 DeepSeek 生成一道题的 GeoDSL 代码并返回纯代码文本。

    仅对 429/5xx/网络错误自动重试一次（间隔 1 秒）。
    若提取结果不含 "META:" 与 "CANVAS:" 则视为格式错误。
    """
    url = _endpoint_url('chat/completions')
    payload = {
        'model': settings.DEEPSEEK_MODEL,
        'messages': [
            {'role': 'system', 'content': SYSTEM_GENERATE},
            {'role': 'user', 'content': user_prompt},
        ],
        'temperature': 0.8,
        'max_tokens': 2048,
        'stream': False,
    }
    last_error = None
    for attempt in range(2):
        try:
            data = _post_json(url, payload, settings.DEEPSEEK_TIMEOUT)
            choices = data.get('choices') or []
            content = ''
            if choices:
                content = (choices[0].get('message') or {}).get('content') or ''
            geodsl = _extract_geodsl(content)
            if 'META:' not in geodsl or 'CANVAS:' not in geodsl:
                raise DeepSeekError('AI生成的代码格式不正确，请重新生成')
            return geodsl
        except DeepSeekError as exc:
            last_error = exc
            if attempt == 0 and exc.retryable:
                time.sleep(1)
                continue
            break
    raise last_error


def stream_chat(messages):
    """流式调用 DeepSeek 对话接口，逐片段 yield 文本内容（SSE 解析）。

    出错时直接抛出 DeepSeekError，由调用方（views）捕获后转为 SSE error 事件。
    """
    url = _endpoint_url('chat/completions')
    payload = {
        'model': settings.DEEPSEEK_MODEL,
        'messages': messages,
        'temperature': 0.8,
        'max_tokens': settings.DEEPSEEK_MAX_TOKENS,
        'stream': True,
    }
    data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    request = urllib.request.Request(url, data=data, method='POST', headers=_auth_headers())
    try:
        response = urllib.request.urlopen(request, timeout=settings.DEEPSEEK_TIMEOUT)
    except urllib.error.HTTPError as exc:
        _raise_http_error(exc.code)
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, socket.timeout):
            raise DeepSeekError('AI服务响应超时，请稍后再试', retryable=True)
        raise DeepSeekError('无法连接AI服务，请检查网络后重试', retryable=True)
    except TimeoutError:
        raise DeepSeekError('AI服务响应超时，请稍后再试', retryable=True)
    except OSError:
        raise DeepSeekError('无法连接AI服务，请检查网络后重试', retryable=True)

    with response:
        for raw_line in response:
            # 逐行读取 SSE（urlopen 已设置 socket 超时，长时间无数据会触发超时异常）
            line = raw_line.decode('utf-8', errors='replace').strip()
            if not line or not line.startswith('data:'):
                continue
            data_text = line[5:].strip()
            if data_text == '[DONE]':
                break
            try:
                chunk = json.loads(data_text)
            except ValueError:
                continue
            choices = chunk.get('choices') or []
            if not choices:
                continue
            delta = (choices[0].get('delta') or {}).get('content') or ''
            if delta:
                yield delta
