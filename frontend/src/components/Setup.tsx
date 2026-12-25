import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, GraduationCap, Loader2, MessageCircle, RefreshCw } from 'lucide-react';
import { postAcademic } from './AcademicPanel';
import { ModelSettings } from './ModelSettings';
import { QqSyncPanel, type QqSyncPanelProps } from './QqSyncPanel';
import { SchoolSync } from './SchoolSync';

type Phase = 'boot' | 'bootError' | 'qq' | 'school' | 'model' | 'groups' | 'wechat';
type WeChatGroup = { id: string; name: string; dates: [string, string]; count: number };
type QqState = 'checking' | 'offline' | 'launching' | 'waiting' | 'error';
type QqResult = { online: boolean; installed?: boolean; started?: boolean };
type Destination = { baseUrl: string; model: string; hasKey: boolean };

const PRIMARY = 'primary-button focus-ring inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-60';
const SECONDARY = 'focus-ring inline-flex w-full items-center justify-center gap-2 rounded-xl border border-line bg-white px-4 py-2.5 text-sm font-medium text-ink-soft hover:bg-canvas disabled:cursor-not-allowed disabled:opacity-50';
const ALERT = 'flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2.5 text-xs leading-5 text-danger';
const STATUS = 'flex items-center gap-2 rounded-xl border border-line-soft bg-canvas px-3.5 py-3 text-xs leading-5 text-ink-soft';

