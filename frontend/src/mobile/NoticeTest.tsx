import { noticeBatches } from './noticeBatches';
import { useEffect, useState } from 'react';
import { registerPlugin } from '@capacitor/core';
import { ArrowLeft, Bell, CheckCircle2 } from 'lucide-react';
import { cleanNames, type GroupNames } from './store';
import './noticeTest.css';

interface Report {
  group: string;
  posts: number;
  matched: number;
  readable: number;
  summary: number;
  hidden: number;
  last: number;
  channels: { name: string; shared: boolean; dedicated: boolean; verified: boolean; attempts: number }[];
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
  const hint = !r.posts ? '还没有收到此应用的系统通知。'
    : !r.matched ? '还没有匹配到群名。请核对通知标题，或检查是否只有合并摘要。'
    : !r.readable ? '群名已匹配，暂未识别到正文。请检查消息详情是否开启。'
    : '已读到通知预览。对照原消息检查是否截断、漏收或重复。';
  return (
    <section className="probe-card">
      <h2>{name} · {r.group.split('\n').length} 个群</h2>
      <div className="probe-metrics">
        <span><b>{r.posts}</b>全部通知</span>
        <span><b>{r.matched}</b>命中所选群</span>
        <span><b>{r.readable}</b>读到的文字</span>
      </div>
      <p>{hint}</p>
      {r.samples.some(s=>!s.verified) && <p>部分通知只有群名。开启自动分析后，明确的实验课短通知在本机提取并交你核实，其他内容请复制到「AI 助手」。</p>}
      {r.last > 0 && <small>最近通知 {time(r.last)} · 合并摘要 {r.summary} · 无正文 {r.hidden}</small>}
      {r.group.split('\n').map(group => {
        const c = r.channels.find(item => item.name === group);
        return <div className="probe-sample" key={group}>
          <strong>{group}</strong>
          <p>{!c ? '等待本次连接中的群通知' : c.shared ? '发现共用渠道，勿整类静音'
            : c.dedicated ? '检测到独立会话渠道' : '未确认独立渠道，勿整类静音'}</p>
          {c && <small>{c.verified ? '有群会话标识' : '群会话标识不足，保留通知'} · 已请求撤销 {c.attempts} 次</small>}
          {c?.dedicated && <button className="probe-link" onClick={() => open(group)}>检查此会话的系统设置</button>}
        </div>;
      })}
      {r.samples.length > 0 && <details>
        <summary>查看通知分组（本机预览）</summary>
        <p>按群和日期整理。这里显示监听样本，实际分析进度请查看「AI 助手」。</p>
        {noticeBatches(r.samples).map(({messages, status}) => (
          <div className="probe-sample" key={messages[0].group + String(messages[0].time)}>
            <strong>{messages[0].group} · {status === 'urgent' ? '优先查看' : status === 'waiting' ? '等待后续消息' : '可批量分析'}</strong>
            {messages.map((m,i) => <p key={i}>{time(m.time)} · {m.text}</p>)}
          </div>
        ))}
      </details>}
      {r.samples.length > 0 && <details>
        <summary>查看本机样本（{r.samples.length}）</summary>
        {r.samples.slice().reverse().map((s, i) => (
          <div className="probe-sample" key={i}><small>{s.group} · {time(s.time)} · {s.verified ? '已确认群聊' : '仅本机，群标识不足'}</small><div>{s.text}</div></div>
        ))}
      </details>}
    </section>
  );
}

export function NoticeTest({ onBack, groups }: { onBack: () => void; groups?: GroupNames }) {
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
        if (alive) setError('请使用 Android 安装包打开群通知测试。');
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
    if (action === 'reset' && !window.confirm('停止测试并删除已填群名、统计和样本？')) return;
    if (action === 'clear' && !window.confirm('清空本轮统计和样本，继续监听这两个应用中已选的群？')) return;
    if (action === 'start' && state?.since && !window.confirm('开始新一轮会清空上次记录，继续吗？')) return;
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
        <h1>群通知</h1><span>v1.4.2</span>
      </header>
      <section className="probe-card">
        <h2>{connected ? <CheckCircle2 size={18} /> : <Bell size={18} />}
          {!state ? '正在检查' : !state.allowed ? '未授权通知使用权' : !connected ? (state.running ? '测试已排队，尚未接收通知' : '已授权，等待系统连接')
            : state.running ? '正在后台监听' : '已连接，监听已暂停'}
        </h2>
        <p>系统未发通知时会漏收。无法单独静音的群可以保持免打扰，定期扫码补充，紧急事务请在「待办」手动添加。</p>
        <p>系统授权允许访问全部通知。开始后仅统计选定应用的通知，只保存群名匹配的最近 20 条预览，每条最多 240 字。默认不上传。若在「AI 助手」开启自动分析，符合条件的新通知将另行入队并发送给模型。</p>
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
          <p>可从电脑导入的群名中多选。请选知情测试群，避免与好友或其他群重名。</p>
          <GroupPicker name="微信" options={groups?.wx ?? []} value={wx} change={v => setDraft({ wx: v, qq })} />
          <GroupPicker name="QQ" options={groups?.qq ?? []} value={qq} change={v => setDraft({ wx, qq: v })} />
          {!wx.trim() && !qq.trim() && <p>请先勾选或填写至少一个群名。</p>}
          <label className="probe-dismiss"><input type="checkbox" checked={dismiss} onChange={e => setDismiss(e.target.checked)} />
            实验性撤销所选群的通知</label>
          <p>仅尝试移除能核实群会话的通知，可能已响铃或振动，也会移除该群的 @ 提醒。建议先不勾选。</p>
        </>}
        {state?.running && !connected && <p>等待连接中，暂时无法收取消息。可随时暂停。</p>}
        {state?.running && connected && <h2>{state.dismiss ? '实验性撤销已开启' : '仅观察'} · {time(state.since)}</h2>}
        <div className="probe-actions">
          {state?.running ? <>
            <button disabled={busy} onClick={() => run('stop')}>暂停监听</button>
            <button disabled={busy} onClick={() => run('clear')}>清空本轮</button>
          </> : <button className="probe-start" disabled={busy || !state?.allowed || !(wx.trim() || qq.trim())}
            onClick={() => run('start')}>开始监听</button>}
          {!!state?.since && <button disabled={busy} onClick={() => run('reset')}>停止并删除</button>}
        </div>
        {error && <p role="alert">{error}</p>}
        {state?.parseError && <p role="alert">部分通知格式无法读取，可清空本轮后重试。</p>}
      </section>
      {state?.wx.group && <Results name="微信" report={state.wx} open={group => run('settings', { key: 'wx', group })} />}
      {state?.qq.group && <Results name="QQ" report={state.qq} open={group => run('settings', { key: 'qq', group })} />}
      <section className="probe-card">
        <h2>对照测试</h2>
        <ol>
          <li>保持系统通知和消息详情开启，按 Home 键让助手退到后台。请同学在测试群发普通文字，先确认正常通知能收到。</li>
          <li>保持群免打扰关闭，再收一条私聊和另一群的消息。查看目标群是否共用渠道。</li>
          <li>如系统设置明确显示目标群名，可仅将该会话静音，再核对群消息仍能读取且私聊照常响铃。否则保持原设置。</li>
        </ol>
        <p>渠道判断及撤销次数仅统计当前进程内观察到的通知。撤销请求不代表已经静音。</p>
      </section>
    </main>
  );
}
