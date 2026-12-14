"""ASGI 配置：供支持 ASGI 的部署服务器（daphne / uvicorn 等）加载。"""

import os

from django.core.asgi import get_asgi_application

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'shuxue_project.settings')

application = get_asgi_application()
