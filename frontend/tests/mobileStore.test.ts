import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPhoneTask, removePhoneTask,
  loadSnapshot,
  parseSnapshot,
  saveSnapshot,
  setDone,
  type Snapshot,
} from '../src/mobile/store';

const MAX_INPUT_BYTES = 2 * 1024 * 1024;

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  failNextSet = false;

  get length(): number {
    return this.data.size;
  }

  clear(): void {
    this.data.clear();
  }

  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.data.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.failNextSet) {
      this.failNextSet = false;
      throw new Error('QuotaExceededError');
    }
    this.data.set(key, value);
  }
}

let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
  vi.stubGlobal('localStorage', storage);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  const base: Snapshot = {
    format: 'csu-companion',
    version: 1,
    semester: '2024-2025-1',
    firstMonday: '2024-09-02',
    exportedAt: '2024-09-01T00:00:00.000Z',
    lessons: [
      {
        date: '2024-09-02',
        start: 1,
        end: 2,
        kind: 'course',
        course: '高数',
        title: '第一讲',
        location: 'A101',
      },
    ],
    tasks: [
      {
        id: 't1',
        kind: 'homework',
        course: '高数',
        title: '作业1',
        deadline: '2024-09-08 23:59',
        done: false,
      },
    ],
  };
  return { ...base, ...overrides };
}

function expectChineseError(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    const err = error as Error;
    expect(err.message).toMatch(/[\u4e00-\u9fff]/);
    return err;
  }
  throw new Error('测试失败：预期抛出错误');
}

describe('parseSnapshot', () => {
  it('接受合法快照及三种截止时间', () => {
    const baseTask = snapshot().tasks[0];
    const deadlines = ['', '2024-09-08', '2024-09-08 23:59', '2024-02-29 00:00'];
    const valid = snapshot({
      tasks: deadlines.map((deadline, index) => ({
        ...baseTask,
        id: `t${index}`,
        deadline,
      })),
    });
    expect(parseSnapshot(JSON.stringify(valid))).toEqual(valid);
  });

  it('拒绝非法 JSON 与非字符串输入', () => {
    for (const raw of ['', '{', 'null', '"x"', '{"a":1}']) {
      expectChineseError(() => parseSnapshot(raw));
    }
    expectChineseError(() => parseSnapshot(123 as unknown as string));
  });

  it('拒绝违反契约的字段、日期、节次、枚举与重复 id', () => {
    const base = snapshot();
    const lesson = base.lessons[0];
    const task = base.tasks[0];
    const missingTasks = { ...snapshot() } as Record<string, unknown>;
    delete missingTasks.tasks;

    const invalidCases: Array<[string, unknown]> = [
      ['根不是对象', []],
      ['format 错误', { ...snapshot(), format: 'bad' }],
      ['version 错误', { ...snapshot(), version: 2 }],
      ['多余顶层字段', { ...snapshot(), extra: 1 }],
      ['缺少顶层字段', missingTasks],
      ['semester 为空', snapshot({ semester: '  ' })],
      ['firstMonday 非闰年日期', snapshot({ firstMonday: '2025-02-29' })],
      ['firstMonday 格式错误', snapshot({ firstMonday: '2024-9-2' })],
      ['firstMonday 月份错误', snapshot({ firstMonday: '2024-13-01' })],
      ['exportedAt 非 UTC Z', snapshot({ exportedAt: '2024-09-01T00:00:00+08:00' })],
      ['exportedAt 非法日期', snapshot({ exportedAt: '2025-02-30T00:00:00.000Z' })],
      ['exportedAt 非法时间', snapshot({ exportedAt: '2024-09-01T24:00:00.000Z' })],
      ['lessons 非数组', { ...snapshot(), lessons: {} }],
      ['lesson 非法日期', snapshot({ lessons: [{ ...lesson, date: '2024-02-30' }] })],
      ['lesson 节次为 0', snapshot({ lessons: [{ ...lesson, start: 0 }] })],
      ['lesson 节次超过 12', snapshot({ lessons: [{ ...lesson, end: 13 }] })],
      ['lesson 节次非整数', snapshot({ lessons: [{ ...lesson, start: 1.5 }] })],
      ['lesson 起止倒置', snapshot({ lessons: [{ ...lesson, start: 4, end: 3 }] })],
      ['lesson kind 非法', snapshot({ lessons: [{ ...lesson, kind: 'other' as 'course' }] })],
      [
        'lesson 多余字段',
        snapshot({ lessons: [{ ...lesson, extra: 1 } as unknown as typeof lesson] }),
      ],
      ['tasks 非数组', { ...snapshot(), tasks: {} }],
      ['task 重复 id', snapshot({ tasks: [task, { ...task }] })],
      ['task 空 id', snapshot({ tasks: [{ ...task, id: '   ' }] })],
      ['task kind 非法', snapshot({ tasks: [{ ...task, kind: 'bad' as 'homework' }] })],
      [
        'task deadline 非法格式',
        snapshot({ tasks: [{ ...task, deadline: '2024-09-08T23:59' }] }),
      ],
      [
        'task deadline 非法日期',
        snapshot({ tasks: [{ ...task, deadline: '2025-02-29' }] }),
      ],
      [
        'task deadline 非法小时',
        snapshot({ tasks: [{ ...task, deadline: '2024-09-08 24:00' }] }),
      ],
      [
        'task deadline 非法分钟',
        snapshot({ tasks: [{ ...task, deadline: '2024-09-08 23:60' }] }),
      ],
      [
        'task done 非布尔',
        snapshot({ tasks: [{ ...task, done: 'no' as unknown as boolean }] }),
      ],
      [
        'task 多余字段',
        snapshot({ tasks: [{ ...task, extra: 1 } as unknown as typeof task] }),
      ],
    ];

    for (const [, value] of invalidCases) {
      expectChineseError(() => parseSnapshot(JSON.stringify(value)));
    }
  });

  it('限制输入大小为 2MiB', () => {
    const ascii = snapshot({
      semester: '2024-2025-1',
      firstMonday: '2024-09-02',
      exportedAt: '2024-09-01T00:00:00.000Z',
      lessons: [
        {
          date: '2024-09-02',
          start: 1,
          end: 2,
          kind: 'course',
          course: 'Math',
          title: 'Lesson',
          location: 'A101',
        },
      ],
      tasks: [
        {
          id: 't1',
          kind: 'homework',
          course: 'Math',
          title: 'HW',
          deadline: '',
          done: false,
        },
      ],
    });
    const base = JSON.stringify(ascii);
    expect(base.length).toBeLessThan(MAX_INPUT_BYTES);

    const exactLimit = base + ' '.repeat(MAX_INPUT_BYTES - base.length);
    expect(parseSnapshot(exactLimit)).toEqual(ascii);

    const tooLarge = expectChineseError(() => parseSnapshot(exactLimit + ' '));
    expect(tooLarge.message).toMatch(/2MiB|超过|过大/);

    const multiByteTooLarge = '汉'.repeat(Math.ceil((MAX_INPUT_BYTES + 1) / 3));
    const multiByteError = expectChineseError(() => parseSnapshot(multiByteTooLarge));
    expect(multiByteError.message).toMatch(/2MiB|超过|过大/);
  });
});

