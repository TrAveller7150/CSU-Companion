import { useState } from 'react';
import { postAcademic } from './AcademicPanel';

const local = 'http://127.0.0.1:18081/v1';
const deepseek = 'https://api.deepseek.com';
const field = 'focus-ring mt-1 block w-full rounded-lg border border-line bg-white px-3 py-2 text-ink';

export function ModelSettings({ token, status, onSaved }: {
  token: string;
  status: {baseUrl: string; model: string; hasKey: boolean; running: boolean};
  onSaved: () => void;
}) {
  const [provider, setProvider] = useState(status.baseUrl === local || !status.baseUrl ? 'local' : status.baseUrl === deepseek ? 'deepseek' : 'custom');
  const [baseUrl, setUrl] = useState(status.baseUrl || local);
  const [model, setModel] = useState(status.model || 'qwen');
  const [apiKey, setKey] = useState('');
  const [consent, setConsent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const reuse = status.hasKey && baseUrl === status.baseUrl;

  function changeUrl(value: string) {
    setUrl(value);
    setKey('');
    setConsent(false);
    setError('');
  }

  return <form className="space-y-4 text-ink-soft" onSubmit={async e => {
    e.preventDefault();
    setSaving(true);
    const response = await postAcademic(token, 'configure', { baseUrl, model, apiKey, consent });
    setSaving(false);
    if (response.ok) onSaved();
    else setError(response.error);
  }}>
    <label className="block">模型来源
      <select className={field} value={provider} onChange={e => {
        const value = e.target.value;
        setProvider(value);
        changeUrl(value === 'local' ? local : value === 'deepseek' ? deepseek : '');
        setModel(value === 'local' ? 'qwen' : '');
      }}>
        <option value="local">本地模型 · 无需 API Key</option>
        <option value="deepseek">DeepSeek</option>
        <option value="custom">自定义兼容接口</option>
      </select>
    </label>
    {provider === 'local' ? <p className="rounded-lg bg-canvas p-3 text-xs leading-5">消息在本机处理。选择 DeepSeek 或自定义接口可填写 API Key。切回本地并保存会清除已保存的密钥。</p> : <>
      {provider === 'custom' && <label className="block">API 地址<input className={field} type="url" required value={baseUrl} placeholder="https://…/v1" onChange={e => changeUrl(e.target.value)} /></label>}
      <label className="block">模型名称<input className={field} required placeholder="填写模型服务商提供的模型名称" value={model} onChange={e => setModel(e.target.value)} /></label>
      <label className="block">API Key<input className={field} type="password" autoComplete="new-password" required={!reuse} value={apiKey} placeholder={reuse ? '已加密保存，留空沿用' : '输入 API Key'} onChange={e => setKey(e.target.value)} /></label>
      <p className="text-xs text-muted">密钥由当前 Windows 账户加密保存。</p>
      <label className="flex items-start gap-2 rounded-lg bg-warn-soft p-3 text-xs leading-5 text-warn">
        <input type="checkbox" required className="mt-1 shrink-0" checked={consent} onChange={e => setConsent(e.target.checked)} />
        <span className="break-all">允许同步后、手动和每日提取时，将所有已同步群中尚未处理的消息正文与发送时间，以及按需选取的专业班级、课程、任务摘要与报告分工发送到 {baseUrl || '所填地址'}，包括首次导入的历史消息。可能产生费用。</span>
      </label>
    </>}
    <p className="text-xs leading-5 text-muted">每天北京时间 20:00 分析已同步记录。请保持启动器运行，错过后下次启动补跑。备份文件仅参与手动提取。</p>
    {error && <p role="alert" className="text-danger">{error}</p>}
    <button className="primary-button rounded-lg px-4 py-2 text-white disabled:opacity-50" disabled={saving || status.running}>{status.running ? '提取完成后可保存' : saving ? '正在保存…' : '保存设置'}</button>
  </form>;
}
