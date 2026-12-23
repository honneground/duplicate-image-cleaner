export type Photo = {
  id: number;
  path: string;
  name: string;
  rank: number;
  protected: boolean;
  size: number;
  modified: number;
  created: number;
  width: number;
  height: number;
  frames?: number;
};

export const rules = [
  "Keep First by Name",
  "Keep Last by Name",
  "Keep Oldest",
  "Keep Newest",
  "Keep by Folder Priority",
  "Manual Selection",
];

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const stem = (name: string) => name.replace(/\.[^.]+$/, "");

export function byName(a: Photo, b: Photo): number {
  return (
    collator.compare(stem(a.name), stem(b.name)) ||
    collator.compare(a.name, b.name) ||
    a.path.localeCompare(b.path, "en")
  );
}

export function pick(groups: Photo[][], rule: number): Set<number> {
  const selected = new Set<number>();
  for (const group of groups) {
    if (rule === 5) continue;
    const sorted = [...group].sort((a, b) => {
      if (rule === 1) return byName(b, a);
      if (rule === 2) return a.modified - b.modified || byName(a, b);
      if (rule === 3) return b.modified - a.modified || byName(a, b);
      if (rule === 4) return a.rank - b.rank || byName(a, b);
      return byName(a, b);
    });
    const keeper = group.some((x) => x.protected) ? undefined : sorted[0];
    for (const item of group) {
      if (!item.protected && item !== keeper) {
        selected.add(item.id);
      }
    }
  }
  return selected;
}

export function toggle(group: Photo[], target: Photo, selected: Set<number>): Set<number> {
  const next = new Set(selected);
  if (target.protected) return next;
  if (!next.delete(target.id) && group.some((other) => other.id !== target.id && !selected.has(other.id))) {
    next.add(target.id);
  }
  return next;
}

export function keepOnly(group: Photo[], keep: Photo, selected: Set<number>): Set<number> {
  const next = new Set(selected);
  if (!group.some((x) => x.id === keep.id) || group.some((x) => x.protected)) {
    return next;
  }
  for (const item of group) {
    if (item.id === keep.id) next.delete(item.id);
    else next.add(item.id);
  }
  return next;
}
