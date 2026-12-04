/** Binary search the sorted UTF-16 text without expanding a 120k-entry Map in each worker. */
export function dictionaryLookup(dictionary: string, word: string): string | undefined {
  let low = 0;
  let high = dictionary.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const start = Math.max(low, dictionary.lastIndexOf("\n", middle - 1) + 1);
    const tab = dictionary.indexOf("\t", start);
    const key = dictionary.slice(start, tab);
    if (word < key) high = start;
    else {
      const end = dictionary.indexOf("\n", tab);
      if (key === word) return dictionary.slice(tab + 1, end);
      low = end + 1;
    }
  }
}

const units =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const months =
  "january february march april may june july august september october november december".split(
    " ",
  );
const ordinals: Record<string, string> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};

function cardinal(n: number): string {
  if (n < 20) return units[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? " " + units[n % 10] : "");
  const [power, name] =
    n >= 1e9
      ? ([1e9, "billion"] as const)
      : n >= 1e6
        ? ([1e6, "million"] as const)
        : n >= 1000
          ? ([1000, "thousand"] as const)
          : ([100, "hundred"] as const);
  return (
    cardinal(Math.floor(n / power)) + " " + name + (n % power ? " " + cardinal(n % power) : "")
  );
}
function numberWords(s: string): string {
  return s.length > 12 || (s.startsWith("0") && s.length > 1)
    ? [...s].map((d) => units[+d]).join(" ")
    : cardinal(+s);
}
function ordinal(s: string): string {
  return numberWords(s).replace(
    /[a-z]+$/,
    (w) => ordinals[w] ?? (w.endsWith("y") ? w.slice(0, -1) + "ieth" : w + "th"),
  );
}
function year(s: string): string {
  const n = +s;
  return n >= 1100 && n < 2100 && n % 100 >= 10
    ? cardinal(Math.floor(n / 100)) + " " + cardinal(n % 100)
    : cardinal(n);
}
const titles: Record<string, string> = {
  dr: "doctor",
  mr: "mister",
  mrs: "missus",
  ms: "miz",
  prof: "professor",
  vs: "versus",
};
function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[’‘]/g, "'")
    .replace(/\b(Dr|Mr|Mrs|Ms|Prof|vs)\.(?=\s)/gi, (_, t: string) => titles[t.toLowerCase()])
    .replace(/\b([ap])\.?m\.(?=\s|$)/gi, (_, p: string) => p.toUpperCase() + "M")
    .replace(/\b(?:[A-Za-z]\.){2,}/g, (s) => s.replaceAll(".", "").toUpperCase())
    .replace(
      /\b(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g,
      (_, y, m, d) => `${months[+m - 1]} ${ordinal(String(+d))} ${year(y)}`,
    )
    .replace(
      /\b(\d{1,2}):([0-5]\d)\b/g,
      (_, h, m) => cardinal(+h) + (+m === 0 ? " o'clock" : (+m < 10 ? " oh " : " ") + cardinal(+m)),
    )
    .replace(/\b\d{1,3}(?:,\d{3})+\b/g, (s) => s.replaceAll(",", ""))
    .replace(/([$£€])(\d+)(?:\.(\d{1,2})(?!\d))?/g, (_, symbol, amount, fraction = "") => {
      const unit = symbol === "$" ? "dollar" : symbol === "£" ? "pound" : "euro";
      const cents = +fraction.padEnd(2, "0");
      const minor =
        symbol === "£" ? (cents === 1 ? "penny" : "pence") : cents === 1 ? "cent" : "cents";
      return (
        numberWords(amount) +
        " " +
        unit +
        (+amount === 1 ? "" : "s") +
        (cents ? " and " + cardinal(cents) + " " + minor : "")
      );
    })
    .replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, (_, n) => ordinal(n))
    .replace(
      /(\d+)\.(\d+)/g,
      (_, whole, fraction: string) =>
        numberWords(whole) + " point " + [...fraction].map((d) => units[+d]).join(" "),
    )
    .replace(/\d+/g, (s) => " " + numberWords(s) + " ")
    .replace(/%/g, " percent ")
    .replace(/&/g, " and ");
}
const letterNames =
  "eɪ biː siː diː iː ɛf ʤiː eɪʧ aɪ ʤeɪ keɪ ɛl ɛm ɛn oʊ piː kjuː ɑːɹ ɛs tiː juː viː dˈʌbəljuː ɛks waɪ ziː".split(
    " ",
  );
const letters: Record<string, string> = Object.fromEntries(
  Array.from("abcdefghijklmnopqrstuvwxyz", (c, i) => [c, letterNames[i]]),
);
const clusters: Record<string, string> = {
  tion: "ʃən",
  sion: "ʒən",
  tch: "ʧ",
  dge: "ʤ",
  igh: "aɪ",
  sh: "ʃ",
  ch: "ʧ",
  th: "θ",
  ph: "f",
  ng: "ŋ",
  ck: "k",
  qu: "kw",
  wh: "w",
  ee: "iː",
  ea: "iː",
  ai: "eɪ",
  ay: "eɪ",
  oa: "oʊ",
  oi: "ɔɪ",
  oy: "ɔɪ",
  ou: "aʊ",
  ow: "oʊ",
  oo: "uː",
  ar: "ɑːɹ",
  er: "ɚ",
  ir: "ɜːɹ",
  ur: "ɜːɹ",
  or: "ɔːɹ",
};
const consonants: Record<string, string> = {
  a: "æ",
  c: "k",
  e: "ɛ",
  g: "ɡ",
  i: "ɪ",
  j: "ʤ",
  o: "ɑ",
  q: "k",
  r: "ɹ",
  u: "ʌ",
  x: "ks",
  y: "j",
};
function unknown(word: string): string {
  // Prefer intelligible letter names to guessing how an unvocalized identifier sounds.
  if (!/[aeiouy]/.test(word)) return [...word].map((c) => letters[c]).join(" ");
  return word.replace(
    /tion|sion|tch|dge|igh|sh|ch|th|ph|ng|ck|qu|wh|ee|ea|ai|ay|oa|oi|oy|ou|ow|oo|ar|er|ir|ur|or|./g,
    (s, at: number) => {
      if (s === "e" && at === word.length - 1 && at > 1) return "";
      if (s === "y" && at === word.length - 1) return "i";
      if (s === "c" && /[eiy]/.test(word.charAt(at + 1))) return "s";
      return clusters[s] ?? consonants[s] ?? (s === "'" ? "" : s);
    },
  );
}
const initialisms = new Set([
  "AI",
  "API",
  "AM",
  "PM",
  "CPU",
  "DNS",
  "ETA",
  "FAQ",
  "HR",
  "ID",
  "IT",
  "PR",
  "QA",
  "PDF",
  "UI",
  "UK",
  "US",
  "URL",
  "UTC",
  "UX",
  "VPN",
]);

export function speakEnglish(text: string, lookup: (word: string) => string | undefined): string {
  const result: string[] = [];
  for (const token of normalize(text).match(/[A-Za-z]+(?:'[A-Za-z]+)*|[;:,.!?—…()“”"]/g) ?? []) {
    if (!/^[A-Za-z]/.test(token)) {
      if (result.length) result[result.length - 1] += token;
      continue;
    }
    const word = token.toLowerCase();
    const known = lookup(word);
    if (initialisms.has(token) || (!known && token.length > 1 && token === token.toUpperCase()))
      result.push([...word].map((c) => letters[c]).join(" "));
    else result.push(known ?? unknown(word));
  }
  return result.join(" ");
}
