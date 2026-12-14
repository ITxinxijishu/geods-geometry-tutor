from django.apps import AppConfig


class GeoAppConfig(AppConfig):
    """geo_app 应用配置。"""

    default_auto_field = 'django.db.models.BigAutoField'
    name = 'geo_app'
    verbose_name = '几何AI助教'
