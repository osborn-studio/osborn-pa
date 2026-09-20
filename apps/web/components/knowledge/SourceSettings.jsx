'use client';
import React, { useEffect, useRef, useState } from 'react';
import { getBrowserSupabase } from '../../lib/supabase/client.js';
import styles from './source-settings.module.css';
import { yuanToFen, fenToYuan } from './source-money.js';

const labels = { wechat: '微信', xiaohongshu: '小红书', xiaoyuzhou: '小宇宙' };
export async function sourceSettingsRequest(url, options = {}) {
  let response;
  try { response = await fetch(url, { credentials:'same-origin',cache:'no-store',...options }); }
  catch (error) { if (error.name === 'AbortError') throw error; throw new Error('NETWORK_ERROR'); }
  let data;
  try { data = await response.json(); } catch { throw Object.assign(new Error('TEMPORARILY_UNAVAILABLE'), {status:response.status}); }
  if (!response.ok) throw Object.assign(new Error(data?.error?.code || 'TEMPORARILY_UNAVAILABLE'), {status:response.status});
  return data;
}
function errorText(error) {
  if (error.message === 'VERSION_CONFLICT') return '配置已在其他窗口修改。请重新加载，再确认并保存。';
  if (error.message === 'INVALID_POLICY') return '请检查处理服务商、权限和金额；启用前必须明确填写额度。';
  if (error.message === 'NETWORK_ERROR') return '网络连接失败，保存结果尚未确认。请重新加载核对。';
  return '请求未完成，保存结果尚未确认。请重新加载核对。';
}
const permissionError = error => [401,403,404].includes(error.status) || error.message === 'PRINCIPAL_MISMATCH';
function verifySnapshot(data, principal) {
  if (data?.principal !== principal) throw Object.assign(new Error('PRINCIPAL_MISMATCH'), {status:403});
  if (!Array.isArray(data.policies) || data.policies.length !== 3
    || Object.keys(labels).some(source => data.policies.filter(p => p.source === source).length !== 1)) throw new Error('INVALID_RESPONSE');
  return data;
}

function SourceCard({ policy, providers, maxCap, busy, save }) {
  const [draft, setDraft] = useState(policy);
  const [amount, setAmount] = useState(() => fenToYuan(policy.monthly_cap_fen));
  const [amountError, setAmountError] = useState('');
  const edit = (key, value) => setDraft(old => ({...old,[key]:value}));
  return <form className={styles.card} onSubmit={event => {
    event.preventDefault();
    try { const monthly_cap_fen = yuanToFen(amount, maxCap); setAmountError(''); save({...draft, monthly_cap_fen}); }
    catch { setAmountError(`请输入 0 至 ${fenToYuan(maxCap)} 元，最多两位小数。`); }
  }}>
    <h2>{labels[policy.source]}</h2>
    <p className={styles.muted}>已保存配置：{policy.enabled ? '允许处理' : '已禁用'} · 服务商未连接</p>
    {policy.frozen && <p role="alert">账单超出授权，已冻结新预约。需运营核对；修改额度不会解除冻结。</p>}
    <fieldset disabled={busy}>
      <label className={styles.check}><input type="checkbox" checked={draft.enabled} onChange={e=>edit('enabled',e.target.checked)}/>允许此来源使用第三方处理</label>
      <label>处理服务商
        <select value={draft.provider || ''} onChange={e=>edit('provider',e.target.value || null)}>
          <option value="">未选择</option>
          {draft.provider && !providers.includes(draft.provider) && <option value={draft.provider}>{draft.provider}（当前不可选）</option>}
          {providers.map(id=><option key={id} value={id}>{id}</option>)}
        </select>
      </label>
      <div className={styles.permissions}>
        <label className={styles.check}><input type="checkbox" checked={draft.ocr_allowed} onChange={e=>edit('ocr_allowed',e.target.checked)}/>OCR 图片识别</label>
        <label className={styles.check}><input type="checkbox" checked={draft.asr_allowed} onChange={e=>edit('asr_allowed',e.target.checked)}/>ASR 语音转写</label>
      </div>
      <label>每月额度（元）
        <input type="text" inputMode="decimal" value={amount} placeholder="例如 20.50" aria-invalid={Boolean(amountError)}
          onChange={e=>{setAmount(e.target.value);setAmountError('');}}/>
      </label>
      {amountError && <p role="alert">{amountError}</p>}
      <p className={styles.muted}>上限 ¥{fenToYuan(maxCap)}；留空表示未提供预算，不能启用。</p>
      <dl><div><dt>本月已用</dt><dd>¥{fenToYuan(policy.spent_fen)}</dd></div><div><dt>本月预留</dt><dd>¥{fenToYuan(policy.held_fen)}</dd></div></dl>
      <button type="submit">保存{labels[policy.source]}配置</button>
    </fieldset>
  </form>;
}

