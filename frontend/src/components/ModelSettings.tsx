import { useRef, useState, type FormEvent } from 'react';
import { postAcademic } from './AcademicPanel';

const deepseek = 'https://api.deepseek.com';
const field = 'focus-ring mt-1 block w-full rounded-lg border border-line bg-white px-3 py-2 text-ink';

export function ModelSettings({ token, status, onSaved, setup = false }: {
  token: string;
  status: {baseUrl: string; model: string; hasKey: boolean; running?: boolean};
  onSaved: () => void;
  setup?: boolean;
}) {
  const initialUrl = status.hasKey ? status.baseUrl : deepseek;
  const [provider, setProvider] = useState(initialUrl === deepseek ? 'deepseek' : 'custom');
  const [baseUrl, setUrl] = useState(initialUrl);
  const [model, setModel] = useState(status.hasKey ? status.model : 'deepseek-flash');
  const [apiKey, setKey] = useState('');
  const [consent, setConsent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const reuse = status.hasKey && baseUrl === status.baseUrl;

  function changeUrl(value: string) {
    setUrl(value);
    setKey('');
    setConsent(false);
    setError('');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting.current || status.running) return;
    submitting.current = true;
    setSaving(true); setError('');
    try {
      const response = await postAcademic(token, setup ? 'setup-model' : 'configure', { baseUrl, model, apiKey, consent });
      if (response.ok) onSaved();
      else setError(response.error);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return <form className="space-y-4 text-ink-soft" onSubmit={submit}>
    <fieldset disabled={saving} className="space-y-4">
    <label className="block">模型来源
      <select className={field} value={provider} onChange={e => {
        const value = e.target.value;
        setProvider(value);
        changeUrl(value === 'deepseek' ? deepseek : '');
        setModel(value === 'deepseek' ? 'deepseek-flash' : '');
      }}>
        <option value="deepseek">DeepSeek</option>
        <option value="custom">自定义兼容接口</option>
      </select>
    </label>
    {provider === 'custom' && <label className="block">API 地址<input className={field} type="url" required value={baseUrl} placeholder="https://…/v1" onChange={e => changeUrl(e.target.value)} /></label>}
      <label className="block">模型名称<input className={field} required placeholder="填写模型服务商提供的模型名称" value={model} onChange={e => setModel(e.target.value)} /></label>
      <label className="block">API Key<input className={field} type="password" autoComplete="new-password" required={!reuse} value={apiKey} placeholder={reuse ? '已加密保存，留空沿用' : '输入 API Key'} onChange={e => setKey(e.target.value)} /></label>
      <p className="text-xs text-muted">密钥由当前 Windows 账户加密保存。</p>
      <p className="rounded-lg bg-warn-soft p-3 text-xs leading-5 text-warn">验证时会向 {baseUrl || '所填地址'} 发送一条测试请求，不包含群聊内容，可能产生少量费用。验证失败不会覆盖原配置。</p>
      <label className="flex items-start gap-2 rounded-lg bg-warn-soft p-3 text-xs leading-5 text-warn">
        <input type="checkbox" required className="mt-1 shrink-0" checked={consent} onChange={e => setConsent(e.target.checked)} />
        <span className="break-all">允许同步后、手动和每日提取时，将所有已同步群中尚未处理的消息正文、发送时间、同日邻近消息，以及已知的专业、简称、年级、班号和本学期课程名发送到 {baseUrl || '所填地址'}。按需附带课程别名、相关历史、任务摘要和分工。包括首次导入的历史消息，可能产生费用。</span>
      </label>
    </fieldset>
    <p className="text-xs leading-5 text-muted">每天北京时间 20:00 分析已同步记录。请保持启动器运行，错过后下次启动补跑。备份文件仅参与手动提取。</p>
    {error && <p role="alert" className="text-danger">{error}</p>}
    <button className="primary-button rounded-lg px-4 py-2 text-white disabled:opacity-50" disabled={saving || status.running}>{status.running ? '提取完成后可保存' : saving ? '正在验证并保存…' : setup ? '验证并继续' : '验证并保存'}</button>
  </form>;
}
