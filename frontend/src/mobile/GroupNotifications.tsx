import { noticeBatches } from './noticeBatches';
import { version } from '../../package.json';
import { useEffect, useState } from 'react';
import { registerPlugin } from '@capacitor/core';
import { ArrowLeft, Bell, CheckCircle2 } from 'lucide-react';
import { cleanNames, type GroupNames } from './store';
import './notifications.css';

interface Report {
  group: string;
  channels: { name: string; shared: boolean; dedicated: boolean; verified: boolean }[];
  samples: { group?: string; text: string; time: number; verified?:boolean }[];
}

interface Status {
  allowed: boolean;
  connected: boolean;
  running: boolean;
  dismiss: boolean;
  since: number;
  parseError: boolean;
  wx: Report;
  qq: Report;
}

type Action = 'reconnect' | 'start' | 'stop' | 'clear' | 'reset';
const notices = registerPlugin<{
  settings(input?: { key: string; group: string }): Promise<void>;
  status(): Promise<Status>;
  control(input: { action: Action; dismiss: boolean; wx: string; qq: string }): Promise<Status>;
}>('GroupNotices');

function time(ms: number) {
  return new Date(ms).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}

function GroupPicker({ name, options, value, change }: {
  name: string; options: string[]; value: string; change: (next: string) => void;
}) {
  const selected = cleanNames(value.split('\n'));
  return <div className="probe-picker">
    <strong>{name} · 已选 {selected.length}</strong>
    {options.map(group => <label key={group}>
      <input type="checkbox" checked={selected.includes(group)}
        onChange={e => change((e.target.checked ? [...selected, group] : selected.filter(g => g !== group)).join('\n'))} />
      {group}
    </label>)}
    <textarea rows={2} aria-label={name + '群名'} placeholder="也可手填完整群名，每行一个" value={value}
      onChange={e => change(e.target.value)} />
  </div>;
}

function Results({ name, report: r, open }: { name: string; report: Report; open: (group: string) => void }) {
  return (
    <section className="probe-card">
      <h2>{name}</h2>
      {r.group.split('\n').map(group => {
        const c = r.channels.find(item => item.name === group);
        return <div className="probe-sample" key={group}>
          <strong>{group}</strong>
          <p>{!c ? '等待本次连接中的群通知' : c.shared ? '发现共用渠道，勿整类静音'
            : c.dedicated ? '检测到独立会话渠道' : '未确认独立渠道，勿整类静音'}</p>
          {c && <small>{c.verified ? '有群会话标识' : '群会话标识不足，保留通知'}</small>}
          {c?.dedicated && <button className="probe-link" onClick={() => open(group)}>检查此会话的系统设置</button>}
        </div>;
      })}
      {r.samples.length > 0 && <details>
        <summary>最近群通知</summary>
        <p>按群和日期整理。分析结果请查看「AI 助手」。</p>
        {noticeBatches(r.samples).map(({messages, status}) => (
          <div className="probe-sample" key={messages[0].group + String(messages[0].time)}>
            <strong>{messages[0].group} · {status === 'urgent' ? '优先查看' : status === 'waiting' ? '等待后续消息' : '可批量分析'}</strong>
            {messages.map((m,i) => <p key={i}>{time(m.time)} · {m.text}</p>)}
          </div>
        ))}
      </details>}
    </section>
  );
}

