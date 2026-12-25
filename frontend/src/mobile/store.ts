export type GroupNames = { wx: string[]; qq: string[] };

export function cleanNames(names: string[]) {
  return [...new Set(names.map(n => n.trim()).filter(n => n && n.length <= 100 && !/[\r\n\0]/.test(n)))];
}

export type Snapshot = {
  groups?: GroupNames;
  studyNotes?: string;
  format: 'csu-companion';
  version: 1;
  semester: string;
  firstMonday: string;
  exportedAt: string;
  lessons: Array<{ date: string; start: number; end: number; kind: 'course' | 'exam' | 'lab'; course: string; title: string; location: string }>;
  tasks: Array<{ id: string; kind: 'homework' | 'exam' | 'lab' | 'change' | 'other'; course: string; title: string; deadline: string; done: boolean }>;
};
const STORAGE_KEY = 'csu-companion:store:v1';
const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const ROOT_KEYS = ['format', 'version', 'semester', 'firstMonday', 'exportedAt', 'lessons', 'tasks'] as const;
const LESSON_KEYS = ['date', 'start', 'end', 'kind', 'course', 'title', 'location'] as const;
const TASK_KEYS = ['id', 'kind', 'course', 'title', 'deadline', 'done'] as const;
type Lesson = Snapshot['lessons'][number];
type Task = Snapshot['tasks'][number];
type StoredEntry = { snapshot: Snapshot; done: Array<{ id: string; done: boolean }> };
type StoreEnvelope = { schema: 1; active: string | null; semesters: StoredEntry[] };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isSection = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 12;

function assertExactKeys(value: Record<string, unknown>, keys: readonly string[], label: string) {
  const actual = Object.keys(value);
  if (actual.length !== keys.length || actual.some((key) => !keys.includes(key))) throw new Error(`${label}字段不符合契约`);
}
function fieldString(value: unknown, label: string, key: string): string {
  if (typeof value !== 'string') throw new Error(`${label}的 ${key} 必须是字符串`);
  return value;
}
function isValidDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12) return false;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
function assertDateString(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string') throw new Error(`${label}必须是字符串`);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error(`${label}必须是 YYYY-MM-DD 格式`);
  if (!isValidDate(+match[1], +match[2], +match[3])) throw new Error(`${label}不是有效日期`);
}
function assertDeadline(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string') throw new Error(`${label}必须是字符串`);
  if (value === '') return;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/.exec(value);
  if (!match) throw new Error(`${label}格式无效`);
  if (!isValidDate(+match[1], +match[2], +match[3])) throw new Error(`${label}不是有效日期`);
  if (match[4] !== undefined && (+match[4] > 23 || +match[5] > 59)) throw new Error(`${label}时间无效`);
}
function isoUtcMillis(value: unknown, label: string): number {
  if (typeof value !== 'string') throw new Error(`${label}必须是字符串`);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match) throw new Error(`${label}必须是 UTC ISO 时间并以 Z 结尾`);
  const year = +match[1], month = +match[2], day = +match[3];
  const hour = +match[4], minute = +match[5], second = +match[6];
  if (!isValidDate(year, month, day)) throw new Error(`${label}不是有效日期`);
  if (hour > 23 || minute > 59 || second > 59) throw new Error(`${label}时间无效`);
  const fraction = match[7] ?? '';
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, fraction ? Number((fraction + '000').slice(0, 3)) : 0);
  return date.getTime();
}

