import json
import os
import sys
import time


def emit(value):
    print(json.dumps(value), flush=True)


verb = sys.argv[1]
first_calls = {}
if verb == "estimate":
    request = json.load(sys.stdin)
    assert request["lanes"] == (2 if request["work"] == "classify" else 1)
    assert all(isinstance(request["item_chars"][kind], int) and request["item_chars"][kind] > 100 for kind in ("assets", "docs") if request[kind] > 0)
    emit({"free_models": ["free-a", "free-b"], "distinct_free": True, "paid": {"label": "Paid", "max_usd": 0.125 * ((request["assets"] + request["docs"]) * request["lanes"] if request["work"] == "classify" else 1), "max_usd_per_call": 0.125}})
elif verb == "classify":
    for line in sys.stdin:
        q = json.loads(line)
        item = q["item"]
        path = item["path"]
        second = q["lane"] == "second"
        assert 0 <= q["budget_usd"] <= 0.125
        assert "category" not in item and "first" not in q and len(q["guide"] or "") <= 8192
        if item["image"]:
            assert os.stat(sys.argv[3]).st_size > 0 and item["excerpt"] is None
        else:
            assert len(item["excerpt"]) <= 1500 and not os.path.exists(sys.argv[3])
        if "lanecount" in path and second:
            time.sleep(0.35)
        if "flight" in path:
            time.sleep(0.25)
        if path.startswith("slow"):
            time.sleep(0.09)
        model = "free-b" if second else "free-a"
        cost = 0
        if path.startswith("paid"):
            cost = 0.0625 if "lanecount" in path else 0.125
            if not q["allow_paid"] or q["budget_usd"] < cost:
                emit({"decision": "unavailable", "code": "budget", "message": "預算不足", "cost_usd": 0})
                continue
            model = "paid-b" if second else "paid-a"
        if path.startswith("single") and second:
            emit({"decision": "unavailable", "code": "no_model", "message": "無其他模型", "cost_usd": 0})
            continue
        assert not q["avoid_models"] if not second else q["avoid_models"] == ["paid-a" if path.startswith("paid") else "free-a"]
        answer = {"decision": "category", "category": "two" if second and path.startswith("split") else "one", "confidence": 0.65 if second and path.startswith("low") else 0.9, "reason": "符合文件內容", "model": model, "cost_usd": cost}
        if "lanecount" in path and not second:
            first_calls[path] = first_calls.get(path, 0) + 1
            answer["reason"] = f"{os.getpid()}:{first_calls[path]}"
        if second and path.startswith("none"):
            answer.pop("category")
            answer["decision"] = "none"
        emit(answer)
elif verb == "draft_taxonomy":
    q = json.load(sys.stdin)
    assert 0 <= q["budget_usd"] <= 0.125
    assert q["samples"] and q["existing"] and len((q["guide"] or "").encode()) <= 8192
    if q["kind"] == "assets":
        assert all(open(os.path.join(sys.argv[3], s["key"] + ".jpg"), "rb").read(2) == bytes([255, 216]) for s in q["samples"])
    else:
        assert all(s["excerpt"] and not s["image"] for s in q["samples"])
    nodes = [{"key": "k0", "parent": None, "label": "One", "note": "", "existing": "one", "examples": []}, {"key": "k1", "parent": "k0", "label": "Draft", "note": "新增子類別", "existing": None, "examples": [s["key"] for s in q["samples"]]}]
    emit({"nodes": nodes, "reason": "依樣本整理", "model": "free-a", "cost_usd": 0})
else:
    sys.exit(2)