describe('本地持久化', () => {
  it('空存储返回 null 且不写入', () => {
    expect(loadSnapshot()).toBeNull();
    expect(storage.length).toBe(0);
  });

  it('单键保存并完整读回快照', () => {
    const value = snapshot();
    const saved = saveSnapshot(value);
    expect(saved).toEqual(value);
    expect(storage.length).toBe(1);
    expect(storage.key(0)).toBeTruthy();
    expect(loadSnapshot()).toEqual(value);
  });

  it('多学期隔离并通过 active 切换', () => {
    const base = snapshot();
    const lesson = base.lessons[0];
    const task = base.tasks[0];
    const a1 = snapshot({
      semester: '2024-2025-1',
      exportedAt: '2024-09-01T00:00:00.000Z',
      tasks: [{ ...task, id: 'a1' }],
    });
    const b1 = snapshot({
      semester: '2024-2025-2',
      exportedAt: '2025-02-01T00:00:00.000Z',
      lessons: [{ ...lesson, date: '2025-02-17', title: '下学期' }],
      tasks: [{ ...task, id: 'b1' }],
    });
    const a2 = snapshot({
      semester: '2024-2025-1',
      exportedAt: '2024-10-01T00:00:00.000Z',
      lessons: [{ ...lesson, title: '更新讲次' }],
      tasks: [{ ...task, id: 'a2' }],
    });
    const bOld = snapshot({
      semester: '2024-2025-2',
      exportedAt: '2025-01-31T23:59:59.000Z',
      tasks: [{ ...task, id: 'b-old' }],
    });

    saveSnapshot(a1);
    saveSnapshot(b1);
    expect(loadSnapshot()).toEqual(b1);

    saveSnapshot(a2);
    expect(loadSnapshot()).toEqual(a2);

    const err = expectChineseError(() => saveSnapshot(bOld));
    expect(err.message).toMatch(/旧|较新|过期/);
    expect(loadSnapshot()).toEqual(a2);

    saveSnapshot(b1);
    expect(loadSnapshot()).toEqual(b1);
  });

  it('同学期旧包不能覆盖新包且不破坏原数据', () => {
    const newer = snapshot({
      exportedAt: '2024-09-10T00:00:00.000Z',
      tasks: [{ ...snapshot().tasks[0], title: '新作业' }],
    });
    saveSnapshot(newer);
    const key = storage.key(0)!;
    const before = storage.getItem(key);

    const older = snapshot({
      exportedAt: '2024-09-09T23:59:59.999Z',
      tasks: [{ ...snapshot().tasks[0], title: '旧作业' }],
    });
    const err = expectChineseError(() => saveSnapshot(older));
    expect(err.message).toMatch(/旧|较新|过期/);
    expect(loadSnapshot()).toEqual(newer);
    expect(storage.getItem(key)).toBe(before);
  });

  it('同学期替换删除已撤销课程并保留本机完成状态覆盖', () => {
    const base = snapshot();
    const lesson1 = base.lessons[0];
    const lesson2 = { ...lesson1, date: '2024-09-03', title: '第二讲' };
    const task1 = base.tasks[0];
    const task2 = { ...task1, id: 't2', title: '作业2' };

    saveSnapshot(
      snapshot({
        exportedAt: '2024-09-01T00:00:00.000Z',
        lessons: [lesson1, lesson2],
        tasks: [task1, task2],
      }),
    );
    setDone('t1', true);

    const task3 = { ...task1, id: 't3', title: '作业3', done: true };
    const replacement = saveSnapshot(
      snapshot({
        exportedAt: '2024-09-02T00:00:00.000Z',
        lessons: [lesson1],
        tasks: [{ ...task1, done: false }, task3],
      }),
    );

    expect(replacement.lessons).toEqual([lesson1]);
    expect(replacement.tasks.map((task) => task.id)).toEqual(['t1', 't3']);
    expect(replacement.tasks.find((task) => task.id === 't1')!.done).toBe(true);
    expect(replacement.tasks.find((task) => task.id === 't3')!.done).toBe(true);
    expect(loadSnapshot()).toEqual(replacement);

    setDone('t3', false);
    const third = saveSnapshot(
      snapshot({
        exportedAt: '2024-09-03T00:00:00.000Z',
        lessons: [lesson1],
        tasks: [{ ...task1, done: false }, { ...task3, done: true }],
      }),
    );
    expect(third.tasks.find((task) => task.id === 't1')!.done).toBe(true);
    expect(third.tasks.find((task) => task.id === 't3')!.done).toBe(false);
    expect(loadSnapshot()).toEqual(third);
  });

  it('重复导入同一快照保持幂等', () => {
    const value = snapshot();
    const first = saveSnapshot(value);
    const key = storage.key(0)!;
    const firstRaw = storage.getItem(key);

    const second = saveSnapshot(value);
    expect(second).toEqual(first);
    expect(storage.getItem(key)).toBe(firstRaw);

    setDone('t1', true);
    const third = saveSnapshot(value);
    expect(third.tasks[0].done).toBe(true);
    const thirdRaw = storage.getItem(key);

    const fourth = saveSnapshot(value);
    expect(fourth).toEqual(third);
    expect(storage.getItem(key)).toBe(thirdRaw);
  });

  it('saveSnapshot 在运行时拒绝非法输入且不写入', () => {
    const valid = snapshot();
    saveSnapshot(valid);
    const key = storage.key(0)!;
    const before = storage.getItem(key);
    const task = valid.tasks[0];

    const duplicate = snapshot({
      exportedAt: '2024-09-02T00:00:00.000Z',
      tasks: [task, { ...task }],
    });
    expectChineseError(() => saveSnapshot(duplicate));

    const extra = {
      ...snapshot({ exportedAt: '2024-09-02T00:00:00.000Z' }),
      extra: true,
    } as unknown as Snapshot;
    expectChineseError(() => saveSnapshot(extra));

    expect(loadSnapshot()).toEqual(valid);
    expect(storage.getItem(key)).toBe(before);
  });
});