function validateSnapshot(value: unknown): Snapshot {
  if (!isRecord(value)) throw new Error('快照必须是对象');
  assertExactKeys(value, [...ROOT_KEYS, ...['groups','studyNotes'].filter(k=>k in value)], '快照');
  if ('studyNotes' in value && (typeof value.studyNotes !== 'string' || value.studyNotes.length>1000))
    throw new Error('学业记忆格式无效');
  let groups: GroupNames | undefined;
  if ('groups' in value) {
    const g = value.groups;
    if (!isRecord(g)) throw new Error('群名列表无效');
    assertExactKeys(g, ['wx', 'qq'], '群名列表');
    function names(input: unknown) {
      if (!Array.isArray(input) || !input.every(n => typeof n === 'string') ||
          cleanNames(input).length !== input.length) throw new Error('群名无效或重复');
      return cleanNames(input);
    }
    groups = { wx: names(g.wx), qq: names(g.qq) };
  }
  if (value.format !== 'csu-companion') throw new Error('快照 format 必须为 csu-companion');
  if (value.version !== 1) throw new Error('快照 version 必须为 1');
  const { semester, firstMonday, exportedAt } = value;
  if (typeof semester !== 'string' || semester.trim() === '') throw new Error('学期不能为空');
  assertDateString(firstMonday, 'firstMonday');
  if (typeof exportedAt !== 'string') throw new Error('exportedAt 必须是字符串');
  isoUtcMillis(exportedAt, 'exportedAt');
  if (!Array.isArray(value.lessons)) throw new Error('lessons 必须是数组');
  if (!Array.isArray(value.tasks)) throw new Error('tasks 必须是数组');

  const lessons = value.lessons.map((item, index): Lesson => {
    const label = `第 ${index + 1} 条课程安排`;
    if (!isRecord(item)) throw new Error(`${label}必须是对象`);
    assertExactKeys(item, LESSON_KEYS, label);
    const { date, start, end, kind } = item;
    assertDateString(date, `${label}的 date`);
    if (!isSection(start)) throw new Error(`${label}的 start 必须是 1-12 的整数`);
    if (!isSection(end)) throw new Error(`${label}的 end 必须是 1-12 的整数`);
    if (start > end) throw new Error(`${label}的 start 不能大于 end`);
    if (kind !== 'course' && kind !== 'exam' && kind !== 'lab') throw new Error(`${label}的 kind 无效`);
    const course = fieldString(item.course, label, 'course');
    const title = fieldString(item.title, label, 'title');
    const location = fieldString(item.location, label, 'location');
    return { date, start, end, kind, course, title, location };
  });
  const seenIds = new Set<string>();
  const tasks = value.tasks.map((item, index): Task => {
    const label = `第 ${index + 1} 条任务`;
    if (!isRecord(item)) throw new Error(`${label}必须是对象`);
    assertExactKeys(item, TASK_KEYS, label);
    const { id, kind, deadline } = item;
    if (typeof id !== 'string' || id.trim() === '') throw new Error(`${label}的 id 不能为空`);
    if (seenIds.has(id)) throw new Error(`任务 id 重复：${id}`);
    seenIds.add(id);
    if (!['homework', 'exam', 'lab', 'change', 'other'].includes(kind as string)) throw new Error(`${label}的 kind 无效`);
    const course = fieldString(item.course, label, 'course');
    const title = fieldString(item.title, label, 'title');
    assertDeadline(deadline, `${label}的 deadline`);
    const done = item.done;
    if (typeof done !== 'boolean') throw new Error(`${label}的 done 必须是布尔值`);
    return { id, kind: kind as Task['kind'], course, title, deadline, done };
  });
  return { format: 'csu-companion', version: 1, semester, firstMonday, exportedAt, lessons, tasks, ...(typeof value.studyNotes==='string' && {studyNotes:value.studyNotes}), ...(groups && { groups }) };
}

