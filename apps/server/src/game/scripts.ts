/**
 * Every change of a running game is one of these scripts, because Redis runs a script without
 * interruption. ARGV[1] is always the time in ms, or '' for the clock of the Redis server.
 *
 * Things to know when editing:
 * - Lua prints big numbers rounded, so sorted-set scores go through string.format('%.0f').
 * - cjson turns an empty list into {}, so lists of option ids travel as "a,b".
 */
const HELPERS = `
local function now()
  if ARGV[1] ~= '' then return tonumber(ARGV[1]) end
  local t = redis.call('TIME')
  return t[1] * 1000 + math.floor(t[2] / 1000)
end
local function get(field) return redis.call('HGET', KEYS[1], field) end
local function num(field) return tonumber(get(field)) end
local function boardScore(total, cumMs)
  return string.format('%.0f', total * 1e9 + (999999999 - math.min(cumMs, 999999999)))
end
`;

/** KEYS state players nicks board shownBoard · ARGV now nickname nickKey tokenHash joinId random max ttl */
const JOIN = `
local phase = get('phase')
if not phase or phase == 'ENDED' then return {'NOT_FOUND'} end
local holder = redis.call('HGET', KEYS[3], ARGV[3])
if holder then
  local player = cjson.decode(redis.call('HGET', KEYS[2], holder))
  if player.joinId == ARGV[5] and not player.kicked then
    player.tokenHash = ARGV[4]
    redis.call('HSET', KEYS[2], holder, cjson.encode(player))
    return {'OK', holder}
  end
end
if get('locked') == '1' then return {'ROOM_LOCKED'} end
if num('playerCount') >= tonumber(ARGV[7]) then return {'ROOM_FULL'} end
if holder then return {'NICKNAME_TAKEN'} end
-- Equal scores are sorted by id, highest first, so ids count down: whoever joined first wins.
local seq = redis.call('HINCRBY', KEYS[1], 'joins', 1)
local id = string.format('%04d-%s', math.max(9999 - seq, 0), ARGV[6])
redis.call('HSET', KEYS[2], id, cjson.encode({
  nickname = ARGV[2], tokenHash = ARGV[4], joinId = ARGV[5], joinedAt = now(), kicked = false,
  fromQ = phase == 'LOBBY' and 0 or num('qIndex') + 1, total = 0, streak = 0, cumCorrectMs = 0
}))
redis.call('HSET', KEYS[3], ARGV[3], id)
redis.call('ZADD', KEYS[4], boardScore(0, 0), id)
redis.call('ZADD', KEYS[5], boardScore(0, 0), id)
redis.call('HINCRBY', KEYS[1], 'playerCount', 1)
for i = 2, 5 do redis.call('EXPIRE', KEYS[i], ARGV[8]) end
return {'OK', id}
`;

/** KEYS state players board answers distribution · ARGV now playerId qIndex "a,b" ttl */
const SUBMIT = `
local phase = get('phase')
local raw = redis.call('HGET', KEYS[2], ARGV[2])
if not phase or not raw then return {'NOT_FOUND'} end
local player = cjson.decode(raw)
if player.kicked then return {'KICKED'} end
-- Before the window check: a repeated request must not turn an accepted answer into a refusal.
if redis.call('HEXISTS', KEYS[4], ARGV[2]) == 1 then
  return {'OK', 1, num('answered'), num('expected')}
end
if phase == 'LOBBY' then return {'NOT_STARTED'} end
local q = tonumber(ARGV[3])
if phase ~= 'QUESTION' or num('qIndex') ~= q then return {'WINDOW_CLOSED'} end
local at, startsAt, endsAt = now(), num('startsAt'), num('endsAt')
if at < startsAt or q < player.fromQ then return {'NOT_STARTED'} end
if at > endsAt then return {'WINDOW_CLOSED'} end

local known = ',' .. get('options') .. ','
local chosen = {}
for option in string.gmatch(ARGV[4], '[^,]+') do
  if not string.find(known, ',' .. option .. ',', 1, true) then return {'BAD_REQUEST'} end
  chosen[#chosen + 1] = option
end
if #chosen == 0 or (#chosen > 1 and get('type') ~= 'multi') then return {'BAD_REQUEST'} end

-- The same formula as computeScore() in packages/shared/src/scoring.ts.
local correct = ARGV[4] == get('correct')
local streakBefore, points = player.streak, 0
if correct then
  local responseMs = at - startsAt
  local base = math.floor(num('points') * (1 - responseMs / (endsAt - startsAt) / 2) + 0.5)
  points = base + math.floor(base * math.min(player.streak, 5) * 0.1 + 0.5)
  player.streak = player.streak + 1
  player.cumCorrectMs = player.cumCorrectMs + responseMs
  player.total = player.total + points
else
  player.streak = 0
end
redis.call('HSETNX', KEYS[4], ARGV[2], cjson.encode({
  optionIds = ARGV[4], receivedAt = at, responseMs = at - startsAt, correct = correct, points = points,
  streakBefore = streakBefore
}))
redis.call('HSET', KEYS[2], ARGV[2], cjson.encode(player))
redis.call('ZADD', KEYS[3], boardScore(player.total, player.cumCorrectMs), ARGV[2])
for _, option in ipairs(chosen) do redis.call('HINCRBY', KEYS[5], option, 1) end
redis.call('EXPIRE', KEYS[4], ARGV[5])
redis.call('EXPIRE', KEYS[5], ARGV[5])
return {'OK', 0, redis.call('HINCRBY', KEYS[1], 'answered', 1), num('expected')}
`;

