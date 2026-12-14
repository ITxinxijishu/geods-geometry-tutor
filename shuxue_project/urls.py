"""项目根 URL 配置。"""

from django.contrib import admin
from django.urls import include, path

urlpatterns = [
    path('admin/', admin.site.urls),
    path('', include('geo_app.urls')),
]

# 自定义 404 处理：未匹配到的接口统一返回 JSON
# （注意：Django 4.2 中 handler404 必须定义在根 URLconf 才会生效）
handler404 = 'geo_app.views.api_404'