function parseEnvelope(raw: string | null): StoreEnvelope | null {
  if (raw === null) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('本地存储数据损坏，无法解析'); }
  if (!isRecord(value)) throw new Error('本地存储数据损坏：根结构无效');
  assertExactKeys(value, ['schema', 'active', 'semesters'], '本地存储数据');
  if (value.schema !== 1) throw new Error('本地存储数据损坏：schema 无效');
  if (value.active !== null && typeof value.active !== 'string') throw new Error('本地存储数据损坏：active 无效');
  if (!Array.isArray(value.semesters)) throw new Error('本地存储数据损坏：semesters 无效');

  const seenSemesters = new Set<string>();
  const semesters = value.semesters.map((item, index): StoredEntry => {
    const label = `本地存储第 ${index + 1} 个学期`;
    if (!isRecord(item)) throw new Error(`${label}必须是对象`);
    assertExactKeys(item, ['snapshot', 'done'], label);
    const snapshot = validateSnapshot(item.snapshot);
    if (seenSemesters.has(snapshot.semester)) throw new Error(`本地存储学期重复：${snapshot.semester}`);
    seenSemesters.add(snapshot.semester);
    if (!Array.isArray(item.done)) throw new Error(`${label}的完成状态必须是数组`);
    const taskIds = new Set(snapshot.tasks.map((task) => task.id));
    const seenDoneIds = new Set<string>();
    const done = item.done.map((entry, doneIndex) => {
      const doneLabel = `${label}第 ${doneIndex + 1} 条完成状态`;
      if (!isRecord(entry)) throw new Error(`${doneLabel}必须是对象`);
      assertExactKeys(entry, ['id', 'done'], doneLabel);
      const { id, done: doneValue } = entry;
      if (typeof id !== 'string' || !taskIds.has(id)) throw new Error(`${doneLabel}关联的任务不存在`);
      if (seenDoneIds.has(id)) throw new Error(`${doneLabel}的任务 id 重复`);
      seenDoneIds.add(id);
      if (typeof doneValue !== 'boolean') throw new Error(`${doneLabel}的 done 必须是布尔值`);
      return { id, done: doneValue };
    });
    return { snapshot, done };
  });
  const { active } = value;
  if (active === null) {
    if (semesters.length > 0) throw new Error('本地存储数据损坏：active 不能为空');
    return { schema: 1, active: null, semesters: [] };
  }
  if (!seenSemesters.has(active)) throw new Error('本地存储数据损坏：active 指向的学期不存在');
  return { schema: 1, active, semesters };
}

function getStorage(): Storage {
  let storage: Storage | undefined;
  try { storage = (globalThis as typeof globalThis & { localStorage?: Storage }).localStorage; }
  catch { throw new Error('无法访问本地存储'); }
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') throw new Error('当前环境不支持本地存储');
  return storage;
}
function readEnvelope(): StoreEnvelope | null {
  const storage = getStorage();
  let raw: string | null;
  try { raw = storage.getItem(STORAGE_KEY); } catch { throw new Error('读取本地存储失败，请稍后重试'); }
  return parseEnvelope(raw);
}
function writeEnvelope(envelope: StoreEnvelope): void {
  const storage = getStorage();
  let raw: string;
  try { raw = JSON.stringify(envelope); } catch { throw new Error('保存失败：数据无法序列化'); }
  try { storage.setItem(STORAGE_KEY, raw); } catch { throw new Error('保存失败：本地存储写入失败，请检查存储空间'); }
}

export function parseSnapshot(raw: string): Snapshot {
  if (typeof raw !== 'string') throw new Error('导入内容必须是字符串');
  if (new TextEncoder().encode(raw).length > MAX_INPUT_BYTES) throw new Error('导入内容超过 2MiB 上限');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('导入内容不是有效的 JSON'); }
  return validateSnapshot(value);
}
export function loadSnapshot(): Snapshot | null {
  const envelope = readEnvelope();
  if (!envelope || envelope.active === null) return null;
  const entry = envelope.semesters.find((item) => item.snapshot.semester === envelope.active);
  if (!entry) throw new Error('本地存储数据损坏：活动学期不存在');
  return entry.snapshot;
}
export function isPhoneTask(task: Task) {
  return task.id.startsWith('phone:');
}

function sameTask(a: Task, b: Task) {
  return a.course.trim() === b.course.trim() && a.title.trim() === b.title.trim() && a.deadline === b.deadline;
}

function changePhoneTasks(change: (tasks: Task[]) => Task[]): Snapshot {
  const envelope = readEnvelope();
  const entry = envelope?.semesters.find(item => item.snapshot.semester === envelope.active);
  if (!envelope || !entry) throw new Error('请先导入课表');
  const tasks = change(entry.snapshot.tasks);
  entry.snapshot = validateSnapshot({ ...entry.snapshot, tasks });
  entry.done = entry.done.filter(d => tasks.some(t => t.id === d.id));
  writeEnvelope(envelope);
  return entry.snapshot;
}

