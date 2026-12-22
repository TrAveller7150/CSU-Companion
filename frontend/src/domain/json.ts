/**
 * 严格 JSON 解析器，行为对齐 Python domain.parse_package_json：
 * 拒绝重复字段、NaN / Infinity 与非有限数值；可选把数字保留为带词法信息的标记，
 * 以便协议校验拒绝 1.0、1e0 这类非整数写法（Python 会解析为 float）。
 */

export class JsonSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JsonSyntaxError';
  }
}

export interface TaggedJsonNumber {
  readonly kind: 'json-number';
  readonly raw: string;
  readonly value: number;
  readonly integerSyntax: boolean;
}

export function isTaggedJsonNumber(value: unknown): value is TaggedJsonNumber {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<TaggedJsonNumber>;
  if (candidate.kind !== 'json-number' || typeof candidate.raw !== 'string') return false;
  return typeof candidate.value === 'number' && typeof candidate.integerSyntax === 'boolean';
}

const MAX_DEPTH = 128;

class StrictJsonParser {
  private pos = 0;

  constructor(
    private readonly text: string,
    private readonly tagNumbers: boolean,
  ) {}

  parse(): unknown {
    if (typeof this.text !== 'string') {
      throw new JsonSyntaxError('JSON 内容必须是文本');
    }
    if (this.text.charCodeAt(0) === 0xfeff) {
      this.pos = 1;
    }
    this.skipWhitespace();
    if (this.pos >= this.text.length) {
      this.fail('内容为空');
    }
    const value = this.parseValue(0);
    this.skipWhitespace();
    if (this.pos < this.text.length) {
      this.fail('数据末尾存在多余内容');
    }
    return value;
  }

  private fail(message: string): never {
    let line = 1;
    let column = 1;
    for (let index = 0; index < this.pos && index < this.text.length; index += 1) {
      if (this.text[index] === '\n') {
        line += 1;
        column = 1;
      } else {
        column += 1;
      }
    }
    throw new JsonSyntaxError(`JSON 语法错误（第 ${line} 行第 ${column} 列）：${message}`);
  }

  private rejectNonFinite(token: string): never {
    throw new JsonSyntaxError(`JSON 不允许非有限数值：${token}`);
  }

