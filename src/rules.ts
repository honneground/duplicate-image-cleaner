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

export type KeepCriterion =
  | "name_asc"
  | "name_desc"
  | "size_asc"
  | "size_desc"
  | "oldest"
  | "newest"
  | "folder_priority"
  | "path_shallow"
  | "path_deep";

export type KeepRuleConfig = {
  manual: boolean;
  criteria: KeepCriterion[];
};

export const KEEP_CRITERIA: { id: KeepCriterion; label: string; shortLabel: string }[] = [
  { id: "name_asc", label: "First by Name", shortLabel: "First by Name" },
  { id: "name_desc", label: "Last by Name", shortLabel: "Last by Name" },
  { id: "size_asc", label: "Smallest File Size", shortLabel: "Smallest Size" },
  { id: "size_desc", label: "Largest File Size", shortLabel: "Largest Size" },
  { id: "oldest", label: "Oldest Modified", shortLabel: "Oldest" },
  { id: "newest", label: "Newest Modified", shortLabel: "Newest" },
  { id: "folder_priority", label: "Folder Priority", shortLabel: "Folder Priority" },
  { id: "path_shallow", label: "Shortest Path (Fewest Folders)", shortLabel: "Shortest Path" },
  { id: "path_deep", label: "Longest Path (Most Folders)", shortLabel: "Longest Path" },
];

export type KeepCriterionDimension = "name" | "size" | "path" | "time" | "folder";

const DIMENSION_DEFAULTS: KeepCriterion[] = [
  "name_asc",
  "size_asc",
  "path_shallow",
  "oldest",
  "folder_priority",
];

export function criterionDimension(criterion: KeepCriterion): KeepCriterionDimension {
  switch (criterion) {
    case "name_asc":
    case "name_desc":
      return "name";
    case "size_asc":
    case "size_desc":
      return "size";
    case "path_shallow":
    case "path_deep":
      return "path";
    case "oldest":
    case "newest":
      return "time";
    case "folder_priority":
      return "folder";
  }
}

export function nextTieBreakerCriterion(current: KeepCriterion[]): KeepCriterion | null {
  const used = new Set(current.map(criterionDimension));
  return DIMENSION_DEFAULTS.find((c) => !used.has(criterionDimension(c))) ?? null;
}

export const DEFAULT_KEEP_RULE: KeepRuleConfig = {
  manual: false,
  criteria: ["name_asc"],
};

export const rules = [
  "Keep First by Name",
  "Keep Last by Name",
  "Keep Oldest",
  "Keep Newest",
  "Keep by Folder Priority",
  "Manual Selection",
];

const VALID_CRITERIA = new Set<string>(KEEP_CRITERIA.map((c) => c.id));

export function isValidKeepCriterion(value: unknown): value is KeepCriterion {
  return typeof value === "string" && VALID_CRITERIA.has(value);
}

export function normalizeKeepRule(input: unknown): KeepRuleConfig {
  if (typeof input === "number") return ruleFromLegacyIndex(input);
  if (input && typeof input === "object") {
    const obj = input as Partial<KeepRuleConfig>;
    if (obj.manual === true) {
      const kept = Array.isArray(obj.criteria)
        ? obj.criteria.filter(isValidKeepCriterion).slice(0, 5)
        : [];
      return { manual: true, criteria: kept.length > 0 ? kept : ["name_asc"] };
    }
    if (Array.isArray(obj.criteria)) {
      const deduped: KeepCriterion[] = [];
      for (const c of obj.criteria) {
        if (isValidKeepCriterion(c) && !deduped.includes(c)) {
          deduped.push(c);
          if (deduped.length >= 5) break;
        }
      }
      if (deduped.length > 0) {
        return { manual: false, criteria: deduped };
      }
    }
  }
  return { manual: false, criteria: [...DEFAULT_KEEP_RULE.criteria] };
}

export function ruleFromLegacyIndex(index: number): KeepRuleConfig {
  switch (index) {
    case 1:
      return { manual: false, criteria: ["name_desc"] };
    case 2:
      return { manual: false, criteria: ["oldest"] };
    case 3:
      return { manual: false, criteria: ["newest"] };
    case 4:
      return { manual: false, criteria: ["folder_priority"] };
    case 5:
      return { manual: true, criteria: ["name_asc"] };
    default:
      return { manual: false, criteria: ["name_asc"] };
  }
}

export function formatKeepRuleSummary(config: KeepRuleConfig): string {
  if (config.manual) return "Manual";
  const labels = config.criteria.map(
    (id) => KEEP_CRITERIA.find((c) => c.id === id)?.shortLabel ?? id
  );
  if (labels.length === 0) return "First by Name";
  return labels.join(" → ");
}

/** Count path segments (directory hierarchy depth + filename) rather than character length. */
export function pathDepth(rawPath: string): number {
  let clean = rawPath;
  if (clean.startsWith("\\\\?\\UNC\\")) clean = clean.slice(8);
  else if (clean.startsWith("\\\\?\\")) clean = clean.slice(4);
  return clean.split(/[\\/]+/).filter(Boolean).length;
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const stem = (name: string) => name.replace(/\.[^.]+$/, "");

export function byName(a: Photo, b: Photo): number {
  return (
    collator.compare(stem(a.name), stem(b.name)) ||
    collator.compare(a.name, b.name) ||
    a.path.localeCompare(b.path, "en")
  );
}

export function compareCriterion(a: Photo, b: Photo, criterion: KeepCriterion): number {
  switch (criterion) {
    case "name_asc":
      return collator.compare(stem(a.name), stem(b.name)) || collator.compare(a.name, b.name);
    case "name_desc":
      return -(collator.compare(stem(a.name), stem(b.name)) || collator.compare(a.name, b.name));
    case "size_asc":
      return a.size - b.size;
    case "size_desc":
      return b.size - a.size;
    case "oldest":
      return a.modified - b.modified;
    case "newest":
      return b.modified - a.modified;
    case "folder_priority":
      return a.rank - b.rank;
    case "path_shallow":
      return pathDepth(a.path) - pathDepth(b.path);
    case "path_deep":
      return pathDepth(b.path) - pathDepth(a.path);
  }
}

export function pick(groups: Photo[][], rule: number | KeepRuleConfig): Set<number> {
  const config = typeof rule === "number" ? ruleFromLegacyIndex(rule) : rule;
  const selected = new Set<number>();
  if (config.manual) return selected;

  const criteria: KeepCriterion[] =
    config.criteria.length > 0 ? config.criteria : ["name_asc"];

  for (const group of groups) {
    const sorted = [...group].sort((a, b) => {
      for (const criterion of criteria) {
        const cmp = compareCriterion(a, b, criterion);
        if (cmp !== 0) return cmp;
      }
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
