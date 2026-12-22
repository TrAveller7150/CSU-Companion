/** QQ v1 导出包严格校验，规则对照 csu_companion/domain.py。 */

import { isTaggedJsonNumber, JsonSyntaxError, parseJsonStrictTagged } from './json';
import type { QqMessage, QqPackage } from './types';

export class QqValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QqValidationError';
  }
}

const PACKAGE_KEYS = [
  'version',
  'platform',
  'accountAlias',
  'groupAlias',
  'start',
  'endExclusive',
  'exportedAt',
  'coverage',
  'messages',
] as const;
const PACKAGE_KEY_SET = new Set<string>(PACKAGE_KEYS);
const MESSAGE_KEYS = ['id', 'sentAt', 'text'] as const;
const MESSAGE_KEY_SET = new Set<string>(MESSAGE_KEYS);
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_EPOCH = 10_000_000_000;

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !isTaggedJsonNumber(value)
  );
}

function requireInt(value: unknown, label: string): number {
  if (isTaggedJsonNumber(value)) {
    if (!value.integerSyntax) {
      throw new QqValidationError(`${label} 必须是整数`);
    }
    return value.value;
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new QqValidationError(`${label} 必须是整数`);
  }
  return value;
}

function requireAlias(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new QqValidationError(`${label} 必须是非空文本`);
  }
  if (value !== value.trim()) {
    throw new QqValidationError(`${label} 不能包含首尾空白`);
  }
  return value;
}

/** 严格校验 QQ v1 导入包，返回规范化后的新对象。 */
export function validateQqPackage(input: unknown): QqPackage {
  if (!isRecord(input)) {
    throw new QqValidationError('导入包顶层必须是 JSON 对象');
  }

  const keys = Object.keys(input);
  const missing = PACKAGE_KEYS.filter((key) => !hasOwn(input, key)).sort();
  const extra = keys.filter((key) => !PACKAGE_KEY_SET.has(key)).sort();
  if (missing.length > 0) {
    throw new QqValidationError(`导入包缺少字段：${missing.join(', ')}`);
  }
  if (extra.length > 0) {
    throw new QqValidationError(`导入包包含未知字段：${extra.join(', ')}`);
  }

  const version = requireInt(input.version, 'version');
  if (version !== 1) {
    throw new QqValidationError('仅支持 version=1 的导出包');
  }

  const platform = input.platform;
  if (typeof platform !== 'string' || platform !== 'qq') {
    throw new QqValidationError('仅支持 platform=qq');
  }

  const coverage = input.coverage;
  if (coverage !== 'unverified') {
    throw new QqValidationError('仅接受 coverage=unverified 的导出包');
  }

  const accountAlias = requireAlias(input.accountAlias, 'accountAlias');
  const groupAlias = requireAlias(input.groupAlias, 'groupAlias');

  const start = requireInt(input.start, 'start');
  const endExclusive = requireInt(input.endExclusive, 'endExclusive');
  const exportedAt = requireInt(input.exportedAt, 'exportedAt');
  if (!(0 < start && start < MAX_EPOCH)) {
    throw new QqValidationError('start 必须是正的 Unix 秒时间戳');
  }
  if (!(start < endExclusive && endExclusive < MAX_EPOCH)) {
    throw new QqValidationError('endExclusive 必须大于 start 且在有效时间范围内');
  }
  if (!(0 < exportedAt && exportedAt < MAX_EPOCH)) {
    throw new QqValidationError('exportedAt 必须是正的 Unix 秒时间戳');
  }

  const rawMessages = input.messages;
  if (!Array.isArray(rawMessages)) {
    throw new QqValidationError('messages 必须是数组');
  }

  const messages: QqMessage[] = [];
  const seenIds = new Set<string>();
  for (let index = 0; index < rawMessages.length; index += 1) {
    const item: unknown = rawMessages[index];
    const where = `messages[${index}]`;
    if (!isRecord(item)) {
      throw new QqValidationError(`${where} 必须是对象`);
    }
    const itemKeys = Object.keys(item);
    const itemMissing = MESSAGE_KEYS.filter((key) => !hasOwn(item, key)).sort();
    const itemExtra = itemKeys.filter((key) => !MESSAGE_KEY_SET.has(key)).sort();
    if (itemMissing.length > 0) {
      throw new QqValidationError(`${where} 缺少字段：${itemMissing.join(', ')}`);
    }
    if (itemExtra.length > 0) {
      throw new QqValidationError(`${where} 包含未知字段：${itemExtra.join(', ')}`);
    }

    const messageId = item.id;
    if (typeof messageId !== 'string' || !HEX64.test(messageId)) {
      throw new QqValidationError(`${where}.id 必须是 64 位小写十六进制 SHA-256`);
    }
    if (seenIds.has(messageId)) {
      throw new QqValidationError(`${where}.id 在同一导入包内重复`);
    }
    seenIds.add(messageId);

    const sentAt = requireInt(item.sentAt, `${where}.sentAt`);
    if (!(start <= sentAt && sentAt < endExclusive)) {
      throw new QqValidationError(`${where}.sentAt 超出导入包时间范围`);
    }

    const text = item.text;
    if (typeof text !== 'string' || !text.trim()) {
      throw new QqValidationError(`${where}.text 必须是非空文本`);
    }
    if (text.includes('\u0000')) {
      throw new QqValidationError(`${where}.text 不能包含 NUL 字符`);
    }

    messages.push({ id: messageId, sentAt, text });
  }

  return {
    version: 1,
    platform: 'qq',
    accountAlias,
    groupAlias,
    start,
    endExclusive,
    exportedAt,
    coverage: 'unverified',
    messages,
  };
}

/** 解析文本并严格校验；BOM 处理与 Python load_package_file 一致。 */
export function parseQqPackageText(text: string): QqPackage {
  let parsed: unknown;
  try {
    parsed = parseJsonStrictTagged(text);
  } catch (error) {
    if (error instanceof JsonSyntaxError) {
      throw new QqValidationError(error.message);
    }
    throw error;
  }
  return validateQqPackage(parsed);
}
