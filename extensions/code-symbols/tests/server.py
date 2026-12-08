import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from urllib.request import Request, urlopen


package = Path(__file__).resolve().parents[3] / 'target/extension-packages/code-symbols'
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp) / 'repo'
    root.mkdir()
    (root / 'check.rs').write_text('struct Wing { power: u8 }')
    env = os.environ | {'HOME':tmp} | {f'XDG_{k}_HOME':f'{tmp}/{k}' for k in ['CONFIG','DATA','CACHE','STATE']}
    server = subprocess.Popen([sys.argv[1], 'serve', str(root), '--port','0','--no-open','--single-project'], env=env, stdout=subprocess.PIPE, text=True)
    try:
        url = server.stdout.readline().strip()
        def api(path, method='GET', data=None):
            req = Request(url + '/api/' + path, method=method, data=json.dumps(data).encode() if data else None, headers={'Origin':url,'Content-Type':'application/json'})
            with urlopen(req, timeout=5) as response:
                return json.load(response)
        plugin = api('plugins','POST',{'path':str(package)})
        assert not plugin['enabled']
        path = 'extracts?path=check.rs'
        assert api(path)['contributions'] == []
        api('plugins/code-symbols/enabled','PUT',{'enabled':True,'revision':plugin['revision']})
        deadline = time.monotonic() + 12
        while not (rows := api(path)['contributions']) and time.monotonic() < deadline:
            time.sleep(.05)
        assert rows and rows[0]['origin'] == {'plugin_id':'code-symbols','revision':plugin['revision']}, rows
        assert rows[0]['symbols'] == [{'name':'Wing','kind':'struct','line':1,'scope':None},{'name':'power','kind':'field','line':1,'scope':'Wing'}], rows
        api('plugins/code-symbols/enabled','PUT',{'enabled':False,'revision':plugin['revision']})
        assert api(path)['contributions'] == []
        print(json.dumps(rows,ensure_ascii=False))
    finally:
        server.terminate()
        server.wait(timeout=5)
