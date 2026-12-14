#!/usr/bin/env python
"""Django 命令行管理工具。

用法：python manage.py <子命令>
本机运行时需先设置 PYTHONPATH 指向 .deps 依赖目录。
"""
import os
import sys


def main():
    """执行 Django 管理命令的主入口。"""
    os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'shuxue_project.settings')
    try:
        from django.core.management import execute_from_command_line
    except ImportError as exc:
        raise ImportError(
            '无法导入 Django：请先执行 pip install --target .deps -r requirements.txt，'
            '并确保 PYTHONPATH 环境变量包含 .deps 目录。'
        ) from exc
    execute_from_command_line(sys.argv)


if __name__ == '__main__':
    main()
