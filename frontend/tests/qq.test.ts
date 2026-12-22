import { describe, expect, it } from 'vitest';
import {
  JsonSyntaxError,
  parseJsonStrict,
  parseJsonStrictTagged,
} from '../src/domain/json';
import {
  parseQqPackageText,
  QqValidationError,
  validateQqPackage,
} from '../src/domain/qq';
import { BASE_START, idFor, makeTestPackage } from './fixtures';

function expectValidationError(action: () => unknown, pattern: RegExp): void {
  expect(action).toThrowError(QqValidationError);
  expect(action).toThrowError(pattern);
}

describe('严格 JSON 解析', () => {
  it('解析普通 JSON 并保留合法转义', () => {
    expect(parseJsonStrict('{"a":1,"b":[true,null,"x\\n\\u4e2d"]}')).toEqual({
      a: 1,
      b: [true, null, 'x\n中'],
    });
  });

  it('拒绝重复字段（含嵌套字段）', () => {
    expect(() => parseJsonStrict('{"a":1,"a":2}')).toThrowError(JsonSyntaxError);
    expect(() => parseJsonStrict('{"a":1,"a":2}')).toThrowError(/重复字段：a/);
    expect(() => parseJsonStrict('{"outer":{"x":1,"x":2}}')).toThrowError(/重复字段：x/);
  });

  it('拒绝 NaN、Infinity、-Infinity 与溢出数值', () => {
    expect(() => parseJsonStrict('NaN')).toThrowError(/不允许非有限数值：NaN/);
    expect(() => parseJsonStrict('Infinity')).toThrowError(/不允许非有限数值：Infinity/);
    expect(() => parseJsonStrict('-Infinity')).toThrowError(/不允许非有限数值：-Infinity/);
    expect(() => parseJsonStrict('{"n":1e999}')).toThrowError(/不允许非有限数值/);
  });

  it('拒绝语法错误、尾逗号与多余内容', () => {
    expect(() => parseJsonStrict('')).toThrowError(/JSON 语法错误/);
    expect(() => parseJsonStrict('{"a":1,}')).toThrowError(/多余逗号/);
    expect(() => parseJsonStrict('[1,2,]')).toThrowError(/多余逗号/);
    expect(() => parseJsonStrict('{"a":1} x')).toThrowError(/多余内容/);
    expect(() => parseJsonStrict('{"a":01}')).toThrowError(/前导零/);
    expect(() => parseJsonStrict('{"a":"\\q"}')).toThrowError(/转义/);
    expect(() => parseJsonStrict('{"a":"unterminated}')).toThrowError(/语法错误/);
  });

  it('可把数字保留为带词法信息的标记', () => {
    const tagged = parseJsonStrictTagged('{"a":1,"b":1.0,"c":1e2}') as Record<
      string,
      { integerSyntax: boolean; raw: string; value: number }
    >;
    expect(tagged.a.integerSyntax).toBe(true);
    expect(tagged.b.integerSyntax).toBe(false);
    expect(tagged.c.integerSyntax).toBe(false);
    expect(tagged.c.raw).toBe('1e2');
  });

  it('接受前导 BOM，与读取 UTF-8-SIG 文件一致', () => {
    const raw = `\uFEFF${JSON.stringify(makeTestPackage())}`;
    expect(parseQqPackageText(raw).groupAlias).toBe('SOA');
  });
});

