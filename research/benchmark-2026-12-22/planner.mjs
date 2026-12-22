const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonblank = value => typeof value === 'string' && value.trim().length > 0;

function minute(value) {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new TypeError('Expected HH:mm');
  }
  return (Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) + 1080) % 1440;
}

function validate(edition) {
  if (!record(edition)) throw new TypeError('Expected an edition');
  const {id, days, lineup} = edition;
  if (!nonblank(id) || !Array.isArray(days) || !Array.isArray(lineup)) {
    throw new TypeError('Invalid edition fields');
  }
  for (const label of days) {
    if (!nonblank(label)) throw new TypeError('Invalid day label');
  }

  const seen = new Set();
  const slots = [];
  for (const item of lineup) {
    if (!record(item)) throw new TypeError('Expected a performance');
    const {artist, day, stage, start, end} = item;
    if (!nonblank(artist) || (stage != null && !nonblank(stage)) ||
        !Number.isInteger(day) || day < 0 || day >= days.length) {
      throw new TypeError('Invalid performance fields');
    }

    let from = Infinity, until = Infinity;
    if (start != null || end != null) {
      from = minute(start);
      until = minute(end);
      if (until <= from) throw new RangeError('End must be later within the festival day');
    }

    // Keep literal pipes out of every current key, including those in user text.
    const uid = JSON.stringify([id, day, days[day], artist, stage ?? null, start ?? null, end ?? null])
      .replaceAll('|', '\\u007c');
    if (seen.has(uid)) throw new TypeError('Duplicate performance');
    seen.add(uid);
    slots.push({uid, artist, day, from, until});
  }
  return slots;
}

function oldKey(first, second) {
  return [first, second].sort().join('|||');
}

function winnerOf({key, a, b}, slots, counts, picks) {
  const x = slots[a], y = slots[b];
  const map = picks instanceof Map;
  if (map ? picks.has(key) : Object.hasOwn(picks, key)) {
    const value = map ? picks.get(key) : picks[key];
    return value === x.uid ? a : value === y.uid ? b : null;
  }

  const legacy = oldKey(x.artist, y.artist);
  // Count overlapping delimiter positions too, e.g. A||||B.
  if (x.artist === y.artist || counts.get(legacy) !== 1 ||
      legacy.indexOf('|||') !== legacy.lastIndexOf('|||')) return null;
  const name = map ? picks.get(legacy) : Object.hasOwn(picks, legacy) ? picks[legacy] : undefined;
  return name === x.artist ? a : name === y.artist ? b : null;
}

export function plan(edition, picks = {}) {
  const slots = validate(edition);
  const ids = slots.map(s => s.uid);
  const days = Array.from({length: edition.days.length}, () => []);
  slots.forEach(({day}, i) => days[day].push(i));

  const conflicts = [];
  const counts = new Map();
  for (const order of days) {
    order.sort((a, b) => slots[a].from - slots[b].from || a - b);
    for (let i = 0; i < order.length; i++) {
      const first = order[i];
      for (let j = i + 1; j < order.length; j++) {
        const second = order[j];
        if (slots[second].from >= slots[first].until) break;
        const key = JSON.stringify([ids[first], ids[second]].sort());
        conflicts.push({key, a: Math.min(first, second), b: Math.max(first, second)});
        const legacy = oldKey(slots[first].artist, slots[second].artist);
        counts.set(legacy, (counts.get(legacy) ?? 0) + 1);
      }
    }
  }

  const lost = new Set(), winners = new Map(), unresolved = [];
  for (const clash of conflicts) {
    const win = winnerOf(clash, slots, counts, picks ?? {});
    if (win === null) {
      unresolved.push(clash.key);
    } else {
      lost.add(win === clash.a ? clash.b : clash.a);
      winners.set(clash.key, win);
    }
  }

  const kept = [], dropped = [];
  for (let i = 0; i < ids.length; i++) if (!lost.has(i)) kept.push(i);
  for (const [key, win] of winners) if (lost.has(win)) dropped.push(key);
  return {days, ids, conflicts, kept, dropped, unresolved};
}

// Limit staged data to plain records and arrays. Shared memory can alias
// across a structured clone, even through a view in optional metadata.
function checkData(value, seen = new Set()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) return;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError('Expected plain edition data');
  }
  seen.add(value);
  for (const child of Object.values(value)) checkData(child, seen);
}

export async function replace(previous, edition, verify) {
  try {
    const staged = structuredClone(edition);
    validate(staged);
    checkData(staged);
    if (await verify(structuredClone(staged)) === true) {
      return {ok: true, edition: staged};
    }
  } catch {
    // All staging or verification failures keep the existing schedule.
  }
  return {ok: false, edition: previous};
}