export function addPhoneTask(title: string, course: string, deadline: string) {
  if (!title.trim()) throw new Error('请填写待办内容');
  const task: Task = { title:title.trim(), course:course.trim(), deadline, done:false, id:'phone:' + Date.now(), kind:'other' };
  return changePhoneTasks(tasks => {
    if (tasks.some(t => sameTask(t, task))) throw new Error('已存在相同待办');
    return [...tasks, task];
  });
}

export function includeAiTask(task: Task) {
  return changePhoneTasks(tasks => {
    if (tasks.some(t => t.id === task.id || sameTask(t,task))) return tasks;
    return [...tasks, task];
  });
}

export function removePhoneTask(id: string) {
  return changePhoneTasks(tasks => {
    if (!tasks.some(t => isPhoneTask(t) && t.id === id)) throw new Error('仅可删除手动补充的待办');
    return tasks.filter(t => t.id !== id);
  });
}

export function saveSnapshot(next: Snapshot): Snapshot {
  const incoming = validateSnapshot(next);
  if (incoming.tasks.some(isPhoneTask)) throw new Error('导入任务不能使用手机专用编号');
  const envelope = readEnvelope();
  const existing = envelope?.semesters.find((item) => item.snapshot.semester === incoming.semester);
  if (existing && isoUtcMillis(incoming.exportedAt, 'exportedAt') < isoUtcMillis(existing.snapshot.exportedAt, 'exportedAt')) {
    throw new Error('旧快照不能覆盖较新的数据');
  }
  const overrides = new Map<string, boolean>((existing?.done ?? []).map((d): [string, boolean] => [d.id, d.done]));
  const retained = (existing?.snapshot.tasks ?? []).filter(isPhoneTask).filter(local => {
    const matches = incoming.tasks.filter(t => sameTask(t, local));
    if (matches.length !== 1) return true;
    if (overrides.has(local.id)) overrides.set(matches[0].id, local.done);
    return false;
  });
  const done: StoredEntry['done'] = [];
  const tasks = [...incoming.tasks, ...retained].map((task): Task => {
    const overridden = overrides.has(task.id);
    const doneValue = overridden ? overrides.get(task.id)! : task.done;
    if (overridden) done.push({ id: task.id, done: doneValue });
    return { ...task, done: doneValue };
  });
  const snapshot: Snapshot = { ...incoming, tasks };
  const newEntry: StoredEntry = { snapshot, done };
  const semesters = (envelope?.semesters ?? []).map((entry) => (entry.snapshot.semester === incoming.semester ? newEntry : entry));
  if (!semesters.some((entry) => entry.snapshot.semester === incoming.semester)) semesters.push(newEntry);
  writeEnvelope({ schema: 1, active: incoming.semester, semesters });
  return snapshot;
}

export function setDone(id: string, done: boolean): Snapshot {
  if (typeof id !== 'string' || id.trim() === '') throw new Error('任务 id 无效');
  if (typeof done !== 'boolean') throw new Error('完成状态必须是布尔值');
  const envelope = readEnvelope();
  if (!envelope || envelope.active === null) throw new Error('尚无已保存的快照，无法修改完成状态');
  const entryIndex = envelope.semesters.findIndex((item) => item.snapshot.semester === envelope.active);
  if (entryIndex < 0) throw new Error('本地存储数据损坏：活动学期不存在');
  const entry = envelope.semesters[entryIndex];
  const target = entry.snapshot.tasks.find((task) => task.id === id);
  if (!target) throw new Error(`任务不存在：${id}`);
  const overrides = new Map<string, boolean>(entry.done.map((d): [string, boolean] => [d.id, d.done]));
  if (target.done === done && overrides.get(id) === done) return entry.snapshot;
  overrides.set(id, done);
  const tasks = entry.snapshot.tasks.map((task) => ({ ...task, done: task.id === id ? done : task.done }));
  const snapshot: Snapshot = { ...entry.snapshot, tasks };
  const nextDone = tasks.filter((task) => overrides.has(task.id)).map((task) => ({ id: task.id, done: overrides.get(task.id)! }));
  const semesters = envelope.semesters.map((item, index) => (index === entryIndex ? { snapshot, done: nextDone } : item));
  writeEnvelope({ schema: 1, active: envelope.active, semesters });
  return snapshot;
}