describe('setDone', () => {
  it('仅更新活动学期的目标任务并持久化', () => {
    const base = snapshot();
    const task = base.tasks[0];
    const semA = snapshot({
      semester: '2024-2025-1',
      exportedAt: '2024-09-01T00:00:00.000Z',
      tasks: [{ ...task, id: 'same', done: false }],
    });
    const semB = snapshot({
      semester: '2024-2025-2',
      exportedAt: '2025-02-01T00:00:00.000Z',
      tasks: [{ ...task, id: 'same', done: false }],
    });

    saveSnapshot(semA);
    saveSnapshot(semB);
    const updated = setDone('same', true);
    expect(updated.semester).toBe('2024-2025-2');
    expect(updated.tasks[0].done).toBe(true);
    expect(loadSnapshot()).toEqual(updated);

    saveSnapshot(semA);
    expect(loadSnapshot()!.tasks[0].done).toBe(false);
  });

  it('无快照、未知 id、非法 done 均给出中文错误且不改数据', () => {
    expectChineseError(() => setDone('t1', true));

    const value = snapshot();
    saveSnapshot(value);
    const key = storage.key(0)!;
    const before = storage.getItem(key);

    expectChineseError(() => setDone('missing', true));
    expectChineseError(() => setDone('t1', 'yes' as unknown as boolean));
    expectChineseError(() => setDone('', true));

    expect(loadSnapshot()).toEqual(value);
    expect(storage.getItem(key)).toBe(before);
  });
});

