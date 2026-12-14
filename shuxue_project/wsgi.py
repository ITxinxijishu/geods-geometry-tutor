"""WSGI 配置：供部署服务器（gunicorn / uwsgi 等）加载。"""

import os

from django.core.wsgi import get_wsgi_application

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'shuxue_project.settings')

application = get_wsgi_application()
