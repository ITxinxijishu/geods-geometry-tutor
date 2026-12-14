"""Django 项目配置：GeoDSL 几何题 AI 教学 Web 应用。

所有敏感配置（密钥、调试开关）均从环境变量读取，可在项目根目录的
``.env`` 文件中配置，参考 ``.env.example``。仓库内不含任何真实密钥。
"""

import os
from pathlib import Path

# 项目根目录（manage.py 所在目录）
BASE_DIR = Path(__file__).resolve().parent.parent


def _load_dotenv(path):
    """把 .env 文件中的 KEY=VALUE 读入环境变量（已存在的环境变量优先）。

    仅支持最简单的 ``KEY=VALUE`` 与以 ``#`` 开头的注释行，不引入第三方依赖。
    """
    if not path.exists():
        return
    for raw in path.read_text(encoding='utf-8').splitlines():
        line = raw.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


_load_dotenv(BASE_DIR / '.env')

# Django 密钥：生产环境必须通过 DJANGO_SECRET_KEY 提供；未设置时使用仅适合本地开发的占位值
SECRET_KEY = os.environ.get(
    'DJANGO_SECRET_KEY', 'django-insecure-dev-only-placeholder-change-me'
)

# 调试开关：环境变量 DJANGO_DEBUG 为 'false' 时关闭，默认开启（仅适合本地开发）
DEBUG = os.environ.get('DJANGO_DEBUG', 'true').lower() != 'false'

# 允许访问的主机：本地开发默认放行，可通过 DJANGO_ALLOWED_HOSTS 覆盖（逗号分隔）
ALLOWED_HOSTS = [
    host.strip()
    for host in os.environ.get('DJANGO_ALLOWED_HOSTS', '127.0.0.1,localhost').split(',')
    if host.strip()
]


INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    'geo_app',
]

MIDDLEWARE = [
    'django.middleware.security.SecurityMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

ROOT_URLCONF = 'shuxue_project.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [BASE_DIR / 'geo_app' / 'templates'],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.debug',
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'shuxue_project.wsgi.application'

# 数据库：项目根目录下的 SQLite 文件（开发环境）
DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.sqlite3',
        'NAME': BASE_DIR / 'db.sqlite3',
    }
}

# 密码校验器（开发项目使用 Django 默认配置）
AUTH_PASSWORD_VALIDATORS = [
    {'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator'},
    {'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator'},
    {'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator'},
    {'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator'},
]

# 国际化与本地化
LANGUAGE_CODE = 'zh-hans'
TIME_ZONE = 'Asia/Shanghai'
USE_I18N = True
USE_TZ = True

# 静态文件：前端静态资源位于 geo_app/static
STATIC_URL = 'static/'
STATICFILES_DIRS = [BASE_DIR / 'geo_app' / 'static']

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# ==================== DeepSeek AI 配置 ====================
# 密钥只从环境变量 / .env 读取，仓库内不存放任何真实密钥

DEEPSEEK_API_KEY = os.environ.get('DEEPSEEK_API_KEY', '')

# 接口基础地址（可指向自建代理），默认官方地址
DEEPSEEK_BASE_URL = os.environ.get('DEEPSEEK_BASE_URL', 'https://api.deepseek.com')

# 模型名称（如 deepseek-chat / deepseek-reasoner）
DEEPSEEK_MODEL = os.environ.get('DEEPSEEK_MODEL', 'deepseek-chat')

# 请求超时时间（秒）：单次 HTTP 请求的最长等待时间
DEEPSEEK_TIMEOUT = int(os.environ.get('DEEPSEEK_TIMEOUT', '120'))

# 生成最大 token 数：流式讲解接口使用
DEEPSEEK_MAX_TOKENS = int(os.environ.get('DEEPSEEK_MAX_TOKENS', '4096'))
