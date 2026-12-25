import { useEffect, useState } from 'react';
import { registerPlugin } from '@capacitor/core';
import { ArrowLeft, Bell, CheckCircle2 } from 'lucide-react';
import './noticeTest.css';

interface Report {
  group: string;
  posts: number;
  matched: number;
  readable: number;
  summary: number;
  hidden: number;
  last: number;
  samples: { text: string; time: number }[];
}

interface Status {
  allowed: boolean;
  connected: boolean;
  running: boolean;
  since: number;
  parseError: boolean;
  wx: Report;
  qq: Report;
}

type Action = 'start' | 'stop' | 'clear' | 'reset';
const notices = registerPlugin<{
  settings(): Promise<void>;
  status(): Promise<Status>;
  control(input: { action: Action; wx: string; qq: string }): Promise<Status>;
}>('GroupNotices');

function time(ms: number) {
  return new Date(ms).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}

function Results({ name, report: r }: { name: string; report: Report }) {
  const hint = !r.posts ? '还没有收到此应用的系统通知。'
    : !r.matched ? '还没有匹配到群名。请核对通知标题，或检查是否只有合并摘要。'
    : !r.readable ? '群名已匹配，暂未识别到正文。请检查消息详情是否开启。'
    : '已读到通知预览。对照原消息检查是否截断、漏收或重复。';
  return (
    <section className="probe-card">
      <h2>{name} · {r.group}</h2>
      <div className="probe-metrics">
        <span><b>{r.posts}</b>应用通知</span>
        <span><b>{r.matched}</b>群名匹配</span>
        <span><b>{r.readable}</b>正文样本</span>
      </div>
      <p>{hint}</p>
      {r.last > 0 && <small>最近通知 {time(r.last)} · 合并摘要 {r.summary} · 无正文 {r.hidden}</small>}
      {r.samples.length > 0 && <details>
        <summary>查看本机样本（{r.samples.length}）</summary>
        {r.samples.slice().reverse().map((s, i) => (
          <div className="probe-sample" key={i}><small>{time(s.time)}</small><div>{s.text}</div></div>
        ))}
      </details>}
    </section>
  );
}

export function NoticeTest({ onBack }: { onBack: () => void }) {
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

  async function run(action: Action | 'settings') {
    if (action === 'reset' && !window.confirm('停止测试并删除已填群名、统计和样本？')) return;
    if (action === 'clear' && !window.confirm('清空本轮统计和样本，继续监听这两个应用中已选的群？')) return;
    if (action === 'start' && state?.since && !window.confirm('开始新一轮会清空上次记录，继续吗？')) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'settings') await notices.settings();
      else {
        setState(await notices.control({ action, wx: wx.trim(), qq: qq.trim() }));
        setDraft(undefined);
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
        <h1>群通知测试</h1><span>本机验证</span>
      </header>
      <section className="probe-card">
        <h2>{connected ? <CheckCircle2 size={18} /> : <Bell size={18} />}
          {!state ? '正在检查' : !state.allowed ? '未授权通知使用权' : !connected ? '已授权，等待系统连接'
            : state.running ? '正在后台监听' : '已连接，监听已暂停'}
        </h2>
        <p>系统授权允许访问全部通知。开始后仅统计选定应用的通知，只保存群名匹配的最近 20 条预览，每条最多 240 字。不上传，不调用模型。</p>
        <button className="probe-link" disabled={busy} onClick={() => run('settings')}>
          {state?.allowed ? '管理系统授权' : '打开通知使用权设置'}
        </button>
        {state?.allowed && !state.connected && <p>如一直未连接，请在系统设置中关闭后重新授权。</p>}
      </section>
      <section className="probe-card">
        {!state?.running && <>
          <h2>选择测试群</h2>
          <p>各填一个完整群名，留空即不监听。请选知情测试群，避免与好友或其他群重名。</p>
          <label>微信<input placeholder="微信测试群名" maxLength={100} value={wx}
            onChange={e => setDraft({ wx: e.target.value, qq })} /></label>
          <label>QQ<input placeholder="QQ 测试群名" maxLength={100} value={qq}
            onChange={e => setDraft({ wx, qq: e.target.value })} /></label>
        </>}
        {state?.running && <h2>本轮开始于 {time(state.since)}</h2>}
        <div className="probe-actions">
          {state?.running ? <>
            <button disabled={busy} onClick={() => run('stop')}>暂停监听</button>
            <button disabled={busy} onClick={() => run('clear')}>清空本轮</button>
          </> : <button className="probe-start" disabled={busy || !connected || !(wx.trim() || qq.trim())}
            onClick={() => run('start')}>开始测试</button>}
          {!!state?.since && <button disabled={busy} onClick={() => run('reset')}>停止并删除</button>}
        </div>
        {error && <p role="alert">{error}</p>}
        {state?.parseError && <p role="alert">部分通知格式无法读取，可清空本轮后重试。</p>}
      </section>
      {state?.wx.group && <Results name="微信" report={state.wx} />}
      {state?.qq.group && <Results name="QQ" report={state.qq} />}
      <section className="probe-card">
        <h2>对照测试</h2>
        <ol>
          <li>保持系统通知和消息详情开启，按 Home 键让助手退到后台。请同学在测试群发普通文字，先确认正常通知能收到。</li>
          <li>开启群免打扰，清空本轮，锁屏后请同学再发一条，不要 @ 你。</li>
          <li>关闭群免打扰，将对应系统通知类别设为静音，保留通知显示。清空本轮，锁屏后连发三条不同文字。</li>
        </ol>
        <p>通知更新也会计数。零条只表示本轮没有观察到通知。电脑在线、系统省电或应用隐藏详情都可能影响结果。系统静音可能影响同类别的其他聊天。</p>
      </section>
    </main>
  );
}
