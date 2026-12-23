const numbers = new Intl.NumberFormat('en');
export const formatNumber = (value: number) => numbers.format(value);

/** 123456 → 123 456, which is easier to read from a distance and to type. */
export const formatCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
