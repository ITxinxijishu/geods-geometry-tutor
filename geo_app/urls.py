"""geo_app 路由。"""

from django.urls import path, re_path
from django.views.decorators.csrf import csrf_exempt

from . import views


@csrf_exempt
def _history_entry(request, *args, **kwargs):
    """/api/history：GET → 查询列表；POST → 手动保存；其它方法 → 405。

    说明：Django 的 URL 匹配按 pattern 顺序取第一个命中项，同一路径的
    GET/POST 必须在一个入口内按方法分派，否则第二个 path 永远不可达。
    """
    if request.method == 'POST':
        return views.history_create(request)
    if request.method == 'GET':
        return views.history(request)
    return views.json_error(405, '请求方法不允许')


urlpatterns = [
    path('', views.index, name='index'),
    path('api/health', views.health, name='health'),
    path('api/topics', views.topics, name='topics'),
    path('api/generate', views.generate, name='generate'),
    path('api/explain', views.explain, name='explain'),
    path('api/history', _history_entry, name='history'),
    path('api/history/<int:pk>', views.history_delete, name='history_delete'),
    path('api/history/<int:pk>/favorite', views.history_favorite, name='history_favorite'),
    # API 404 兜底（DEBUG 模式下也返回 JSON，便于前端统一处理）
    re_path(r'^api/.*$', views.api_404),
]
