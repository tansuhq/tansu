// Splits a shell command line into simple commands (arrays of words) well
// enough for the guards. It is not a shell parser: it errs towards finding
// more commands, never fewer. A quoted word that contains whitespace is parsed
// again as a command line, so `bash -c "git push origin main"` and
// `ssh host 'gh pr merge 1'` are seen too.

const SEPARATORS = new Set([";", "&", "|", "\n", "(", ")", "`"]);

function tokenize(line) {
  const out = []; // { word } or { sep }
  let word = "";
  let inWord = false;
  let quoted = false;
  const flush = () => {
    if (inWord) out.push({ word, quoted });
    word = "";
    inWord = false;
    quoted = false;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && i + 1 < line.length) {
      if (line[i + 1] === "\n") {
        i++;
        continue;
      }
      word += line[i + 1];
      inWord = true;
      i++;
    } else if (c === "'" || c === '"') {
      const end = line.indexOf(c, i + 1);
      const stop = end === -1 ? line.length : end;
      word += line.slice(i + 1, stop);
      inWord = true;
      quoted = true;
      i = stop;
    } else if (c === "$" && line[i + 1] === "(") {
      flush();
      out.push({ sep: "$(" });
      i++;
    } else if (SEPARATORS.has(c)) {
      flush();
      out.push({ sep: c });
    } else if (c === " " || c === "\t" || c === "\r") {
      flush();
    } else {
      word += c;
      inWord = true;
    }
  }
  flush();
  return out;
}

export function commands(line, depth = 0) {
  const result = [];
  let current = [];
  for (const token of tokenize(String(line ?? ""))) {
    if (token.sep !== undefined) {
      if (current.length) result.push(current);
      current = [];
      continue;
    }
    current.push(token.word);
    if (token.quoted && /\s/.test(token.word) && depth < 3) {
      result.push(...commands(token.word, depth + 1));
    }
  }
  if (current.length) result.push(current);
  return result;
}

export function basename(word) {
  const slash = word.lastIndexOf("/");
  return slash === -1 ? word : word.slice(slash + 1);
}

// Git options that come before the subcommand and take a separate value.
const GIT_OPTIONS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--config-env",
]);

// Finds every git invocation in a simple command: { dir, sub, args }.
// `dir` is the -C argument when one was given.
export function gitInvocations(words) {
  const found = [];
  for (let i = 0; i < words.length; i++) {
    if (basename(words[i]) !== "git") continue;
    let dir = null;
    let j = i + 1;
    while (j < words.length && words[j].startsWith("-")) {
      const opt = words[j];
      if (opt === "-C") dir = words[j + 1] ?? null;
      j += GIT_OPTIONS_WITH_VALUE.has(opt) ? 2 : 1;
    }
    if (j < words.length) found.push({ dir, sub: words[j], args: words.slice(j + 1) });
  }
  return found;
}
