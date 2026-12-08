import hashlib
import json
import os
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import subprocess
import sys
import tempfile
import time
import tomllib


PACKAGE = Path(__file__).resolve().parents[3] / 'target/extension-packages/code-symbols'


def memory(pid):
    total = 0
    stack = [pid]
    while stack:
        p = Path('/proc') / str(stack.pop())
        try:
            for line in (p / 'smaps_rollup').read_text().splitlines():
                if line.startswith('Pss:'):
                    total += int(line.split()[1])
                    break
            for children in p.glob('task/*/children'):
                stack.extend(children.read_text().split())
        except (FileNotFoundError, ProcessLookupError):
            pass
    return total


def measure(repo):
    section = tomllib.loads((PACKAGE/'plugin.toml').read_text())['extractor']
    suffixes = {'.' + ext for ext in section['extensions']}
    cmd = ['bwrap','--die-with-parent','--unshare-all','--clearenv','--cap-drop','ALL','--ro-bind','/usr/lib','/usr/lib','--ro-bind-try','/usr/lib64','/usr/lib64','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64','--proc','/proc','--dev','/dev','--ro-bind',str(repo),'/repo','--ro-bind',str(PACKAGE),'/plugin','--chdir','/repo','--','/plugin/bin/code-symbols','/repo']
    with tempfile.TemporaryDirectory() as tmp, ThreadPoolExecutor(1) as pool:
        env = os.environ | {'HOME':tmp, 'TMPDIR':tmp} | {f'XDG_{k}_HOME':f'{tmp}/{k}' for k in ['CONFIG','DATA','CACHE','STATE']}
        names = subprocess.check_output(['rg','--files','--hidden','--no-require-git','-g','!.git','-0'], cwd=repo, env=env)
        paths = sorted(os.fsdecode(p) for p in names.split(b'\0') if p and Path(os.fsdecode(p)).suffix.lower() in suffixes)
        paths = [p for p in paths if not (repo/p).is_symlink() and (repo/p).stat().st_size <= section['max_file_mb'] << 20]
        count = symbols = peak = 0
        start = time.monotonic()
        for i in range(0,len(paths),16):
            batch = [dict(path=p, sha256=hashlib.sha256((repo/p).read_bytes()).hexdigest()) for p in paths[i:i+16]]
            requests = [dict(id=1,method='handshake',params=dict(protocol_version=1,required_capabilities=['worktree_file'],optional_capabilities=[])),dict(id=2,method='extract_batch',params=dict(source={'kind':'worktree_file'},files=batch))]
            data = ''.join(json.dumps(q)+'\n' for q in requests)
            with subprocess.Popen(cmd,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as child:
                reply = pool.submit(child.communicate,data)
                while not reply.done():
                    peak = max(peak,memory(child.pid))
                    time.sleep(.005)
                output,_ = reply.result()
                assert child.returncode == 0
            hello,result = map(json.loads,output.splitlines())
            assert hello['ok'] and result['ok'], (hello,result)
            rows = result['result']['items']
            count += len(rows)
            symbols += sum(len(r['symbols']) for r in rows)
        elapsed = time.monotonic()-start
        print(json.dumps(dict(repo=repo.name,attempted=len(paths),published=count,symbols=symbols,seconds=round(elapsed,3),files_per_sec=round(len(paths)/elapsed,1),peak_tree_pss_mib=round(peak/1024,1))))


for root in sys.argv[1:]:
    measure(Path(root).resolve())