export function GroupNotifications({ onBack, groups }: { onBack: () => void; groups?: GroupNames }) {
  const [dismiss, setDismiss] = useState(false);
  const [state, setState] = useState<Status>();
  const [draft, setDraft] = useState<{ wx: string; qq: string }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const wx = draft?.wx ?? state?.wx.group ?? '';
  const qq = draft?.qq ?? state?.qq.group ?? '';

  useEffect(() => {
    let alive = true;
    async function refresh() {
      if (document.hidden || busy) return;
      try {
        const status = await notices.status();
        if (alive) setState(status);
      } catch {
        if (alive) setError('请使用 Android 安装包管理群通知。');
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 2500);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [busy]);

  async function run(action: Action | 'settings', channel?: { key: string; group: string }) {
    if (action === 'reset' && !window.confirm('停止监听并清除所选群名与本地预览？')) return;
    if (action === 'clear' && !window.confirm('清空本机通知预览并继续监听所选群？')) return;
    if (action === 'start' && state?.since && !window.confirm('重新开始会清空旧预览，并需重新开启自动分析。继续吗？')) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'settings') await notices.settings(channel);
      else {
        const names = [wx, qq].map(v => v.split('\n').map(n => n.trim()).filter(Boolean));
        if (action === 'start' && names.some(list => list.some(n => n.length > 100 || n.includes('\0')))) {
          throw new Error('请检查群名，每行不超过 100 个字符');
        }
        setState(await notices.control({ action, dismiss, wx: cleanNames(names[0]).join('\n'), qq: cleanNames(names[1]).join('\n') }));
        if (action !== 'reconnect') {
          setDismiss(false);
          setDraft(undefined);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  const connected = state?.allowed && state.connected;
  return (
    <main className="notice-test">
      <header><button aria-label="返回" onClick={onBack}><ArrowLeft size={20} /></button>
        <h1>群通知</h1><span>v{version}</span>
      </header>
      <section className="probe-card">
        <h2>{connected ? <CheckCircle2 size={18} /> : <Bell size={18} />}
          {!state ? '正在检查' : !state.allowed ? '未授权通知使用权' : !connected ? (state.running ? '等待系统连接' : '已授权，等待系统连接')
            : state.running ? '正在后台监听' : '已连接，监听已暂停'}
        </h2>
        <p>系统未发通知时会漏收。无法单独静音的群可以保持免打扰，定期扫码补充，紧急事务请在「待办」手动添加。</p>
        <p>系统授权允许访问全部通知。仅在本机保留每个应用中群名匹配的最近 20 条预览，每条最多 240 字。默认不上传。若在「AI 助手」开启自动分析，符合条件的新通知将另行入队并发送给模型。</p>
        <button className="probe-link" disabled={busy} onClick={() => run('settings')}>
          {state?.allowed ? '管理系统授权' : '打开通知使用权设置'}
        </button>
        {state?.allowed && !state.connected && <>
          <p>开始或重选群后，请到「AI 助手」单独开启自动分析。看到「正在后台监听」后再发消息。若仍未连接，请在系统设置中关闭后重新授权。</p>
          <button disabled={busy} onClick={() => run('reconnect')}>重新连接监听服务</button>
        </>}
      </section>
      <section className="probe-card">
        {!state?.running && <>
          <h2>选择监听群</h2>
          <p>可从电脑导入的群名中多选。请确认有权处理该群消息，避免与好友或其他群重名。</p>
          <GroupPicker name="微信" options={groups?.wx ?? []} value={wx} change={v => setDraft({ wx: v, qq })} />
          <GroupPicker name="QQ" options={groups?.qq ?? []} value={qq} change={v => setDraft({ wx, qq: v })} />
          {!wx.trim() && !qq.trim() && <p>请先勾选或填写至少一个群名。</p>}
          <label className="probe-dismiss"><input type="checkbox" checked={dismiss} onChange={e => setDismiss(e.target.checked)} />
            自动移除已确认的群通知</label>
          <p>仅尝试移除能核实群会话的通知，可能已响铃或振动，也会移除该群的 @ 提醒。建议先不勾选。</p>
        </>}
        {state?.running && !connected && <p>等待连接中，暂时无法收取消息。可随时暂停。</p>}
        {state?.running && connected && <h2>{state.dismiss ? '已开启通知移除' : '保留系统通知'} · {time(state.since)}</h2>}
        <div className="probe-actions">
          {state?.running ? <>
            <button disabled={busy} onClick={() => run('stop')}>暂停监听</button>
            <button disabled={busy} onClick={() => run('clear')}>清空预览</button>
          </> : <button className="probe-start" disabled={busy || !state?.allowed || !(wx.trim() || qq.trim())}
            onClick={() => run('start')}>开始监听</button>}
          {!!state?.since && <button disabled={busy} onClick={() => run('reset')}>停止并清除配置</button>}
        </div>
        {error && <p role="alert">{error}</p>}
        {state?.parseError && <p role="alert">部分通知格式无法读取，可清空预览后重试。</p>}
      </section>
      {state?.wx.group && <Results name="微信" report={state.wx} open={group => run('settings', { key: 'wx', group })} />}
      {state?.qq.group && <Results name="QQ" report={state.qq} open={group => run('settings', { key: 'qq', group })} />}
    </main>
  );
}
