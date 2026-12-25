import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WeChatSetupStep } from '../src/components/WeChatSetupStep';

it('renders the QQ-style real WeChat onboarding step while data loads', () => {
  const html = renderToStaticMarkup(createElement(WeChatSetupStep, {
    token: 'tok', model: 'demo', baseUrl: 'https://model.example.invalid/v1',
    finishing: false, onBack: () => {}, onFinish: () => {},
  }));
  expect(html).toContain('读取本机微信');
  expect(html).toContain('正在检查本机微信');
  expect(html).toContain('跳过微信');
  expect(html).toContain('返回 QQ 群');
});