export default function SourceSettings({ principal, request = sourceSettingsRequest, getAuth = getBrowserSupabase }) {
  const [data,setData] = useState(null), [status,setStatus] = useState('loading');
  const [message,setMessage] = useState(''), [busy,setBusy] = useState(false);
  const epoch = useRef(0), alive = useRef(false), flights = useRef(new Set());
  const cancel = () => {epoch.current++; for (const controller of flights.current) controller.abort(); flights.current.clear();};
  const clear = () => {alive.current=false;cancel();setData(null);setBusy(false);setMessage('');setStatus('permission');};
  async function run(body) {
    if (!alive.current || flights.current.size) return;
    const generation=epoch.current, controller=new AbortController(); flights.current.add(controller);
    setBusy(true);setMessage(''); if (!body) {setData(null);setStatus('loading');}
    try {
      const next=await request('/api/knowledge/source-policies', {signal:controller.signal,
        ...(body ? {method:'PUT',headers:{'Content-Type':'application/json','X-PA-Expected-Principal':principal},body:JSON.stringify(body)} : {})});
      if (!alive.current || generation!==epoch.current) return;
      setData(verifySnapshot(next,principal));setStatus('ready');
      if (body) setMessage('配置已保存；实际处理连接器未连接。');
    } catch(error) {
      if (!alive.current || generation!==epoch.current) return;
      if (permissionError(error)) {clear();return;}
      setStatus('error');setMessage(errorText(error));
    } finally {
      flights.current.delete(controller);
      if (alive.current && generation===epoch.current) setBusy(false);
    }
  }
  useEffect(()=>{
    alive.current=true;
    let subscription;
    try {
      ({data:{subscription}}=getAuth().auth.onAuthStateChange((_event,session)=>{
        if (session?.user?.id?.toLowerCase()!==principal) clear();
      }));
      void run();
    } catch {clear();}
    return ()=>{alive.current=false;cancel();subscription?.unsubscribe();};
  },[principal,request,getAuth]);
  const save = draft => run({source:draft.source,expected_version:draft.version,enabled:draft.enabled,
    ocr_allowed:draft.ocr_allowed,asr_allowed:draft.asr_allowed,provider:draft.provider,monthly_cap_fen:draft.monthly_cap_fen});
  return <main className={styles.page}>
    <header><p className={styles.eyebrow}>JARVIS · KNOWLEDGE</p><h1>来源处理授权</h1>
      <p>第三方 OCR / ASR 默认关闭。逐来源保存授权与预算；实际处理连接器尚未连接。</p>
      <p className={styles.muted}>额度限制应用内支出授权，并非服务商账单保证。未知费用保持预留，不会自动退款或重试。现有本地评分无需付费云服务。</p></header>
    {status==='permission' ? <p role="alert">登录身份或访问权限已变化，来源设置已清除。请登录后重新打开此页。</p> : <>
      {status==='loading' && <p role="status">正在验证并加载设置…</p>}
      {message && <p role={status==='error'?'alert':'status'}>{message}</p>}
      {status==='error' && <button disabled={busy} onClick={()=>run()}>重新加载</button>}
      {data && <><p className={styles.month}>UTC 月份：{data.month.slice(0,7)} · 下次重置：{data.reset_at} · 已发生的账单保留在原预约月份</p>
        <div className={styles.grid}>{data.policies.map(policy=><SourceCard key={`${principal}:${policy.source}:${policy.version}`}
          policy={policy} providers={data.providers?.[policy.source] || []} maxCap={data.max_cap_fen} busy={busy || status==='error'} save={save}/>)}</div></>}
    </>}
  </main>;
}