export function Setup({ token, onReady, sync }: { sync:QqSyncPanelProps; token: string; onReady: (imported?: boolean) => void }) {
  const [phase, setPhase] = useState<Phase>('boot');
  const [qqState, setQqState] = useState<QqState>('checking');
  const [error, setError] = useState('');
  const [finishing, setFinishing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [destination, setDestination] = useState<Destination>();
  const [wechat, setWechat] = useState<WeChatGroup[]>();
  const [selected, setSelected] = useState<string[]>([]);
  const checking = useRef(false);
  const finishingRef = useRef(false);

  const checkQQ = useCallback(async (launch = false, polling = false) => {
    if (checking.current) return;
    checking.current = true;
    setError('');
    if (!polling) setQqState(launch ? 'launching' : 'checking');
    const result = await postAcademic<QqResult>(token, 'qq-login', {launch});
    checking.current = false;
    if (!result.ok) { setQqState('error'); setError(result.error); return; }
    if (result.data.online) { setPhase('school'); return; }
    if (result.data.installed === false) setError('未找到 NapCat，请检查安装后重新检测。');
    else if (launch && !result.data.started) setError('未能启动 NapCat，请重试。');
    setQqState(result.data.started || polling ? 'waiting' : 'offline');
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    setPhase('boot'); setError('');
    void postAcademic<{ready:boolean}>(token, 'setup-status', {}).then(result => {
      if (cancelled) return;
      if (!result.ok) { setPhase('bootError'); setError(result.error); return; }
      if (result.data.ready) { onReady(); return; }
      setPhase('qq'); void checkQQ();
    });
    return () => { cancelled = true; };
  }, [token, attempt, checkQQ, onReady]);

  useEffect(() => {
    if (phase !== 'qq' || qqState !== 'waiting') return;
    const timer = window.setInterval(() => void checkQQ(false, true), 3000);
    return () => window.clearInterval(timer);
  }, [phase, qqState, checkQQ]);

  function chooseModel() {
    setPhase('model'); setError('');
  }

  async function chooseGroups() {
    setPhase('groups'); setError(''); setDestination(undefined);
    sync.onRefresh();
    const status = await postAcademic<Destination>(token, 'status', {});
    if (status.ok && status.data.hasKey && status.data.model) setDestination(status.data);
    else if (status.ok) setError('无法读取模型配置，请返回上一步重新配置。');
    else setError(status.error);
  }

  async function chooseWechat() {
    setPhase('wechat'); setError(''); setWechat(undefined); setSelected([]);
    const result = await postAcademic<{ groups: WeChatGroup[] }>(token, 'wechat-sources', {});
    if (result.ok) setWechat(result.data.groups);
    else { setWechat([]); setError(result.error); }
  }

  async function checkFinish(ids: string[]) {
    if (finishingRef.current) return;
    finishingRef.current = true;
    setFinishing(true); setError('');
    const result = await postAcademic<{ready:boolean; online:boolean}>(token, 'setup-finish', { wechatIds: ids });
    finishingRef.current = false;
    setFinishing(false);
    if (!result.ok) { setError(result.error); return; }
    if (result.data.ready) { onReady(true); return; }
    if (!result.data.online) {
      setQqState('offline'); setPhase('qq'); setError('QQ 已离线，请重新登录后继续。');
    } else { setPhase('groups'); setError('请至少导入一个有消息的 QQ 群。'); }
  }

  const spinner = <Loader2 size={15} className="shrink-0 animate-spin" aria-hidden="true" />;
  const step = phase === 'wechat' ? 5 : phase === 'groups' ? 4 : phase === 'model' ? 3 : phase === 'school' ? 2 : 1;

  return (
    <div className="app-shell fixed inset-0 z-50 overflow-y-auto">
      <div className="flex min-h-full items-center justify-center p-4 sm:p-6">
        <main className="detail-enter my-auto w-full max-w-[540px] rounded-2xl border border-line bg-white p-6 shadow-[0_24px_70px_-32px_rgba(59,52,160,0.35)] sm:p-8">
          <header className="mb-6 flex items-center gap-3">
            <div className="brand-gradient brand-glow flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white"><GraduationCap size={22} aria-hidden="true" /></div>
            <div><p className="text-sm font-semibold tracking-tight text-ink">CSU Companion</p><p className="text-xs text-muted">首次启动引导</p></div>
          </header>
          <h1 className="text-xl font-semibold tracking-tight text-ink sm:text-2xl">完成五步，开始使用</h1>
          <p className="mt-2 text-sm leading-6 text-ink-soft">连接 QQ、同步教务、配置模型，再选择要分析的 QQ 群和微信群。</p>
          <ol aria-label="首次启动步骤" className="mt-6 grid grid-cols-5 gap-1 rounded-2xl bg-canvas p-1">
            {[{ n: 1, label: '登录 QQ' }, { n: 2, label: '同步教务' }, { n: 3, label: '配置模型' }, { n: 4, label: 'QQ 群' }, { n: 5, label: '微信群' }].map(({ n, label }) => (
              <li key={n} aria-current={step === n ? 'step' : undefined} className={`flex flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-xs font-medium ${step === n ? 'bg-white text-ink shadow-sm' : step > n ? 'bg-white text-good' : 'text-muted'}`}>
                <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] ${step > n ? 'bg-good-soft text-good' : step === n ? 'bg-accent-soft text-accent-strong' : 'border border-line bg-white'}`}>{step > n ? <Check size={12} aria-hidden="true" /> : n}</span>
                <span className="truncate">{label}</span>
              </li>
            ))}
          </ol>
          <section className="mt-6 space-y-3" aria-live="polite">
            {phase === 'boot' ? (
              <div role="status" className={STATUS}>{spinner}<span>正在检查首次启动状态…</span></div>
            ) : phase === 'bootError' ? (
              <>
                <p role="alert" className={ALERT}><AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden="true" /><span>{error}</span></p>
                <button type="button" className={PRIMARY} onClick={() => setAttempt(value => value + 1)}><RefreshCw size={16} aria-hidden="true" />重试</button>
              </>
            ) : phase === 'qq' ? (
              <>
                {qqState === 'checking' || qqState === 'waiting' ? (
                  <div role="status" className={STATUS}>{spinner}<span>{qqState === 'checking' ? '正在检测 QQ 登录状态…' : '请在 NapCat 窗口登录 QQ，成功后会自动进入下一步。若窗口已关闭，请点重新检测后再次启动。'}</span></div>
                ) : qqState === 'launching' ? null : error ? (
                  <p role="alert" className={ALERT}><AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden="true" /><span>{error}</span></p>
                ) : (
                  <div className={STATUS}><MessageCircle size={15} className="shrink-0" aria-hidden="true" /><span>点击下方按钮启动 NapCat。若同一账号已在电脑 QQ 登录，请先退出该账号，手机端保持在线。</span></div>
                )}
                {qqState === 'checking' ? null : qqState === 'launching' ? (
                  <button type="button" className={PRIMARY} disabled><Loader2 size={16} className="animate-spin" aria-hidden="true" />正在启动 QQ…</button>
                ) : qqState === 'waiting' ? (
                  <button type="button" className={SECONDARY} onClick={() => void checkQQ()}><RefreshCw size={16} aria-hidden="true" />重新检测</button>
                ) : (
                  <div className="grid gap-2">
                    <button type="button" className={PRIMARY} onClick={() => void checkQQ(true)}><MessageCircle size={16} aria-hidden="true" />登录 QQ</button>
                    <button type="button" className={SECONDARY} onClick={() => void checkQQ()}><RefreshCw size={16} aria-hidden="true" />重新检测</button>
                  </div>
                )}
              </>
            ) : phase === 'school' && (
              <>
                <p className="text-xs leading-5 text-ink-soft">QQ 已连接。接下来导入本学期课表。</p>
                <div className="rounded-xl border border-line-soft bg-canvas p-3"><SchoolSync token={token} required onSaved={chooseModel} /></div>
              </>
            )}
            {phase === 'model' && (
              <>
                <p className="text-xs leading-5 text-ink-soft">填写 DeepSeek API Key，验证通过后即可导入群聊。也可选择其他模型。</p>
                <div className="rounded-xl border border-line-soft bg-canvas p-3">
                  <ModelSettings token={token} status={{ baseUrl: '', model: '', hasKey: false }} setup onSaved={chooseGroups} />
                </div>
              </>
            )}
            {phase === 'groups' && <>
              <p className="text-xs leading-5 text-ink-soft">勾选班群和课程群，至少导入一个有消息的群。{destination && `已选模型 ${destination.model}，消息及相关学业信息将发送至 ${destination.baseUrl}，可能产生费用。`}</p>
              {finishing ? <div className={STATUS}>{spinner}正在检查导入结果…</div> : destination !== undefined &&
                <QqSyncPanel {...sync} onSync={async () => {
                  setError('');
                  if (!await sync.onSync()) return false;
                  await chooseWechat();
                  return true;
                }}/>}
              {!finishing && !sync.syncing && sync.online && sync.groups.some(g=>g.messageCount>0) &&
                <button className={SECONDARY} onClick={()=>void chooseWechat()}>使用已导入的群继续</button>}
              {!sync.online && !sync.refreshing && <button className={SECONDARY} onClick={()=>{setPhase('qq'); void checkQQ(true);}}>重新连接 QQ</button>}
              {!finishing && !sync.syncing && <button className={SECONDARY} onClick={chooseModel}>返回模型配置</button>}
              {error && <p className={ALERT}>{error}<button onClick={()=>void chooseGroups()}>重新加载</button></p>}
            </>}
            {phase === 'wechat' && <>
              <h2 className="font-semibold text-ink">导入微信记录 <span className="text-xs font-normal text-muted">可选</span></h2>
              {!wechat ? <div className={STATUS}>{spinner}正在查找本机已导出的微信记录…</div>
                : wechat.length ? <>
                  <p className="text-xs leading-5 text-ink-soft">勾选要分析的群。仅导入现有快照中的文字和群公告，不含图片、文件和系统消息。</p>
                  {wechat.map(g => <label key={g.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-line p-3">
                    <input type="checkbox" checked={selected.includes(g.id)} disabled={finishing}
                      onChange={e => setSelected(e.target.checked ? [...selected, g.id] : selected.filter(id => id !== g.id))} />
                    <span className="min-w-0 break-words text-sm font-medium">{g.name}
                      <small className="block font-normal text-ink-soft">{g.dates.join(' 至 ')} · {g.count} 条可分析</small>
                    </span>
                  </label>)}
                  <p className="text-xs leading-5 text-ink-soft">确认后，所选群消息和时间将与 QQ 消息一起交给 {destination?.model} 分析，可能产生费用。</p>
                  <button className={PRIMARY} disabled={finishing || !selected.length} onClick={() => void checkFinish(selected)}>
                    {finishing ? spinner : null}导入并进入学业助手
                  </button>
                </> : !error && <p className={STATUS}>未找到可用的微信记录。可将已导出的 snapshot*.json 放入 %LOCALAPPDATA%\CSUCompanion\wechat-import 后重新查找，也可跳过。</p>}
              {error && <p role="alert" className={ALERT}>{error}</p>}
              <button className={SECONDARY} disabled={finishing} onClick={() => void checkFinish([])}>跳过微信，进入学业助手</button>
              <div className="flex justify-between text-xs text-accent-strong">
                <button disabled={finishing || !wechat} onClick={() => void chooseGroups()}>返回 QQ 群</button>
                <button disabled={finishing || !wechat} onClick={() => void chooseWechat()}>重新查找</button>
              </div>
            </>}
          </section>
        </main>
      </div>
    </div>
  );
}
