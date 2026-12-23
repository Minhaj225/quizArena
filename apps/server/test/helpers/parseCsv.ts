/** A small RFC 4180 reader, so that tests see what a spreadsheet would. */
export function parseCsv(csv: string): string[][] {
  const rows: string[][] = [[]];
  const cell = /(?:"((?:[^"]|"")*)"|([^,\r\n]*))(,|\r\n|$)/gy;
  for (let match = cell.exec(csv); match; match = cell.exec(csv)) {
    const [, quoted, plain, end] = match;
    rows.at(-1)?.push(quoted === undefined ? (plain ?? '') : quoted.replaceAll('""', '"'));
    if (end === '\r\n') rows.push([]);
    if (end === '' || cell.lastIndex === csv.length) break;
  }
  return rows.filter((row) => row.length > 0);
}