describe('异常处理', () => {
  it('写入失败时提示清楚且保留原数据', () => {
    const value = snapshot();
    saveSnapshot(value);
    const key = storage.key(0)!;
    const before = storage.getItem(key);

    storage.failNextSet = true;
    const doneError = expectChineseError(() => setDone('t1', true));
    expect(doneError.message).toMatch(/保存失败|写入失败/);
    expect(loadSnapshot()).toEqual(value);
    expect(storage.getItem(key)).toBe(before);

    const newer = snapshot({ exportedAt: '2024-09-02T00:00:00.000Z' });
    storage.failNextSet = true;
    const saveError = expectChineseError(() => saveSnapshot(newer));
    expect(saveError.message).toMatch(/保存失败|写入失败/);
    expect(loadSnapshot()).toEqual(value);
    expect(storage.getItem(key)).toBe(before);
  });

  it('本地数据损坏时抛出中文错误且不覆盖原数据', () => {
    saveSnapshot(snapshot());
    const key = storage.key(0)!;
    storage.setItem(key, '{"schema":1}');
    const corrupt = storage.getItem(key)!;

    expectChineseError(() => loadSnapshot());
    expectChineseError(() =>
      saveSnapshot(snapshot({ exportedAt: '2024-09-02T00:00:00.000Z' })),
    );
    expect(storage.getItem(key)).toBe(corrupt);
  });

  it('本地存储不可用时给出中文错误', () => {
    vi.stubGlobal('localStorage', undefined);
    expectChineseError(() => loadSnapshot());
    expectChineseError(() => saveSnapshot(snapshot()));
  });
});

describe('手机单向补偿', () => {
  it('分学期保留手动补充，电脑补齐相同任务后继承完成状态', () => {
    const initial = snapshot({tasks:[]});
    saveSnapshot(initial);
    const [manual] = addPhoneTask('作业1','高数','2024-09-08 23:59').tasks;
    setDone(manual.id, true);
    expect(saveSnapshot(snapshot({semester:'other',tasks:[]})).tasks).toEqual([]);
    expect(saveSnapshot(initial).tasks[0]).toMatchObject({done:true,id:manual.id});
    expect(saveSnapshot(snapshot()).tasks).toEqual([{...snapshot().tasks[0],done:true}]);
    expect(saveSnapshot(snapshot()).tasks).toHaveLength(1);
    expect(saveSnapshot(snapshot()).tasks[0].done).toBe(true);
  });
  it('不同截止时间保留两项，拒绝重复、空内容、非法日期和删除电脑任务', () => {
    saveSnapshot(snapshot());
    expect(() => addPhoneTask('  ','','')).toThrow();
    expect(() => addPhoneTask('作业1','高数','2026-02-30')).toThrow();
    expect(() => addPhoneTask('作业1','高数','2024-09-08 23:59')).toThrow();
    addPhoneTask('作业1','高数','2024-09-10');
    const result = saveSnapshot(snapshot());
    expect(result.tasks).toHaveLength(2);
    expect(() => removePhoneTask('t1')).toThrow();
    expect(removePhoneTask(result.tasks[1].id).tasks).toEqual(snapshot().tasks);
  });
});
