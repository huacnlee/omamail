// The cache file is read back as untrusted. A range's fields stay
// `unknown` until a rule checks them.
import { compareEvents, eventInRange } from "./calendar";
import type { CalendarCacheRange, CalendarCacheStore, CalendarEvent, JsonObject } from "./types";
// Older ranges may contain placeholder times or omit occurrences that
// were filtered out before their time zone could be resolved.
export var VERSION = 4
export var MAX_RANGES = 8
export var MAX_EVENTS = 2500

export function emptyStore(): CalendarCacheStore {
  return { version: VERSION, ranges: {} }
}

export function isObject(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

export function load(text?: unknown): CalendarCacheStore {
  var raw: unknown = null
  try { raw = JSON.parse(String(text || "")) } catch (e) {}
  if (!isObject(raw) || Number(raw.version) !== VERSION || !isObject(raw.ranges))
    return emptyStore()
  // Each range is still unchecked; its fields are read as `unknown`.
  return { version: VERSION, ranges: raw.ranges as unknown as { [key: string]: CalendarCacheRange } }
}

export function serialize(store?: CalendarCacheStore | null): string {
  return JSON.stringify(store || emptyStore())
}

export function rangeKey(scope: string | null | undefined, startMs: number, endMs: number): string {
  return String(scope || "") + "\n" + Math.floor(Number(startMs) || 0)
    + ":" + Math.floor(Number(endMs) || 0)
}

function validMoment(value: unknown): boolean {
  return isObject(value) && Number.isFinite(value.ms)
    && (value.tzid === undefined || typeof value.tzid === "string")
}

export function eventsFor(store: CalendarCacheStore | null | undefined, scope: string | null | undefined,
    startMs: number, endMs: number, enabledSourceIds?: string[] | null): CalendarEvent[] {
  var source = store && store.ranges ? store.ranges[rangeKey(scope, startMs, endMs)] : null
  if (!source && store && store.ranges) {
    var candidates = Object.keys(store.ranges).filter(function(key) {
      var range = store.ranges[key]
      return key.indexOf(String(scope || "") + "\n") === 0
        && Number(range.startMs) < Number(endMs) && Number(range.endMs) > Number(startMs)
    })
    candidates.sort(function(a, b) { return Number(store.ranges[b].at) - Number(store.ranges[a].at) })
    if (candidates.length) source = store.ranges[candidates[0]]
  }
  var values: unknown[] = source && Array.isArray(source.events) ? source.events : []
  const enabled = new Set(enabledSourceIds || [])
  var out: CalendarEvent[] = []
  for (var j = 0; j < values.length; j++) {
    const event = values[j] as CalendarEvent | null | undefined
    if (!event || !enabled.has(event.sourceId || "") || !validMoment(event.start)
        || (event.end && !validMoment(event.end))
        || (event.summary != null && typeof event.summary !== "string")) continue
    if (eventInRange(event, startMs, endMs)) out.push(event)
  }
  return out.sort(compareEvents)
}

function hasRanges(store: CalendarCacheStore | null | undefined): boolean {
  return !!store && isObject(store.ranges)
}

/** The stored events of the sources that were not refreshed. */
function keptEvents(events: readonly unknown[], refreshedSourceIds: string[]): CalendarEvent[] {
  var kept: CalendarEvent[] = []
  for (const event of events)
    if (isObject(event) && refreshedSourceIds.indexOf(String(event.sourceId || "")) < 0)
      kept.push(event as unknown as CalendarEvent)
  return kept
}

export function putRange(store: CalendarCacheStore | null | undefined, scope: string | null | undefined,
    startMs: number, endMs: number, events?: CalendarEvent[] | null, nowMs?: number,
    refreshedSourceIds?: string[] | null): CalendarCacheStore {
  var source: { [key: string]: CalendarCacheRange } = hasRanges(store) ? store!.ranges : {}
  var ranges: { [key: string]: CalendarCacheRange } = {}
  for (var key in source) ranges[key] = source[key]
  var kept: CalendarEvent[] = Array.isArray(events) ? events.slice() : []
  var old = source[rangeKey(scope, startMs, endMs)]
  if (Array.isArray(refreshedSourceIds) && old && Array.isArray(old.events)) {
    kept = kept.concat(keptEvents(old.events, refreshedSourceIds))
  }
  ranges[rangeKey(scope, startMs, endMs)] = {
    startMs: Number(startMs) || 0,
    endMs: Number(endMs) || 0,
    at: Number(nowMs) || 0,
    events: kept.slice(0, MAX_EVENTS)
  }
  var keys = Object.keys(ranges)
  keys.sort(function(a, b) { return Number(ranges[b].at) - Number(ranges[a].at) })
  for (var i = MAX_RANGES; i < keys.length; i++) delete ranges[keys[i]]
  return { version: VERSION, ranges: ranges }
}
