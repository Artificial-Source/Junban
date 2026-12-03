import json, socket, os
from pathlib import Path

P = Path(__file__).resolve().parent
RUN = Path(os.environ["R1_RUN"])
assert RUN.is_relative_to(Path(os.environ["SCRATCH"])) and RUN.is_dir()


class Surface:
    def __init__(self, name):
        self.name = name

    def call(self, *ops):
        with socket.socket(socket.AF_UNIX) as s:
            s.connect(str(RUN / (self.name + ".sock")))
            s.sendall(json.dumps(ops).encode())
            s.shutdown(socket.SHUT_WR)
            d = json.load(s.makefile())
        if not d["ok"]:
            raise RuntimeError(d["error"])
        return d["result"]

    def tree(self):
        return self.call(dict(action="tree"))[0]

    def info(self):
        return self.call(dict(action="info"))[0]

    def key(self, k):
        return self.call(dict(action="key", key=k))[0]

    def type(self, value):
        return self.call(dict(action="type", text=value))[0]

    def tab(self, r, n, **extra):
        return self.call(dict(action="tabTo", role=r, name=n, **extra))[0]

    def activate(self, r, n, **extra):
        self.tab(r, n, **extra)
        return self.key("Enter")

    def open(self, p):
        return self.call(dict(action="open", path=p))[0]

    def wait(self, r, n):
        return self.call(dict(action="wait", role=r, name=n))[0]

    def shot(self, n):
        return self.call(dict(action="shot", name=n))[0]

    def size(self, w, h):
        return self.call(dict(action="size", width=w, height=h))[0]

    def save(self, g, screen, start, end, observation):
        with (RUN / (self.name + "-observations.jsonl")).open("a") as f:
            print(
                json.dumps(
                    dict(group=g, screen=screen, start=start, end=end, observation=observation),
                    ensure_ascii=False,
                ),
                file=f,
            )

    def media(self, f, m):
        return self.call(dict(action="media", forced=f, motion=m))[0]


H = Surface("hosted")
N = Surface("native")
