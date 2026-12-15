export const normalizeQuery = (value) =>
  String(value)
    .toLowerCase()
    .replace(/plus/g, '+')
    .replace(/galaxy|redmi|xiaomi|samsung|apple|iphone|poco/g, (match) => ' ' + match + ' ')
    .replace(/[^a-z0-9+]+/g, ' ')
    .trim();

function editDistance(left, right, max) {
  if (Math.abs(left.length - right.length) > max) return max + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const current = [i];
    let rowMinimum = i;
    for (let j = 1; j <= right.length; j++) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1)
      );
      rowMinimum = Math.min(rowMinimum, current[j]);
    }
    if (rowMinimum > max) return max + 1;
    previous = current;
  }
  return previous[right.length];
}

export function scoreModel(model, tokens) {
  const normalizedName = normalizeQuery(`${model[0]} ${model[1]}`);
  const compactName = normalizedName.replace(/ /g, '');
  const words = normalizedName.split(' ');
  let score = 0;
  for (const token of tokens) {
    if (compactName.includes(token)) {
      score += normalizedName.includes(` ${token} `) ? 4 : normalizedName.includes(` ${token}`) ? 3 : 1;
      continue;
    }
    if (token.length < 3) return -1;
    const maximumDistance = token.length >= 8 ? 2 : 1;
    let bestDistance = maximumDistance + 1;
    for (const word of words) {
      if (word.length < 3) continue;
      bestDistance = Math.min(bestDistance, editDistance(token, word, maximumDistance));
      if (!bestDistance) break;
    }
    if (bestDistance > maximumDistance) return -1;
    score += bestDistance === 1 ? 1.5 : 0.8;
  }
  const query = tokens.join('');
  const aliases = model[1].split(' / ').map((part) => normalizeQuery(`${model[0]} ${part}`).replace(/ /g, ''));
  if (aliases.some((alias) => alias === query || alias.endsWith(query) || alias.replace(/[45]g$/, '').endsWith(query)))
    score += 10;
  return score - model[1].length / 400;
}
