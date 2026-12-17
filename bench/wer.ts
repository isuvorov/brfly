// Word error rate with the normalization Russian ASR papers use (Golos, GigaAM):
// lowercase, ё → е, no punctuation, numbers spelled out. Without it a model that writes
// "в 2 раза" is punished against a reference that says "в два раза".

const ONES = [
  '',
  'один',
  'два',
  'три',
  'четыре',
  'пять',
  'шесть',
  'семь',
  'восемь',
  'девять',
  'десять',
  'одиннадцать',
  'двенадцать',
  'тринадцать',
  'четырнадцать',
  'пятнадцать',
  'шестнадцать',
  'семнадцать',
  'восемнадцать',
  'девятнадцать',
];
const TENS = [
  '',
  '',
  'двадцать',
  'тридцать',
  'сорок',
  'пятьдесят',
  'шестьдесят',
  'семьдесят',
  'восемьдесят',
  'девяносто',
];
const HUNDREDS = [
  '',
  'сто',
  'двести',
  'триста',
  'четыреста',
  'пятьсот',
  'шестьсот',
  'семьсот',
  'восемьсот',
  'девятьсот',
];

function below1000(n: number, feminine: boolean): string[] {
  const words = [HUNDREDS[Math.floor(n / 100)]];
  const rest = n % 100;
  if (rest < 20) {
    words.push(ONES[rest]);
  } else {
    words.push(TENS[Math.floor(rest / 10)], ONES[rest % 10]);
  }
  const out = words.filter(Boolean);
  if (feminine && out.length > 0) {
    const last = out[out.length - 1];
    if (last === 'один') out[out.length - 1] = 'одна';
    if (last === 'два') out[out.length - 1] = 'две';
  }
  return out;
}

function plural(n: number, forms: [string, string, string]): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 19) return forms[2];
  if (mod10 === 1) return forms[0];
  if (mod10 >= 2 && mod10 <= 4) return forms[1];
  return forms[2];
}

/** 2024 → "две тысячи двадцать четыре" (nominative; good enough for WER) */
export function numberToWords(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n >= 1e12) return String(n);
  if (n === 0) return 'ноль';
  const groups: Array<[number, [string, string, string] | null, boolean]> = [
    [1e9, ['миллиард', 'миллиарда', 'миллиардов'], false],
    [1e6, ['миллион', 'миллиона', 'миллионов'], false],
    [1e3, ['тысяча', 'тысячи', 'тысяч'], true],
    [1, null, false],
  ];
  const words: string[] = [];
  let rest = n;
  for (const [size, forms, feminine] of groups) {
    const count = Math.floor(rest / size);
    rest %= size;
    if (count === 0) continue;
    words.push(...below1000(count, feminine));
    if (forms) words.push(plural(count, forms));
  }
  return words.join(' ');
}

export function normalizeWords(text: string): string[] {
  const spelled = text
    .toLowerCase()
    .replace(/ё/g, 'е')
    // "1 500" and "1,5": keep digit groups together, read a decimal as two numbers
    .replace(/(\d)\s(?=\d{3}\b)/g, '$1')
    .replace(/\d+/g, (digits) => ` ${numberToWords(Number(digits))} `)
    // Hyphenated words are written both ways by people and models: split them
    .replace(/(\p{L})-(?=\p{L})/gu, '$1 ');
  return spelled.match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Word-level Levenshtein distance */
export function editDistance(ref: readonly string[], hyp: readonly string[]): number {
  let prev = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const cur = [i];
    for (let j = 1; j <= hyp.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[hyp.length];
}

/** Corpus WER: all errors over all reference words, as in papers (not a mean of per-file WERs) */
export function corpusWer(pairs: ReadonlyArray<{ ref: string; hyp: string }>): number {
  let errors = 0;
  let words = 0;
  for (const { ref, hyp } of pairs) {
    const r = normalizeWords(ref);
    errors += editDistance(r, normalizeWords(hyp));
    words += r.length;
  }
  return words === 0 ? 0 : errors / words;
}
