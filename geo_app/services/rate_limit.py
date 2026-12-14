"""进程内线程安全的滑动窗口限流器。

注意：计数器保存在进程内存中，仅供单进程开发环境使用；
进程重启后计数清零，多进程/多机部署时各实例独立计数，请改用 Redis 等共享存储。
"""

import threading
import time
from collections import deque


class RateLimiter:
    """滑动窗口限流器：统计时间窗口内的事件次数，超过 limit 则拒绝。"""

    def __init__(self, limit, window_seconds):
        self.limit = limit
        self.window_seconds = window_seconds
        self._events = {}  # key -> deque[事件时间戳（time.monotonic）]
        self._lock = threading.Lock()

    def allow(self, key, limit=None, window_seconds=None):
        """判断 key 在滑动窗口内是否还能通过一次。

        返回 True 表示放行并记录本次事件；False 表示超出限制。
        limit / window_seconds 缺省时使用构造参数。
        """
        limit = self.limit if limit is None else limit
        window_seconds = self.window_seconds if window_seconds is None else window_seconds
        now = time.monotonic()
        with self._lock:
            queue = self._events.get(key)
            if queue is None:
                queue = deque()
                self._events[key] = queue
            # 丢弃滑动窗口之外的历史事件
            while queue and now - queue[0] > window_seconds:
                queue.popleft()
            if len(queue) >= limit:
                return False
            queue.append(now)
            return True


# 模块级实例（按接口维度限流，key 传客户端 IP）
GENERATE_LIMITER = RateLimiter(6, 60)   # 出题：6 次/分钟
EXPLAIN_LIMITER = RateLimiter(10, 60)   # 讲解：10 次/分钟
HISTORY_LIMITER = RateLimiter(30, 60)   # 历史记录：30 次/分钟
