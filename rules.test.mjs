import test from "node:test"
import assert from "node:assert/strict"
import { criterionDimension, keepOnly, nextTieBreakerCriterion, pathDepth, pick, toggle } from "./core/ui/src/rules.ts"

function group(...names) {
  return names.map((name, id) => ({ id, name, path: name, rank: id, modified: 2 - id, protected: false }))
}

for (const names of [["42.jpg", "24.jpg"], ["10.jpg", "2.jpg"], ["IMG_12.png", "IMG_3.png"], ["1 (1).jpg", "1.jpg"]]) {
  test(names.join(", "), () => {
    const g = group(...names)
    assert.deepEqual([...pick([g], 0)], [0])
    assert.deepEqual([...pick([g], 1)], [1])
  })
}

test("dates, priority, manual", () => {
  const g = group("42.jpg", "24.jpg")
  for (const [i, v] of [[2, [0]], [3, [1]], [4, [1]], [5, []]]) {
    assert.deepEqual([...pick([g], i)], v)
  }
})

test("protected reference", () => {
  const g = group("42.jpg", "24.jpg")
  g[0].protected = true
  const s = pick([g], 0)
  assert.deepEqual([...s], [1])
  assert.deepEqual(toggle(g, g[0], s), s)
})

test("last copy", () => {
  const g = group("42.jpg", "24.jpg")
  const s = pick([g], 0)
  assert.deepEqual(toggle(g, g[1], s), s)
})

test("switch keeper without changing other groups or history", () => {
  const g = group("24.jpg", "42.jpg", "50.jpg")
  const prev = new Set([1, 2, 72])
  assert.deepEqual(keepOnly(g, g[1], prev), new Set([0, 2, 72]))
  assert.deepEqual([...prev], [1, 2, 72])
  g[0].protected = true
  assert.deepEqual(keepOnly(g, g[1], prev), prev)
})

test("path depth counts folder segments, not characters", () => {
  assert.equal(pathDepth("foldera/img.png"), 2)
  assert.equal(pathDepth("foldera/folderb/img.png"), 3)
  assert.equal(pathDepth("C:\\a\\b\\c\\img.png"), 5)
  assert.equal(pathDepth("\\\\?\\C:\\a\\img.png"), 3)

  const g = [
    { id: 0, name: "img.png", path: "foldera/folderb/img.png", rank: 0, modified: 100, protected: false },
    { id: 1, name: "img.png", path: "averylongfoldername/img.png", rank: 0, modified: 100, protected: false },
  ]
  // Shortest path keeps depth 2 (id 1), removes depth 3 (id 0) even though depth 2 has more chars.
  assert.deepEqual([...pick([g], { manual: false, criteria: ["path_shallow"] })], [0])
  // Longest path keeps depth 3 (id 0), removes depth 2 (id 1).
  assert.deepEqual([...pick([g], { manual: false, criteria: ["path_deep"] })], [1])
})

test("multi-level tie-breaking", () => {
  const g = [
    { id: 0, name: "same.png", path: "a/b/same.png", rank: 0, modified: 500, protected: false },
    { id: 1, name: "same.png", path: "a/same.png", rank: 0, modified: 500, protected: false },
  ]
  // Level 1 (name_asc) ties, level 2 (path_shallow) picks id 1 and removes id 0.
  assert.deepEqual([...pick([g], { manual: false, criteria: ["name_asc", "path_shallow"] })], [0])
  // Level 1 (oldest) ties, level 2 (path_deep) picks id 0 and removes id 1.
  assert.deepEqual([...pick([g], { manual: false, criteria: ["oldest", "path_deep"] })], [1])

  const g2 = [
    { id: 10, name: "z.png", path: "a/z.png", rank: 0, modified: 200, protected: false },
    { id: 11, name: "a.png", path: "b/a.png", rank: 0, modified: 200, protected: false },
    { id: 12, name: "b.png", path: "c/b.png", rank: 0, modified: 100, protected: false },
  ]
  // Rank ties for all -> newest keeps {10,11} -> name_asc breaks tie to keep 11 (a.png).
  assert.deepEqual(
    [...pick([g2], { manual: false, criteria: ["folder_priority", "newest", "name_asc"] })].sort((a, b) => a - b),
    [10, 12]
  )
})

test("manual keep rule config selects nothing", () => {
  const g = group("42.jpg", "24.jpg")
  assert.deepEqual([...pick([g], { manual: true, criteria: ["name_asc"] })], [])
})

test("nextTieBreakerCriterion avoids opposite rules in used dimensions", () => {
  assert.equal(criterionDimension("name_asc"), "name")
  assert.equal(criterionDimension("name_desc"), "name")
  assert.equal(criterionDimension("size_asc"), "size")
  assert.equal(criterionDimension("size_desc"), "size")
  assert.equal(criterionDimension("path_shallow"), "path")
  assert.equal(criterionDimension("path_deep"), "path")
  assert.equal(criterionDimension("oldest"), "time")
  assert.equal(criterionDimension("newest"), "time")
  assert.equal(criterionDimension("folder_priority"), "folder")

  assert.equal(nextTieBreakerCriterion(["name_asc"]), "size_asc")
  assert.equal(nextTieBreakerCriterion(["name_asc", "size_asc"]), "path_shallow")
  assert.equal(nextTieBreakerCriterion(["name_asc", "size_asc", "path_shallow"]), "oldest")
  assert.equal(
    nextTieBreakerCriterion(["name_asc", "size_asc", "path_shallow", "oldest"]),
    "folder_priority"
  )
  assert.equal(
    nextTieBreakerCriterion(["name_asc", "size_asc", "path_shallow", "oldest", "folder_priority"]),
    null
  )
  assert.equal(nextTieBreakerCriterion(["name_desc", "size_desc", "path_deep", "newest"]), "folder_priority")
  assert.equal(nextTieBreakerCriterion(["name_desc", "name_asc"]), "size_asc")
  assert.equal(nextTieBreakerCriterion(["size_asc"]), "name_asc")
})

test("file size keep rules select smallest or largest copy", () => {
  const g = [
    { id: 0, name: "same.png", path: "a/same.png", size: 5000, rank: 0, modified: 100, protected: false },
    { id: 1, name: "same.png", path: "b/same.png", size: 1200, rank: 0, modified: 100, protected: false },
  ]
  assert.deepEqual([...pick([g], { manual: false, criteria: ["size_asc"] })], [0])
  assert.deepEqual([...pick([g], { manual: false, criteria: ["size_desc"] })], [1])
})

test("same file name keeps the original location, then the older file", () => {
  const photo = (id, path, modified) => ({
    id, path, modified, name: path.split("/").pop(), rank: 0, size: 1, protected: false,
  });
  const nested = [photo(0, "Big/copies/IMG_1.jpg", 5), photo(1, "Photos/IMG_1.jpg", 9)];
  assert.deepEqual([...pick([nested], 0)], [0]);
  const sameDepth = [photo(0, "A/IMG_1.jpg", 9), photo(1, "B/IMG_1.jpg", 5)];
  assert.deepEqual([...pick([sameDepth], 0)], [0]);
});
