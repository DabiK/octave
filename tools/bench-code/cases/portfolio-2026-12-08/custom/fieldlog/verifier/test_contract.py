import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
sys.path.insert(0,'/app')
import fieldlog

class Contract(unittest.TestCase):
 def test_jsonl_valid(self):
  rows=fieldlog.read_jsonl(io.StringIO('\n{"station":" b ","value":32,"unit":"F"}\n{"station":"a","value":"2.5","unit":"C","extra":1}\n'))
  self.assertEqual(rows,[dict(station='b',value=32,unit='F'),dict(station='a',value=2.5,unit='C')])
 def test_jsonl_invalid(self):
  for line in ['[]','null','{','{"station":"a","unit":"C"}','{"station":"a","value":true,"unit":"C"}','{"station":" ","value":3,"unit":"C"}','{"station":"a","value":"inf","unit":"C"}']:
   with self.subTest(line=line), self.assertRaisesRegex(ValueError,'line 3'):
    fieldlog.read_jsonl(io.StringIO('\n{"station":"ok","value":1,"unit":"C"}\n'+line+'\n'))
 def test_tsv_valid(self):
  rows=fieldlog.read_tsv(io.StringIO('unit\textra\tvalue\tstation\nC\tx\t10\t"north\tgate"\n\nF\ty\t50\tsouth\n'))
  self.assertEqual(rows,[dict(station='north\tgate',value=10,unit='C'),dict(station='south',value=50,unit='F')])
 def test_tsv_invalid(self):
  for text,number in [('station\tunit\na\tC\n',1),('station\tvalue\tunit\tstation\na\t1\tC\tb\n',1),('station\tvalue\tunit\na\t1\tC\n\nb\tnan\tC\n',4),('station\tvalue\tunit\na\t1\n',2)]:
   with self.subTest(text=text), self.assertRaisesRegex(ValueError,f'line {number}'):
    fieldlog.read_tsv(io.StringIO(text))
 def run_cli(self, files, extra=()):
  with tempfile.TemporaryDirectory() as directory:
   paths=[]
   for name,text in files:
    path=Path(directory)/name;path.write_text(text);paths.append(str(path))
   return subprocess.run([sys.executable,'-m','fieldlog',*extra,*paths],cwd='/app',text=True,capture_output=True,timeout=10)
 def test_cli_combined(self):
  p=self.run_cli([('a.csv','station,value,unit\nx,10,C\n'),('b.JSONL','{"station":"x","value":68,"unit":"F"}\n'),('c.tsv','station\tvalue\tunit\ny\t5\tC\n')])
  self.assertEqual(p.returncode,0,p.stderr)
  self.assertEqual(json.loads(p.stdout),[dict(station='x',count=2,min=10,max=20,mean=15),dict(station='y',count=1,min=5,max=5,mean=5)])
 def test_override(self):
  p=self.run_cli([('a.feed','{"station":"x","value":3,"unit":"C"}\n')],['--format','jsonl'])
  self.assertEqual(p.returncode,0,p.stderr);self.assertEqual(json.loads(p.stdout)[0]['count'],1)
 def test_atomic_failure(self):
  for second in [('bad.jsonl','{}\n'),('bad.tsv','station\tvalue\tunit\na\tbad\tC\n'),('bad.feed','x')]:
   p=self.run_cli([('ok.csv','station,value,unit\na,1,C\n'),second])
   self.assertEqual(p.returncode,2,p.stderr);self.assertEqual(p.stdout,'');self.assertIn(second[0],p.stderr)
 def test_legacy(self):
  p=self.run_cli([('a.csv','station,value,unit\nx,10,C\n')])
  self.assertEqual(p.returncode,0,p.stderr);self.assertEqual(json.loads(p.stdout)[0]['mean'],10)

if __name__=='__main__': unittest.main()
