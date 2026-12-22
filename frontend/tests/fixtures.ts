export const BASE_START = 1_797_552_000;
export const BASE_END = 1_797_552_060;
export const BASE_EXPORTED_AT = 1_797_827_031;

export function idFor(value: number): string {
  return value.toString(16).padStart(64, '0');
}

export function makeTestPackage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    platform: 'qq',
    accountAlias: 'demo',
    groupAlias: 'SOA',
    start: BASE_START,
    endExclusive: BASE_END,
    exportedAt: BASE_EXPORTED_AT,
    coverage: 'unverified',
    messages: [
      {
        id: idFor(1),
        sentAt: BASE_START,
        text: '第三次实验周四提交📚',
      },
    ],
    ...overrides,
  };
}
