export function quote(weightGrams, zone) {
  if (!Number.isSafeInteger(weightGrams) || weightGrams < 1 || weightGrams > 30000) throw new RangeError('invalid weight');
  if (!['domestic', 'international'].includes(zone)) throw new RangeError('invalid zone');
  return (zone === 'domestic' ? 350 : 900) + Math.ceil(weightGrams / 500) * (zone === 'domestic' ? 75 : 200);
}
