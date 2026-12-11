const separators = '[\\s().-]*';

export function phoneKey(value) {
  if (typeof value !== 'string' || !/^\+?[\d\s().-]+$/.test(value)) return undefined;
  const digits = value.replace(/\D/g, '');
  const key = digits.startsWith('0084') ? '0' + digits.slice(4)
    : digits.startsWith('84') && digits.length >= 10 ? '0' + digits.slice(2) : digits;
  return /^\d{8,15}$/.test(key) ? key : undefined;
}

export function phoneMatch(value) {
  const key = phoneKey(value);
  if (!key) return undefined;
  const digits = [...(key.startsWith('0') ? key.slice(1) : key)].join(separators);
  const local = key.startsWith('0') ? '(?:0|\\+?8' + separators + '4|0' + separators + '0' + separators + '8' + separators + '4)' + separators : '\\+?';
  return new RegExp('^' + separators + local + digits + separators + '$');
}
