const pending = new Map();

// Call only after authorization. Keys include the complete data scope of the read.
export function shareRead(parts, load) {
  const key = JSON.stringify(parts);
  if (!pending.has(key)) {
    const request = Promise.resolve().then(load).finally(() => pending.delete(key));
    pending.set(key, request);
  }
  return pending.get(key);
}
