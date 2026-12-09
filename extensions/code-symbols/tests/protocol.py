import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
BINARY = HERE.parents[2] / "target/extension-packages/code-symbols/bin/code-symbols"
HELLO = {"protocol_version": 1, "required_capabilities": ["worktree_file"], "optional_capabilities": ["future"]}


class Protocol(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.process = subprocess.Popen([BINARY, self.root], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.addCleanup(self.finish)
        self.seq = 0

    def finish(self):
        self.process.stdin.close()
        self.process.stdout.close()
        self.assertEqual(self.process.wait(timeout=5), 0)

    def call(self, method, params):
        self.seq += 1
        print(json.dumps(dict(id=self.seq, method=method, params=params)), file=self.process.stdin, flush=True)
        reply = json.loads(self.process.stdout.readline())
        self.assertEqual(reply['id'], self.seq)
        return reply

    def hello(self):
        result = self.call('handshake', HELLO)['result']
        self.assertEqual(result, dict(protocol_version=1, capabilities=['worktree_file'], ignored_optional_capabilities=['future']))

    def batch(self, files):
        return self.call('extract_batch', dict(files=files, source={'kind':'worktree_file'}))

    def file(self, path, source):
        data = source.encode()
        (self.root / path).parent.mkdir(parents=True, exist_ok=True)
        (self.root / path).write_bytes(data)
        return dict(path=path, sha256=hashlib.sha256(data).hexdigest())

    def test_language_fixtures(self):
        self.hello()
        fixtures = json.loads((HERE / 'fixtures.json').read_text())
        del fixtures['imports']
        files = [self.file(path, case['source']) for path, case in fixtures.items()]
        rows = self.batch(files)['result']['items']
        self.assertEqual(rows, self.batch(files)['result']['items'])
        index = {r['path']: r['symbols'] for r in rows}
        for path, case in fixtures.items():
            with self.subTest(path=path):
                expected = [dict(name=n, kind=k, line=int(l), **({'scope':s[0]} if s else {})) for n,k,l,*s in case['declarations']]
                self.assertEqual(index.get(path), expected)

    def test_project_imports(self):
        self.hello()
        cases = json.loads((HERE / 'fixtures.json').read_text())['imports']
        files = {p: self.file(p, s) for p, s in cases['files'].items()}
        rows = self.batch([files[p] for p in cases['expected']])['result']['items']
        edges = {r['path']: r.get('refs', []) for r in rows}
        for path, expected in cases['expected'].items():
            with self.subTest(path=path):
                resolved = [[e['line'], e['kind'], next((t for t in [e['target'], *e.get('alternatives', [])] if (self.root / t).exists()), e['target'])] for e in edges[path]]
                self.assertEqual(resolved, expected)

    def test_negotiation_errors(self):
        for mismatch in [dict(protocol_version=2), dict(required_capabilities=['future'])]:
            self.assertEqual(self.call('handshake', HELLO | mismatch)['error']['code'], 'unsupported_capability')
            self.assertFalse(self.batch([])['ok'])
        self.hello()
        self.assertEqual(self.call('unexpected', {})['error']['code'], 'unknown_method')
        self.assertEqual(self.call('extract_batch', {'files':[],'source':{'kind':'git_blob'}})['error']['code'], 'invalid_source')
        self.assertEqual(self.batch([dict(path='../outer.rs', sha256='0'*64)])['error']['code'], 'invalid_source')
        self.assertEqual(self.batch([dict(path='file.py', sha256='0'*64)]*129)['error']['code'], 'quota_exceeded')

    def test_file_isolation(self):
        self.hello()
        files = [self.file('large.py','x' * (2**21+1)), self.file('broken.py', 'def :'), self.file('ok.py','def fine(): pass')]
        (self.root / 'link.py').symlink_to(self.root / 'ok.py')
        files.extend(dict(path=p, sha256='0'*64) for p in ['link.py', 'missing.ts'])
        self.assertEqual(self.batch(files)['result']['items'], [dict(path='ok.py', facets={}, symbols=[dict(name='fine',kind='function',line=1)])])


if __name__ == '__main__':
    unittest.main()
