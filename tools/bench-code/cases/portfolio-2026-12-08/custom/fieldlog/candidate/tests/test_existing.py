import io
import unittest
from fieldlog import read_csv, summarize

class Existing(unittest.TestCase):
    def test_csv_report(self):
        rows = read_csv(io.StringIO('station,value,unit\nb,32,F\na,10,C\nb,20,C\n'))
        self.assertEqual(summarize(rows), [dict(station='a',count=1,min=10,max=10,mean=10),dict(station='b',count=2,min=0,max=20,mean=10)])
    def test_empty(self):
        self.assertEqual(summarize([]), [])
    def test_invalid(self):
        for raw in ['station,value,unit\n,3,C\n','station,value,unit\na,nan,C\n','station,value,unit\na,3,K\n']:
            with self.assertRaises(ValueError): read_csv(io.StringIO(raw))
