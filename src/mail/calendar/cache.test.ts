// test_calendar_cache.js of the Qt client, ported as written. Typed with the shapes in types.ts.
import { test } from "nsh/test";
import { assert, deepEqual } from "./testing";
import * as cache from "./cache";
import type { CalendarEvent } from "./types";

test("test_calendar_cache.js", () => {

  const first = { uid: "one", sourceId: "google:a@example.com", start: { ms: 100 }, end: { ms: 200 } } as unknown as CalendarEvent
  const second = { uid: "two", sourceId: "caldav:work", start: { ms: 300 }, end: { ms: 400 } } as unknown as CalendarEvent
  let store = cache.putRange(cache.emptyStore(), "a@example.com", 0, 1000, [first, second], 10)

  {
    const hidden = cache.putRange(store, "a@example.com", 0, 1000, [first], 20, [first.sourceId!])
    assert.strictEqual(cache.eventsFor(hidden, "a@example.com", 0, 1000, [second.sourceId!]).length, 1,
      "hiding a calendar must not erase its cached events")
    assert.strictEqual(cache.eventsFor(hidden, "a@example.com", 250, 750, [second.sourceId!]).length, 1,
      "an overlapping cached range remains useful while offline")
    assert.strictEqual(cache.eventsFor(hidden, "different@example.com", 250, 750, [second.sourceId!]).length, 0,
      "overlap fallback must retain the account boundary")
    const deleted = cache.putRange(hidden, "a@example.com", 0, 1000, [], 30, [second.sourceId!])
    assert.strictEqual(cache.eventsFor(deleted, "a@example.com", 0, 1000, [second.sourceId!]).length, 0,
      "a successful empty refresh must remove deleted events")
  }

  assert.deepStrictEqual(JSON.parse(JSON.stringify(
    cache.eventsFor(store, "a@example.com", 0, 1000, ["google:a@example.com"]))), [first])
  assert.deepStrictEqual(JSON.parse(JSON.stringify(
    cache.eventsFor(store, "a@example.com", 1000, 2000, ["google:a@example.com"]))), [])
  assert.deepStrictEqual(JSON.parse(JSON.stringify(
    cache.eventsFor(store, "b@example.com", 0, 1000, ["google:a@example.com"]))), [],
    "the same date range in another account must not reuse this account's cache")
  assert.deepStrictEqual(JSON.parse(JSON.stringify(cache.load("not json"))),
    JSON.parse(JSON.stringify(cache.emptyStore())))
  assert.deepStrictEqual(JSON.parse(JSON.stringify(cache.load(cache.serialize(store)))),
    JSON.parse(JSON.stringify(store)))

  // Version 1 calendar ranges predate googleId. Restoring one would make every
  // cached Google event look unwritable until a refresh happened to replace it,
  // so the schema change invalidates those ranges instead of drawing a calendar
  // whose Edit... and Delete... controls silently disappear.
  const versionOne = JSON.stringify({ version: 1, ranges: {
    old: { events: [{ uid: "legacy", sourceId: "google:a@example.com" }] }
  } })
  assert.deepStrictEqual(JSON.parse(JSON.stringify(cache.load(versionOne))),
    JSON.parse(JSON.stringify(cache.emptyStore())),
    "a cache without Google item ids must be refreshed rather than restored")

  for (let i = 0; i < 20; i++)
    store = cache.putRange(store, "a@example.com", i * 1000, (i + 1) * 1000, [first], i + 20)
  assert.ok(Object.keys(store.ranges).length <= cache.MAX_RANGES)


});

test("bad times cannot interrupt restoration of other cached meetings", () => {
  const valid = { uid: "call", sourceId: "work", start: { ms: 100 }, end: { ms: 200 } }
  const invalid = { valueOf: null, toString: null }
  const rows = [
    { ...valid, start: { ms: invalid } },
    { ...valid, end: { ms: invalid } },
    { ...valid, start: { ms: 100, resolved: false, tzid: invalid } },
    valid,
  ] as unknown as CalendarEvent[]
  const store = cache.putRange(cache.emptyStore(), "me", 0, 1000, rows)
  assert.deepStrictEqual(cache.load(JSON.stringify({ ...store, version: 3 })), cache.emptyStore())
  assert.deepStrictEqual(cache.eventsFor(cache.load(cache.serialize(store)), "me", 0, 1000, ["work"]), [valid])
})
