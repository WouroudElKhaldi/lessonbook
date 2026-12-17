/** Puts a list in your own order: `saved` is ids. What you haven't placed yet goes after the one it usually follows, or last if it's usually last. */
export function inMyOrder(list, saved, idOf) {
  const place = new Map((saved ?? []).map((id, n) => [id, n]));
  const placed = (x) => place.has(idOf(x));
  const result = list.filter(placed).sort((a, b) => place.get(idOf(a)) - place.get(idOf(b)));
  const lastPlaced = list.findLastIndex(placed);
  list.forEach((x, n) => {
    if (placed(x)) return;
    if (n > lastPlaced) result.push(x);
    else result.splice(n ? result.indexOf(list[n - 1]) + 1 : 0, 0, x);
  });
  return result;
}
