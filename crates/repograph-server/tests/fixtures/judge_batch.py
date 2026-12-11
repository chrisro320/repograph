import json
import os
import sys
import time


def emit(value):
    print(json.dumps(value), flush=True)


verb = sys.argv[1]
if verb == "estimate":
    request = json.load(sys.stdin)
    assert request["locale"] in ("en", "zh-CN", "zh-TW")
    assert request["lanes"] == 1
    assert all(isinstance(request["item_chars"][kind], int) and request["item_chars"][kind] > 100 for kind in ("assets", "docs") if request[kind] > 0)
    emit({"free_models": ["free-a", "free-b"], "paid": {"label": "Paid", "max_usd": 0.125 * ((request["assets"] + request["docs"]) if request["work"] == "classify" else 1), "max_usd_per_call": 0.125}})
elif verb == "classify":
    for line in sys.stdin:
        q = json.loads(line)
        assert q["locale"] in ("en", "zh-CN", "zh-TW")
        item = q["item"]
        path = item["path"]
        assert q["lane"] == "first" and not q["avoid_models"]
        assert 0 <= q["budget_usd"] <= 0.125
        assert "category" not in item and len(q["guide"] or "") <= 8192
        assert any(c["id"] == "one" for c in q["categories"])
        if item["image"]:
            assert os.stat(sys.argv[3]).st_size > 0 and item["excerpt"] is None
        else:
            assert len(item["excerpt"]) <= 1500 and not os.path.exists(sys.argv[3])
        if "flight" in path:
            time.sleep(0.25)
        if path.startswith("slow"):
            time.sleep(0.09)
        model = "free-a"
        cost = 0
        if path.startswith("paid"):
            cost = 0.125
            if not q["allow_paid"] or q["budget_usd"] < cost:
                emit({"decision": "unavailable", "code": "budget", "message": "預算不足", "cost_usd": 0})
                continue
            model = "paid-a"
        if path.startswith("none"):
            emit({"decision": "none", "confidence": 0.4, "reason": "沒有合適類別", "model": model, "cost_usd": cost})
            continue
        emit({"decision": "category", "category": "one", "confidence": 0.65 if path.startswith("low") else 0.9, "reason": "符合文件內容", "model": model, "cost_usd": cost})
elif verb == "draft_taxonomy":
    q = json.load(sys.stdin)
    assert q["locale"] in ("en", "zh-CN", "zh-TW")
    assert 0 <= q["budget_usd"] <= 0.125
    assert q["samples"] and q["existing"] == [] and len((q["guide"] or "").encode()) <= 8192
    if q["kind"] == "assets":
        assert all(open(os.path.join(sys.argv[3], s["key"] + ".jpg"), "rb").read(2) == bytes([255, 216]) for s in q["samples"])
    else:
        assert all(s["excerpt"] and not s["image"] for s in q["samples"])
    nodes = [{"key": "k0", "parent": None, "label": "One", "note": ""}, {"key": "k1", "parent": "k0", "label": "Draft", "note": "新增子類別"}, {"key": "k2", "parent": "k0", "label": " ", "note": ""}]
    emit({"nodes": nodes, "reason": "依樣本整理", "model": "free-a", "cost_usd": 0})
else:
    sys.exit(2)
