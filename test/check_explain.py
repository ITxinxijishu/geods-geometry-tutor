# -*- coding: utf-8 -*-
"""实测 /api/explain SSE 流：打印前若干事件，验证格式与内容结构。"""
import io
import json
import sys
import urllib.request

geodsl = open("test/ai_generated.geodsl", "r", encoding="utf-8").read()
body = json.dumps({"geodsl": geodsl, "question": "find length of DE"}).encode("utf-8")
req = urllib.request.Request(
    "http://127.0.0.1:8010/api/explain",
    data=body,
    headers={"Content-Type": "application/json"},
    method="POST",
)
resp = urllib.request.urlopen(req, timeout=150)
print("status:", resp.status, resp.headers.get("Content-Type"))
count = 0
buf = ""
deltas = 0
chars = 0
for line in resp:
    line = line.decode("utf-8", errors="replace")
    if line.startswith("data: "):
        data = json.loads(line[6:])
        if "delta" in data:
            deltas += 1
            chars += len(data["delta"])
            buf += data["delta"]
            if deltas <= 3:
                print("EVENT delta:", repr(data["delta"][:60]))
        elif "done" in data:
            print("EVENT done")
            break
        elif "error" in data:
            print("EVENT error:", data["error"])
            break
        count += 1
        if count > 4000:
            print("(截断，事件过多)")
            break
print("deltas:", deltas, "chars:", chars)
print("--- 内容片段 ---")
print(buf[:400])
print("--- 末尾 ---")
print(buf[-200:])
ok = ("【思路分析】" in buf or "思路分析" in buf) and ("【最终结论】" in buf or "最终结论" in buf)
print("结构检查:", "通过" if ok else "未发现标准结构")
sys.exit(0 if ok else 1)