  private skipWhitespace(): void {
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        this.pos += 1;
      } else {
        break;
      }
    }
  }

  private isDigit(ch: string | undefined): boolean {
    return ch !== undefined && ch >= '0' && ch <= '9';
  }

  private parseValue(depth: number): unknown {
    if (depth > MAX_DEPTH) {
      this.fail('嵌套层级过深');
    }
    this.skipWhitespace();
    if (this.pos >= this.text.length) {
      this.fail('内容不完整');
    }
    const ch = this.text[this.pos];
    if (ch === '{') return this.parseObject(depth);
    if (ch === '[') return this.parseArray(depth);
    if (ch === '"') return this.parseString();
    if (ch === '-' || this.isDigit(ch)) {
      if (this.text.startsWith('-Infinity', this.pos)) {
        this.rejectNonFinite('-Infinity');
      }
      return this.parseNumber();
    }
    if (this.text.startsWith('NaN', this.pos)) {
      this.rejectNonFinite('NaN');
    }
    if (this.text.startsWith('Infinity', this.pos)) {
      this.rejectNonFinite('Infinity');
    }
    if (this.text.startsWith('true', this.pos)) {
      this.pos += 4;
      return true;
    }
    if (this.text.startsWith('false', this.pos)) {
      this.pos += 5;
      return false;
    }
    if (this.text.startsWith('null', this.pos)) {
      this.pos += 4;
      return null;
    }
    this.fail(`意外的字符“${ch}”`);
  }

  private parseObject(depth: number): Record<string, unknown> {
    this.pos += 1;
    this.skipWhitespace();
    const object: Record<string, unknown> = {};
    if (this.text[this.pos] === '}') {
      this.pos += 1;
      return object;
    }
    for (;;) {
      this.skipWhitespace();
      if (this.pos >= this.text.length) {
        this.fail('对象未闭合');
      }
      if (this.text[this.pos] !== '"') {
        this.fail('对象的键必须是字符串');
      }
      const key = this.parseString();
      if (Object.prototype.hasOwnProperty.call(object, key)) {
        throw new JsonSyntaxError(`JSON 对象包含重复字段：${key}`);
      }
      this.skipWhitespace();
      if (this.text[this.pos] !== ':') {
        this.fail('键后缺少冒号');
      }
      this.pos += 1;
      this.skipWhitespace();
      const value = this.parseValue(depth + 1);
      Object.defineProperty(object, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      this.skipWhitespace();
      const next = this.text[this.pos];
      if (next === '}') {
        this.pos += 1;
        return object;
      }
      if (next !== ',') {
        this.fail('对象成员之间缺少逗号');
      }
      this.pos += 1;
      this.skipWhitespace();
      if (this.text[this.pos] === '}') {
        this.fail('对象末尾存在多余逗号');
      }
    }
  }

  private parseArray(depth: number): unknown[] {
    this.pos += 1;
    this.skipWhitespace();
    const items: unknown[] = [];
    if (this.text[this.pos] === ']') {
      this.pos += 1;
      return items;
    }
    for (;;) {
      items.push(this.parseValue(depth + 1));
      this.skipWhitespace();
      const next = this.text[this.pos];
      if (next === ']') {
        this.pos += 1;
        return items;
      }
      if (next !== ',') {
        this.fail('数组元素之间缺少逗号');
      }
      this.pos += 1;
      this.skipWhitespace();
      if (this.text[this.pos] === ']') {
        this.fail('数组末尾存在多余逗号');
      }
    }
  }

  private parseString(): string {
    this.pos += 1;
    let result = '';
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      this.pos += 1;
      if (ch === '"') {
        return result;
      }
      if (ch === '\\') {
        if (this.pos >= this.text.length) {
          this.fail('转义序列不完整');
        }
        const escape = this.text[this.pos];
        this.pos += 1;
        switch (escape) {
          case '"':
            result += '"';
            break;
          case '\\':
            result += '\\';
            break;
          case '/':
            result += '/';
            break;
          case 'b':
            result += '\b';
            break;
          case 'f':
            result += '\f';
            break;
          case 'n':
            result += '\n';
            break;
          case 'r':
            result += '\r';
            break;
          case 't':
            result += '\t';
            break;
          case 'u': {
            const hex = this.text.slice(this.pos, this.pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              this.fail('\\u 转义需要 4 位十六进制数字');
            }
            result += String.fromCharCode(parseInt(hex, 16));
            this.pos += 4;
            break;
          }
          default:
            this.fail('字符串包含无效的转义序列');
        }
      } else if (ch.charCodeAt(0) < 0x20) {
        this.fail('字符串包含未转义的控制字符');
      } else {
        result += ch;
      }
    }
    this.fail('字符串未闭合');
  }

  private parseNumber(): unknown {
    const start = this.pos;
    if (this.text[this.pos] === '-') {
      this.pos += 1;
    }
    if (this.pos >= this.text.length) {
      this.fail('数字不完整');
    }
    const first = this.text[this.pos];
    if (first === '0') {
      this.pos += 1;
      if (this.isDigit(this.text[this.pos])) {
        this.fail('数字不能有前导零');
      }
    } else if (first >= '1' && first <= '9') {
      this.pos += 1;
      while (this.isDigit(this.text[this.pos])) {
        this.pos += 1;
      }
    } else {
      this.fail('无效的数字');
    }
    let integerSyntax = true;
    if (this.text[this.pos] === '.') {
      integerSyntax = false;
      this.pos += 1;
      if (!this.isDigit(this.text[this.pos])) {
        this.fail('小数点后至少需要一位数字');
      }
      while (this.isDigit(this.text[this.pos])) {
        this.pos += 1;
      }
    }
    if (this.text[this.pos] === 'e' || this.text[this.pos] === 'E') {
      integerSyntax = false;
      this.pos += 1;
      if (this.text[this.pos] === '+' || this.text[this.pos] === '-') {
        this.pos += 1;
      }
      if (!this.isDigit(this.text[this.pos])) {
        this.fail('指数部分至少需要一位数字');
      }
      while (this.isDigit(this.text[this.pos])) {
        this.pos += 1;
      }
    }
    const raw = this.text.slice(start, this.pos);
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      this.rejectNonFinite(raw);
    }
    if (!this.tagNumbers) {
      return value;
    }
    const tagged: TaggedJsonNumber = {
      kind: 'json-number',
      raw,
      value,
      integerSyntax,
    };
    return tagged;
  }
}

/** 解析为普通 JS 值；仍拒绝重复字段、尾逗号与非有限数值。 */
export function parseJsonStrict(text: string): unknown {
  return new StrictJsonParser(text, false).parse();
}

/** 解析为带数字词法标记的树，供 QQ v1 协议严格校验使用。 */
export function parseJsonStrictTagged(text: string): unknown {
  return new StrictJsonParser(text, true).parse();
}
