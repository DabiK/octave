import math

def observation(station, value, unit):
    if not isinstance(station, str) or not station.strip():
        raise ValueError('station must be nonempty')
    if isinstance(value, bool):
        raise ValueError('value must be numeric')
    value = float(value)
    if not math.isfinite(value) or unit not in ('C', 'F'):
        raise ValueError('invalid measurement')
    return {'station': station.strip(), 'value': value, 'unit': unit}
