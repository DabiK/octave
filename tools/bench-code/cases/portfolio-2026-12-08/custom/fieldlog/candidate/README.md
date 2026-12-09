# Fieldlog
A dependency-free Python library for summarizing sensor observations.
Run existing checks with `python3 -m unittest discover -s tests`.
The CLI is `python3 -m fieldlog INPUT.csv` and emits JSON.
Measurements contain station (nonempty text), value (finite number), and unit (C or F).
Reports use Celsius, sorted station names, and count/min/max/mean values.
The current CSV input and `summarize` API are stable.