describe('QQ v1 协议校验', () => {
  it('接受合法导出包并返回规范化对象', () => {
    const input = makeTestPackage();
    const result = validateQqPackage(input);
    expect(result).toEqual(input);
    expect(result).not.toBe(input);
    expect(result.messages[0]).not.toBe((input.messages as unknown[])[0]);
  });

  it('允许 messages 为空数组', () => {
    expect(validateQqPackage(makeTestPackage({ messages: [] })).messages).toEqual([]);
  });

  it('拒绝非对象顶层与字段缺失/多余', () => {
    expectValidationError(() => validateQqPackage([]), /顶层必须是 JSON 对象/);
    expectValidationError(() => validateQqPackage(null), /顶层必须是 JSON 对象/);

    const missing = makeTestPackage();
    delete missing.coverage;
    expectValidationError(() => validateQqPackage(missing), /缺少字段：coverage/);

    const extra = makeTestPackage({ extra: true });
    expectValidationError(() => validateQqPackage(extra), /未知字段：extra/);

    const multiple = makeTestPackage({ zzz: 1, aaa: 2 });
    expectValidationError(() => validateQqPackage(multiple), /未知字段：aaa, zzz/);
  });

  it('严格限制 version、platform 与 coverage', () => {
    expectValidationError(() => validateQqPackage(makeTestPackage({ version: 2 })), /version=1/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ version: '1' })), /version 必须是整数/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ version: 1.5 })), /version 必须是整数/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ version: true })), /version 必须是整数/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ platform: 'wechat' })), /platform=qq/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ platform: 'QQ' })), /platform=qq/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ coverage: 'verified' })), /coverage=unverified/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ coverage: true })), /coverage=unverified/);
  });

  it('拒绝经 JSON 文本传入的非整数写法 1.0 / 1e0', () => {
    const decimal = JSON.stringify(makeTestPackage()).replace('"version":1', '"version":1.0');
    expectValidationError(() => parseQqPackageText(decimal), /version 必须是整数/);
    const exponent = JSON.stringify(makeTestPackage()).replace('"version":1', '"version":1e0');
    expectValidationError(() => parseQqPackageText(exponent), /version 必须是整数/);
    const sentAt = JSON.stringify(makeTestPackage()).replace(
      `"sentAt":${BASE_START}`,
      `"sentAt":1.797552e9`,
    );
    expectValidationError(() => parseQqPackageText(sentAt), /sentAt 必须是整数/);
  });

  it('校验别名非空且无首尾空白', () => {
    expectValidationError(() => validateQqPackage(makeTestPackage({ accountAlias: '' })), /accountAlias 必须是非空文本/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ accountAlias: '   ' })), /accountAlias 必须是非空文本/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ accountAlias: ' demo' })), /accountAlias 不能包含首尾空白/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ groupAlias: 'SOA ' })), /groupAlias 不能包含首尾空白/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ groupAlias: 7 })), /groupAlias 必须是非空文本/);
  });

  it('校验时间戳类型、上限与范围', () => {
    expectValidationError(() => validateQqPackage(makeTestPackage({ start: 0 })), /start 必须是正的 Unix 秒时间戳/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ start: 10_000_000_000 })), /start 必须是正的 Unix 秒时间戳/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ start: 1.5 })), /start 必须是整数/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ endExclusive: BASE_START })), /endExclusive 必须大于 start/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ endExclusive: 10_000_000_000 })), /endExclusive 必须大于 start/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ exportedAt: 0 })), /exportedAt 必须是正的 Unix 秒时间戳/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ exportedAt: '1' })), /exportedAt 必须是整数/);
  });

  it('校验 messages 数组与消息字段', () => {
    expectValidationError(() => validateQqPackage(makeTestPackage({ messages: {} })), /messages 必须是数组/);
    expectValidationError(() => validateQqPackage(makeTestPackage({ messages: ['x'] })), /messages\[0\] 必须是对象/);

    const missing = makeTestPackage({
      messages: [{ id: idFor(1), sentAt: BASE_START }],
    });
    expectValidationError(() => validateQqPackage(missing), /messages\[0\] 缺少字段：text/);

    const extra = makeTestPackage({
      messages: [{ id: idFor(1), sentAt: BASE_START, text: '实验', extra: true }],
    });
    expectValidationError(() => validateQqPackage(extra), /messages\[0\] 包含未知字段：extra/);
  });

  it('校验消息标识为 64 位小写十六进制且包内不重复', () => {
    const uppercase = makeTestPackage({
      messages: [{ id: 'A'.repeat(64), sentAt: BASE_START, text: '实验' }],
    });
    expectValidationError(() => validateQqPackage(uppercase), /64 位小写十六进制/);

    const shortId = makeTestPackage({
      messages: [{ id: 'abc', sentAt: BASE_START, text: '实验' }],
    });
    expectValidationError(() => validateQqPackage(shortId), /64 位小写十六进制/);

    const duplicate = makeTestPackage({
      messages: [
        { id: idFor(1), sentAt: BASE_START, text: '实验' },
        { id: idFor(1), sentAt: BASE_START + 1, text: '实验二' },
      ],
    });
    expectValidationError(() => validateQqPackage(duplicate), /同一导入包内重复/);
  });

  it('校验 sentAt 位于 [start, endExclusive) 且 text 非空、无 NUL', () => {
    const before = makeTestPackage({
      messages: [{ id: idFor(1), sentAt: BASE_START - 1, text: '实验' }],
    });
    expectValidationError(() => validateQqPackage(before), /sentAt 超出导入包时间范围/);

    const atEnd = makeTestPackage({
      messages: [{ id: idFor(1), sentAt: 1_797_552_060, text: '实验' }],
    });
    validateQqPackage(makeTestPackage({ messages: [] }));
    expectValidationError(() => validateQqPackage(atEnd), /sentAt 超出导入包时间范围/);

    const emptyText = makeTestPackage({
      messages: [{ id: idFor(1), sentAt: BASE_START, text: '   ' }],
    });
    expectValidationError(() => validateQqPackage(emptyText), /text 必须是非空文本/);

    const nulText = makeTestPackage({
      messages: [{ id: idFor(1), sentAt: BASE_START, text: '实验\u0000报告' }],
    });
    expectValidationError(() => validateQqPackage(nulText), /不能包含 NUL 字符/);

    const emptyId = makeTestPackage({
      messages: [{ id: '', sentAt: BASE_START, text: '实验' }],
    });
    expectValidationError(() => validateQqPackage(emptyId), /64 位小写十六进制/);
  });

  it('把 JSON 语法与协议错误统一为 QqValidationError', () => {
    expectValidationError(() => parseQqPackageText('{"version":1,"version":1}'), /重复字段：version/);
    expectValidationError(() => parseQqPackageText('{"version":NaN}'), /不允许非有限数值：NaN/);
    expectValidationError(() => parseQqPackageText('not json'), /JSON 语法错误/);
  });
});
