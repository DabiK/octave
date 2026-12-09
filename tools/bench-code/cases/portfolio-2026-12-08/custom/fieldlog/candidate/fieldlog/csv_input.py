import csv
from .model import observation

def read_csv(stream):
    return [observation(row['station'], row['value'], row['unit']) for row in csv.DictReader(stream)]
