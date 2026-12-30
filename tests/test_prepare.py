import hashlib
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'engine'))
import prepare


class Recovery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.cache = Path(tmp.name)
        self.data = b'0123456789'
        self.item = dict(size=10, sha256=hashlib.sha256(self.data).hexdigest(), name='test', url='https://example.org/test')
        self.partial = self.cache/(self.item['sha256']+'.part')
        self.progress = prepare.Progress([self.item])
        patches = [patch.object(prepare,'CACHE',self.cache), patch.object(prepare,'emit'), patch.object(prepare.time,'sleep')]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def response(self, req, timeout):
        self.assertEqual(req.get_header('Range'),'bytes=4-9')
        obj = io.BytesIO(self.data[4:])
        obj.status = 206
        obj.headers = {'Content-Range':'bytes 4-9/10'}
        return obj

    def test_interrupted(self):
        self.partial.write_bytes(self.data[:4])
        with patch('urllib.request.urlopen',self.response):
            prepare.fetch_large(self.item,self.progress,self.partial)
        with patch('urllib.request.urlopen',side_effect=AssertionError):
            self.assertEqual(prepare.fetch(self.item,self.progress).read_bytes(),self.data)

    def test_corrupt(self):
        def wrong(*args,**kwargs):
            obj = io.BytesIO(b'not-trust!')
            obj.status = 200
            return obj
        with patch('urllib.request.urlopen',wrong):
            with self.assertRaises(RuntimeError):
                prepare.fetch(self.item,self.progress)
        self.assertFalse(self.partial.exists())


if __name__ == '__main__':
    unittest.main()