/** KEYS state players board shownBoard answers-of-the-current-question · ARGV now playerId */
const KICK = `
local raw = redis.call('HGET', KEYS[2], ARGV[2])
if not raw then return {0, 0} end
local player = cjson.decode(raw)
if player.kicked then return {0, 0} end
player.kicked = true
redis.call('HSET', KEYS[2], ARGV[2], cjson.encode(player))
redis.call('ZREM', KEYS[3], ARGV[2])
redis.call('ZREM', KEYS[4], ARGV[2])
redis.call('HINCRBY', KEYS[1], 'playerCount', -1)
if get('phase') ~= 'QUESTION' or player.fromQ > num('qIndex') then return {1, 0} end
local expected = redis.call('HINCRBY', KEYS[1], 'expected', -1)
local answered = num('answered')
if redis.call('HEXISTS', KEYS[5], ARGV[2]) == 1 then
  answered = redis.call('HINCRBY', KEYS[1], 'answered', -1)
end
return {1, answered >= expected and 1 or 0}
`;

/** KEYS state · ARGV now locked */
const LOCK = `
if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('HSET', KEYS[1], 'locked', ARGV[2]) end
return 1
`;

/**
 * LOBBY → QUESTION(0), or REVEAL(i) → QUESTION(i+1).
 * KEYS state, then all keys to renew
 * ARGV now fromPhase fromIndex correct options type points limitMs countdownMs ttl
 */
const ASK = `
if get('phase') ~= ARGV[2] or num('qIndex') ~= tonumber(ARGV[3]) then return 0 end
if ARGV[2] == 'LOBBY' and num('playerCount') == 0 then return -1 end
local startsAt = now() + tonumber(ARGV[9])
if ARGV[2] == 'LOBBY' then redis.call('HSET', KEYS[1], 'startedAt', now()) end
redis.call('HSET', KEYS[1], 'phase', 'QUESTION', 'qIndex', tonumber(ARGV[3]) + 1,
  'startsAt', startsAt, 'endsAt', startsAt + tonumber(ARGV[8]),
  'correct', ARGV[4], 'options', ARGV[5], 'type', ARGV[6], 'points', ARGV[7],
  'answered', 0, 'expected', get('playerCount'))
for _, key in ipairs(KEYS) do redis.call('EXPIRE', key, ARGV[10]) end
return 1
`;

/**
 * QUESTION(i) → REVEAL(i).
 * KEYS state players board shownBoard answers, then all keys to renew · ARGV now qIndex ttl
 */
const CLOSE = `
local q = tonumber(ARGV[2])
if get('phase') ~= 'QUESTION' or num('qIndex') ~= q then return 0 end
redis.call('HSET', KEYS[1], 'phase', 'REVEAL', 'revealAt', now())
local answered = {}
for _, id in ipairs(redis.call('HKEYS', KEYS[5])) do answered[id] = true end
local players = redis.call('HGETALL', KEYS[2])
for i = 1, #players, 2 do
  local player = cjson.decode(players[i + 1])
  if player.streak > 0 and not answered[players[i]] then
    player.streak = 0
    redis.call('HSET', KEYS[2], players[i], cjson.encode(player))
  end
end
redis.call('COPY', KEYS[3], KEYS[4], 'REPLACE')
for _, key in ipairs(KEYS) do redis.call('EXPIRE', key, ARGV[3]) end
return 1
`;

/**
 * LOBBY or REVEAL → ENDED. ARGV[2] limits it to the reveal of that question, unless it is ''.
 * KEYS state, then all keys to renew · ARGV now qIndex ttl
 */
const END = `
local phase = get('phase')
if phase ~= 'REVEAL' and (phase ~= 'LOBBY' or ARGV[2] ~= '') then return 0 end
if ARGV[2] ~= '' and num('qIndex') ~= tonumber(ARGV[2]) then return 0 end
redis.call('HSET', KEYS[1], 'phase', 'ENDED', 'endedAt', now())
for _, key in ipairs(KEYS) do redis.call('EXPIRE', key, ARGV[3]) end
return 1
`;

/** KEYS state, then all other keys · ARGV now ttl */
const SAVED = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], 'saved', 1)
for _, key in ipairs(KEYS) do redis.call('EXPIRE', key, ARGV[2]) end
return 1
`;

export const SCRIPTS = {
  join: HELPERS + JOIN,
  submit: HELPERS + SUBMIT,
  kick: HELPERS + KICK,
  lock: LOCK,
  ask: HELPERS + ASK,
  close: HELPERS + CLOSE,
  end: HELPERS + END,
  saved: SAVED,
};
export type ScriptName = keyof typeof SCRIPTS;
