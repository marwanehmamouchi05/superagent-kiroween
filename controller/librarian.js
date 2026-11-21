export function catalogueRequest() {
  return { op: 'catalogue', path: '.' };
}

export function receipt(result) {
  if (!result.length) return 'No matching file in the approved folders.';
  return 'Found ' + result[0].path;
}
