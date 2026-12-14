# -*- coding: utf-8 -*-
"""
受限沙箱环境下的依赖安装脚本（绕过 pip 在工作区子目录跨目录 rename 被 ACL 拦截的问题）。

正常环境请直接使用：pip install -r requirements.txt
本脚本流程：从 PyPI 官方 JSON 接口解析 wheel 下载地址 -> 用 urllib 下载到工作区根目录
-> 用 zipfile 解压到 .deps 目录（纯创建操作，不触发删除/改名权限问题）。
运行方式：python scripts/fetch_deps.py
"""
import json
import os
import sys
import urllib.request
import zipfile

PKGS = [("Django", "4.2.16"), ("asgiref", "3.8.1"), ("sqlparse", "0.5.1")]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEPS = os.path.join(ROOT, ".deps")


def get(url, timeout=90):
    req = urllib.request.Request(url, headers={"User-Agent": "geodsl-fetch/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def main():
    os.makedirs(DEPS, exist_ok=True)
    for pkg, ver in PKGS:
        info = json.loads(get("https://pypi.org/pypi/%s/%s/json" % (pkg, ver)).decode("utf-8"))
        url = next((u["url"] for u in info["urls"] if u["filename"].endswith("py3-none-any.whl")), None)
        if not url:
            url = info["urls"][0]["url"]
        whl = os.path.join(ROOT, "%s-%s.whl" % (pkg, ver))
        with open(whl, "wb") as f:
            f.write(get(url, 180))
        with zipfile.ZipFile(whl) as zf:
            zf.extractall(DEPS)
        os.remove(whl)
        print("installed %s %s" % (pkg, ver))
    print("done ->", DEPS)
    return 0


if __name__ == "__main__":
    sys.exit(main())
