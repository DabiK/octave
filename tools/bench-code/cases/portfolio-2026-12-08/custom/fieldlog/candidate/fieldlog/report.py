def summarize(observations):
    grouped = {}
    for row in observations:
        value = row['value'] if row['unit'] == 'C' else (row['value'] - 32) * 5 / 9
        grouped.setdefault(row['station'], []).append(value)
    return [{'station': name, 'count': len(values), 'min': min(values), 'max': max(values),
             'mean': sum(values) / len(values)} for name, values in sorted(grouped.items())]
