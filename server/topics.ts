/** Topic-only input: "Distributed locking", or a whole list. The planner works out everything else. */
import { AppError, Ctx, hasPhrase, json, normalize } from './context.ts';
import { catalog } from './plans.ts';

export const MAX_TOPICS = 20;

const EXPLICIT = /^(?:topics?\s*:|(?:learn|study|teach me)(?:\s+about)?\b:?)\s*/i;
/** A line that starts like this is a task to do, not a subject to learn. */
const ACTION = /^(?:add|apply|ask|book|build|buy|call|cancel|check|clean|complete|cook|create|do|draw|email|estimate|exclude|explain|file|finish|fix|focus|get|give|go|have|help|implement|install|make|meet|message|move|only|order|pack|pay|pick|plan|practi[cs]e|prepare|print|read|record|rehearse|remind|renew|reply|return|review|run|schedule|send|set|show|sign|simulate|submit|take|text|trace|update|visit|walk|wash|watch|write)\b/i;
/** Dates, times, lengths and priorities belong to tasks. */
const TASK_DETAIL = /\b(?:today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|every|daily|weekly|urgent|asap|(?:high|normal|low)[- ]priority|\d{1,2}(?::\d{2})?\s?[ap]m|\d{1,2}:\d{2}|\d{4}-\d{2}-\d{2}|(?:\d+|an?|one|two|three|four|half an)[\s-]?(?:min(?:ute)?s?|h(?:ou)?rs?|days?))\b/i;
const TECHNICAL = new RegExp(`\\b(?:${[
  'kafka', 'redis', 'rabbitmq', 'sqs', 'sns', 'kinesis', 'dynamodb', 'cassandra', 'postgres(?:ql)?', 'mysql', 'mongodb', 'elasticsearch', 'spanner', 's3', 'aws', 'gcp', 'azure', 'lambda',
  'kubernetes', 'docker', 'terraform', 'nginx', 'grpc', 'graphql', 'rest', 'http/?[23]?', 'tcp', 'udp', 'dns', 'cdn', 'tls', 'oauth2?', 'jwt', 'websockets?', 'webrtc',
  'python', 'javascript', 'typescript', 'node(?:\\.?js)?', 'java', 'golang', 'rust', 'react', 'sql', 'nosql', 'c\\+\\+', 'spring', 'django', 'fastify', 'express',
  'distributed', 'lock(?:s|ing)?', 'consensus', 'raft', 'paxos', 'quorum', 'replication', 'shard(?:s|ing)?', 'partition(?:s|ing)?', 'hashing', 'cach(?:e|es|ing)', 'consisten(?:t|cy)', 'idempoten(?:t|cy)',
  'concurren(?:t|cy)', 'transactions?', 'isolation levels?', 'acid', 'cap theorem', 'mvcc', 'wal', 'index(?:es|ing)', 'b-?trees?', 'lsm', 'bloom filters?', 'crdts?', 'sagas?', 'cqrs', 'event sourcing', 'event[- ]driven',
  'microservices?', 'message queues?', 'pub/?sub', 'load balanc(?:er|ers|ing)', 'rate limit(?:er|ers|ing)', 'circuit breakers?', 'back-?pressure', 'throttling', 'observability', 'tracing', 'service mesh', 'api', 'apis', 'gateways?',
  'decorators?', 'generators?', 'closures?', 'promises?', 'event loop', 'async(?:io)?', 'await', 'threads?', 'threading', 'mutex(?:es)?', 'semaphores?', 'deadlocks?', 'garbage collection', 'memory (?:management|leaks?)', 'pointers?', 'gil',
  'arrays?', 'linked lists?', 'heaps?', 'stacks?', 'tries', 'trie', 'graphs?', 'binary (?:search|trees?)', 'hash ?(?:maps?|tables?)', 'dynamic programming', 'recursion', 'backtracking', 'sliding window', 'two pointers', 'topological sort', 'bfs', 'dfs', 'dijkstra', 'greedy', 'sorting', 'big[- ]o', 'algorithms?', 'data structures?',
  'design patterns?', 'solid', 'system design', 'architecture', 'authentication', 'authori[sz]ation', 'encryption', 'machine learning', 'llms?', 'embeddings?', 'vector (?:search|databases?)', 'rag', 'transformers', 'databases?', 'operating systems?', 'networking', 'ci/?cd',
].join('|')})(?![\\w])`, 'i');

const names = (t: string) => [t, t.replace(/^design\s+(?:an?\s+|the\s+)?/i, '')];
/** The local catalog exercise a topic asks for, if there is one. */
export const catalogEntry = (topic: string) =>
  catalog().find((e) => names(topic).some((n) => [e.title, ...e.aliases].some((a) => normalize(a) === normalize(n))));

/** Topics in the order given, without repeats. Empty when the text is a task, a command or a sentence. */
export function parseTopics(input: string): string[] {
  const explicit = EXPLICIT.test(input.trim());
  const body = input.trim().replace(EXPLICIT, '');
  const parts = (body.includes('\n') ? body.split('\n') : body.split(/,\s*(?:and\s+)?|\s+and\s+(?=[^,]*$)(?<=,.*)/))
    .map((s) => s.replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, '').replace(/[\s,.;:]+$/, '').trim()).filter(Boolean);
  const subject = (s: string) => s.length <= 80 && s.split(/\s+/).length <= 8 && !/[.?!;:]\s/.test(s) && !ACTION.test(s) && !TASK_DETAIL.test(s);
  if (!parts.length || !parts.every(subject)) return [];
  // Unless the user says "learn" or "topics:", the words themselves must look like study material.
  const known = parts.filter((s) => TECHNICAL.test(s) || catalogEntry(s)).length;
  if (!explicit && known < Math.ceil(parts.length / 2)) return [];
  const seen = new Set<string>();
  return parts.filter((s) => { const k = normalize(s); return k !== '' && !seen.has(k) && !!seen.add(k); });
}

export function requireTopicCount(topics: string[]): void {
  if (topics.length > MAX_TOPICS) throw new AppError(422, 'too_many_topics', `That is ${topics.length} topics. Add up to ${MAX_TOPICS} at a time.`);
}

/** Splits topics into those already queued or finished, and those that still need a plan. */
export function sortTopics(ctx: Ctx, topics: string[]): { known: string[]; fresh: string[] } {
  if (!topics.length) return { known: [], fresh: [] };
  const taken = new Set(ctx.db.all(`SELECT s.title, s.aliases FROM scenario s WHERE EXISTS
      (SELECT 1 FROM task t WHERE t.scenario_id = s.id AND t.status IN ('open','done'))`)
    .flatMap((s) => [s.title, ...json<string[]>(s.aliases, [])]).map(normalize));
  const isKnown = (t: string) => names(t).some((n) => taken.has(normalize(n)));
  return { known: topics.filter(isKnown), fresh: topics.filter((t) => !isKnown(t)) };
}

export const covers = (i: { title: string; key: string; aliases: string[] }, topic: string) =>
  names(topic).some((n) => [i.title, i.key, ...i.aliases].some((x) => hasPhrase(x, n)));
