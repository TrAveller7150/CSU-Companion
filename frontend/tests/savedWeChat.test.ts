import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { SavedWeChat } from '../src/components/SavedWeChat';

it('shows saved counts offline and disables submission without a selected group', () => {
  const group = { id: 'local', name: '测试群', messageCount: 7, projectableCount: 3, lastSyncAt: null };
  const render = (selected: string[]) => renderToStaticMarkup(createElement(SavedWeChat, {
    groups: [group], selected, busy: false, toggle: () => {}, analyze: () => {},
  }));
  expect(render([])).toContain('7 条记录 · 3 条文字/公告/OCR 可分析');
  expect(render([])).toMatch(/<button[^>]* disabled=/);
  expect(render(['local'])).not.toMatch(/<button[^>]* disabled=/);
  expect(render(['local'])).not.toContain('1970');
});
