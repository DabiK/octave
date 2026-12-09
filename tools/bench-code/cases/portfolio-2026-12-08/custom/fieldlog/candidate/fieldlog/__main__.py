import json
import sys
from .csv_input import read_csv
from .report import summarize

def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 1:
        raise SystemExit('usage: python -m fieldlog INPUT.csv')
    with open(argv[0], encoding='utf-8', newline='') as stream:
        rows = read_csv(stream)
    print(json.dumps(summarize(rows), sort_keys=True))

if __name__ == '__main__':
    main()
