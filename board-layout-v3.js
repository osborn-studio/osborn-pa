/* Design-only, synthetic goals remain separate from the existing task fixtures. */
const HORIZONS=[['inbox','Inbox'],['today','今日'],['tomorrow','明日'],['this_week','本周'],['next_week','下周'],['this_month','本月'],['next_month','下月'],['this_year','今年'],['lifetime','终身']];
const GOAL_STATUS={todo:'待开始',in_progress:'进行中',blocked:'受阻',deferred:'暂缓',cancelled:'已取消'};
const boardState={selected:'today',hidden:[],filter:'all',showDone:true,sequence:9,undo:null,goals:HORIZONS.map(([column],i)=>({id:'bg'+i,column,title:['收集下次讨论的问题','完成精读体验验收条件','访谈两位试用者','验证分享一次取得全文','迭代精读工作台','建立20篇评分金标准','邀请首批试用者','形成稳定的个人助理产品','持续形成自己的判断'][i],status:i===1?'in_progress':'todo',done:false,archived:false,deleted:false,source:i===1?['a']:[],when:''}))};
const activeGoals=()=>boardState.goals.filter(g=>!g.archived&&!g.deleted);
function boardSnapshot(){boardState.undo=JSON.stringify(boardState.goals)}
function undoBoard(){if(boardState.undo){boardState.goals=JSON.parse(boardState.undo);boardState.undo=null;render();toast('已撤销上一次看板操作。')}}
function horizonOptions(value){return HORIZONS.map(([id,n])=>`<option value="${id}" ${value===id?'selected':''}>${n}</option>`).join('')}
function boardChoose(id){if(!HORIZONS.some(([key])=>id===key))return;boardState.selected=id;boardState.hidden=boardState.hidden.filter(x=>x!==id);render();const track=$('.horizon-track'),col=$(`[data-column="${id}"]`);if(track&&col)track.scrollTo?.({left:col.offsetLeft-track.offsetLeft,behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})}
function boardMove(id,column){const g=boardState.goals.find(x=>x.id===id);if(!g||!HORIZONS.some(([key])=>key===column))return;boardSnapshot();g.column=column;boardState.hidden=boardState.hidden.filter(x=>x!==column);boardState.selected=column;render();toast('已移动；完成状态、依据与安排均保持。')}
function boardToggle(id){const g=boardState.goals.find(x=>x.id===id);if(g.status==='cancelled')return;boardSnapshot();g.done=!g.done;render()}
function boardDrop(event,column){event.preventDefault();const id=event.dataTransfer.getData('application/x-prototype-goal');if(id)boardMove(id,column)}
function boardDrag(event,id){event.dataTransfer.setData('application/x-prototype-goal',id);event.dataTransfer.effectAllowed='move'}
function boardCard(g){return `<article class="horizon-card ${g.done?'done':''}" draggable="true" ondragstart="boardDrag(event,'${g.id}')"><div class="row between"><span class="pill">${GOAL_STATUS[g.status]}</span><button class="small" aria-label="操作目标 ${esc(g.title)}" onclick="boardEdit('${g.id}')">•••</button></div><button class="text-button" onclick="boardEdit('${g.id}')">${esc(g.title)}</button><div class="meta">${g.source.length?'▤ '+g.source.length+' 份原文依据':'手动目标'}${g.when?' · 已排期':''}</div><div class="row"><button class="small" ${g.status==='cancelled'?'disabled':''} onclick="boardToggle('${g.id}')">${g.done?'✓ 已完成 · 撤销':'○ 完成'}</button><button class="small" onclick="boardSchedule('${g.id}')">排日程 ↗</button></div></article>`}
function horizonBoard(compact=false){return `<section class="horizon-board ${compact?'compact':''}"><div class="row between"><div><h2>目标看板</h2><small>按时间规划 · ${activeGoals().length} 个目标 · 状态单独标记</small></div><div class="row"><button onclick="boardArchive()">成就与回收站</button>${boardState.undo?'<button onclick="undoBoard()">撤销上一步</button>':''}<label><input type="checkbox" ${boardState.showDone?'checked':''} onchange="boardState.showDone=this.checked;render()"> 显示已完成</label><select aria-label="目标状态筛选" onchange="boardState.filter=this.value;render()"><option value="all">全部状态</option>${Object.entries(GOAL_STATUS).map(([id,n])=>`<option value="${id}" ${boardState.filter===id?'selected':''}>${n}</option>`).join('')}</select></div></div><nav class="horizon-tabs" aria-label="九个时间看板" onkeydown="boardNavKey(event)">${HORIZONS.map(([id,n])=>`<button aria-pressed="${boardState.selected===id}" onclick="boardChoose('${id}')">${n}${id==='inbox'?'':'看板'} <small>${activeGoals().filter(g=>g.column===id&&!g.done).length}</small>${boardState.hidden.includes(id)?' · 隐藏('+activeGoals().filter(g=>g.column===id).length+')':''}</button>`).join('')}</nav><div class="horizon-track" tabindex="0" aria-label="横向滚动目标看板">${HORIZONS.filter(([id])=>!boardState.hidden.includes(id)).map(([id,n])=>`<section class="horizon-column ${boardState.selected===id?'chosen':''}" data-column="${id}" ondragover="event.preventDefault()" ondrop="boardDrop(event,'${id}')"><div class="row between"><h3>${n}${id==='inbox'?'':'看板'}</h3><button class="small" aria-label="${n}看板操作" onclick="boardColumnMenu('${id}')">•••</button></div><p class="meta">${activeGoals().filter(g=>g.column===id&&!g.done).length} 待完成</p>${activeGoals().filter(g=>g.column===id&&(boardState.showDone||!g.done)&&(boardState.filter==='all'||g.status===boardState.filter)).map(boardCard).join('')||'<p class="muted">没有符合筛选的目标</p>'}<button class="add-goal" onclick="boardEdit(null,'${id}')">＋ 添加目标</button></section>`).join('')}</div><p class="meta">桌面横向滚动查看全部九列；手机点时间标签切换。时间列不会随午夜自动搬卡；跨日整理保留显式操作。</p></section>`}
function boardEdit(id,column='today'){const g=boardState.goals.find(x=>x.id===id);modal(g?'编辑目标':'新增目标',`<label>目标内容<input id="boardTitle" value="${esc(g?.title||'')}"></label><label>时间看板<select id="boardColumn">${horizonOptions(g?.column||column)}</select></label><label>状态<select id="boardStatus">${Object.entries(GOAL_STATUS).map(([key,n])=>`<option value="${key}" ${g?.status===key?'selected':''}>${n}</option>`).join('')}</select></label><div class="row"><button class="primary" onclick="boardSave('${id||''}')">保存目标</button>${g?`<button onclick="boardRemove('${id}','deleted')">移入回收站</button>${g.done?`<button onclick="boardRemove('${id}','archived')">归档为成就</button>`:''}`:''}</div>${g?.source.map(s=>`<button class="source-link" onclick="closeDialog();openEvidence('${s}','action')">查看原文依据</button>`).join('')||''}<p class="muted">语音输入仍列入正式版保留项；此原型不访问麦克风。</p>`)}
function boardSave(id){const title=$('#boardTitle').value.trim();if(!title)return toast('请填写目标。');boardSnapshot();const patch={title,column:$('#boardColumn').value,status:$('#boardStatus').value};let g=boardState.goals.find(x=>x.id===id);if(g)Object.assign(g,patch);else boardState.goals.push({id:'bg'+boardState.sequence++,done:false,archived:false,deleted:false,source:[],when:'',...patch});boardState.hidden=boardState.hidden.filter(x=>x!==patch.column);boardState.selected=patch.column;closeDialog();render()}
function boardRemove(id,field){boardSnapshot();boardState.goals.find(x=>x.id===id)[field]=true;closeDialog();render();toast('已收起；可在成就与回收站恢复，或撤销。')}
function boardArchive(){modal('成就与回收站',boardState.goals.filter(g=>g.archived||g.deleted).map(g=>`<div class="source"><p>${esc(g.title)} · ${g.deleted?'回收站':'成就'}</p><button onclick="boardRestore('${g.id}')">恢复到原看板</button></div>`).join('')||'<p>还没有归档或移入回收站的目标。</p>')}
function boardRestore(id){boardSnapshot();let g=boardState.goals.find(x=>x.id===id);g.deleted=false;g.archived=false;closeDialog();boardChoose(g.column)}
function boardColumnMenu(id){let n=HORIZONS.find(([key])=>key===id)[1],count=activeGoals().filter(g=>g.column===id).length;modal(n+'看板操作',`<p>共有 ${count} 张卡片；这些操作与状态筛选无关。</p><label>整列移到<select id="columnTarget">${horizonOptions(id)}</select></label><button onclick="boardColumnAct('${id}','move')">确认移动全部 ${count} 张</button><button onclick="boardColumnAct('${id}','copy')">在本列复制全部 ${count} 张</button>${id==='inbox'?'<button disabled>Inbox 不可隐藏</button>':`<button onclick="boardHide('${id}')">只隐藏此列 · 不移动卡片</button><button onclick="boardMoveInboxAndHide('${id}')">移入 Inbox 并隐藏 · ${count} 张</button>`}<p class="muted">交互改进：隐藏仅改变视图。顶部标签仍保留，点击即恢复；需要搬卡时请用上面的整列移动。</p>`)}
function boardNavKey(e){if(!['ArrowLeft','ArrowRight'].includes(e.key))return;e.preventDefault();const index=HORIZONS.findIndex(([key])=>key===boardState.selected),next=(index+(e.key==='ArrowRight'?1:8))%9;boardChoose(HORIZONS[next][0]);$('.horizon-tabs [aria-pressed=true]')?.focus()}
function boardMoveInboxAndHide(id){if(id==='inbox')return;boardSnapshot();activeGoals().filter(g=>g.column===id).forEach(g=>g.column='inbox');boardHide(id)}
function boardHide(id){if(id==='inbox')return;boardState.hidden=[...new Set([...boardState.hidden,id])];if(boardState.selected===id)boardState.selected='inbox';closeDialog();render()}
function boardColumnAct(id,kind){const column=$('#columnTarget').value,source=activeGoals().filter(g=>g.column===id);if(kind==='move'&&column===id)return toast('请选择另一个看板。');boardSnapshot();if(kind==='copy')boardState.goals.push(...source.map(g=>({...g,id:'bg'+boardState.sequence++,title:g.title+'（副本）',source:[...g.source],when:'',done:false})));else source.forEach(g=>g.column=column);closeDialog();boardChoose(kind==='copy'?id:column)}
function boardSchedule(id){const g=boardState.goals.find(x=>x.id===id);modal('目标安排日程',`<p>${esc(g.title)}</p><label>开始<input id="boardWhen" type="datetime-local" value="${g.when||'2026-09-13T15:00'}"></label><label>结束<input id="boardEnd" type="datetime-local" value="2026-09-13T15:30"></label><label>类别<select id="boardCategory"><option>工作</option><option>家庭</option><option>事件</option></select></label><label>可选目的<input id="boardPurpose" placeholder="这件事想达到什么目的？"></label><div id="boardScheduleError"></div><button class="primary" onclick="boardScheduleCommit('${id}')">确认安排</button><p class="muted">排期不会把目标移出原看板，日程完成也不自动完成目标。</p>`)}
function boardScheduleCommit(id){const when=$('#boardWhen').value,end=$('#boardEnd').value;if(!when||!end||end<=when)return toast('结束时间应晚于开始时间。');const conflict=appState.tasks.some(t=>t.when&&new Date(t.when)<new Date(end)&&new Date(t.when).getTime()+30*60000>new Date(when))||boardState.goals.some(g=>g.id!==id&&g.when&&g.when<end&&g.end>when);if(conflict){$('#boardScheduleError').textContent='与已有安排冲突，请修改时间。';return}boardSnapshot();Object.assign(boardState.goals.find(g=>g.id===id),{when,end,category:$('#boardCategory').value,purpose:$('#boardPurpose').value,eventDone:false});closeDialog();render();toast('日程已确认，目标仍在原看板。')}
const v2Calendar=calendar;
calendar=function(compact=false){return v2Calendar(compact)+boardState.goals.filter(g=>g.when&&!g.deleted).map(g=>`<div class="timeline-event"><span class="mono">${esc(g.when.slice(11))}–${esc(g.end.slice(11))}</span><div><strong>${esc(g.title)}</strong><p class="meta">${g.category} · 关联目标 · ${g.eventDone?'日程已完成':'待执行'}</p></div><button onclick="boardState.goals.find(g=>g.id==='${g.id}').eventDone=!boardState.goals.find(g=>g.id==='${g.id}').eventDone;render()">${g.eventDone?'撤销执行':'完成日程'}</button><button onclick="boardSchedule('${g.id}')">编辑</button></div>`).join('')};
goals=function(){return horizonBoard()};
const v2Action=action;
action=function(){if(appState.actionTab!=='workspace')return v2Action();return `<div class="workspace fade">${header('CALENDAR + GOAL BOARD','工作台','时间安排与九个目标看板同步呈现。')}${chipTabs([['workspace','工作台'],['goals','目标'],['calendar','日程'],['priority','轻重缓急'],['matrix','要事矩阵']],appState.actionTab,'goAction')}<div class="work-v3"><section class="panel"><div class="row between"><h2>日历</h2><button onclick="goAction('calendar')">完整日历 ↗</button></div>${calendar(true)}</section><section class="panel">${horizonBoard(true)}</section></div><section class="panel"><div class="row between"><h2>独立待办与 PA 行动</h2><button onclick="newTask()">＋ 新建任务</button></div>${appState.tasks.map(taskCard).join('')}</section></div>`};
// Persist only display preferences. Goal fixtures deliberately reset on reload.
let railPref={width:160,collapsed:false};try{const p=JSON.parse(localStorage.getItem('osborn-pa-preview-layout-v3'));if(p&&Number.isFinite(p.width))railPref={width:Math.max(144,Math.min(240,p.width)),collapsed:p.collapsed===true}}catch{}
function railMax(view=window.innerWidth){return Math.max(144,Math.min(240,view-720))}
function railApply(){const available=window.innerWidth,automatic=available<864;const width=railPref.collapsed||automatic?56:Math.min(railPref.width,railMax());document.documentElement.style.setProperty('--rail-width',width+'px');document.body.classList.toggle('rail-collapsed',width===56);document.body.classList.toggle('rail-automatic',automatic);const grip=$('#railGrip');if(grip){grip.setAttribute('aria-valuenow',String(width));grip.setAttribute('aria-valuemin','56');grip.setAttribute('aria-valuemax',String(railMax()))}const toggle=$('#railToggle');if(toggle){toggle.textContent=width===56?'⇥':'⇤ '+width+'px · 收起';toggle.setAttribute('aria-label',width===56?'展开导航':'收起导航');toggle.setAttribute('aria-expanded',String(width!==56));toggle.title=automatic?'窗口较窄，已自动收起；放大窗口恢复偏好':toggle.getAttribute('aria-label')}}
function railSave(){try{localStorage.setItem('osborn-pa-preview-layout-v3',JSON.stringify(railPref))}catch{}railApply()}
function railSet(width){railPref.width=Math.max(144,Math.min(railMax(),width));railPref.collapsed=false;railSave()}
function railToggle(){railPref.collapsed=!railPref.collapsed;railSave()}
function railReset(){railPref={width:160,collapsed:false};railSave()}
function railKey(e){if(e.key==='Home'){e.preventDefault();railPref.collapsed=true;railSave()}else if(e.key==='End'){e.preventDefault();railSet(railMax())}else if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();railSet(railPref.width+(e.key==='ArrowRight'?8:-8))}else if(e.key==='Enter'){e.preventDefault();railToggle()}}
// Document listeners preserve a drag even if native pointer capture is unavailable.
let railDragCleanup = null;
function bindRailGrip(grip, rail) {
  if (railDragCleanup) railDragCleanup(true);
  grip.onpointerdown = event => {
    if (event.button !== 0 || event.isPrimary === false || window.innerWidth < 864) return;
    if (railDragCleanup) railDragCleanup(true);
    event.preventDefault();
    grip.focus({preventScroll: true});
    const previous = {...railPref};
    const pointerId = event.pointerId;
    const originX = event.clientX;
    const startWidth = rail.getBoundingClientRect().width ||
      Number.parseFloat(document.documentElement.style.getPropertyValue('--rail-width'));
    let ended = false;
    const matches = e => e.pointerId === pointerId;
    const move = e => {
      if (!matches(e)) return;
      e.preventDefault();
      railPref.width = Math.max(144, Math.min(railMax(), startWidth + e.clientX - originX));
      railPref.collapsed = false;
      railApply();
    };
    const finish = cancelled => {
      if (ended) return;
      ended = true;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', cancel);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', blur);
      grip.removeEventListener('lostpointercapture', cancel);
      railDragCleanup = null;
      document.body.classList.remove('rail-dragging');
      if (cancelled) railPref = previous;
      railSave();
      try { if (grip.hasPointerCapture?.(pointerId)) grip.releasePointerCapture(pointerId); } catch {}
    };
    const up = e => { if (matches(e)) finish(false); };
    const cancel = e => { if (matches(e)) finish(true); };
    const blur = () => finish(true);
    const key = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      }
    };
    railDragCleanup = finish;
    document.addEventListener('pointermove', move, {passive: false});
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel);
    document.addEventListener('keydown', key, true);
    window.addEventListener('blur', blur);
    grip.addEventListener('lostpointercapture', cancel);
    document.body.classList.add('rail-dragging');
    try { grip.setPointerCapture?.(pointerId); } catch { /* Document listeners stay active. */ }
  };
}

const v2Nav=navRender;
navRender=function(){v2Nav();const rail=$('.rail');rail.querySelectorAll('#railnav button,.bottom button').forEach((b,i)=>{const label=b.textContent.trim();b.title=label;b.setAttribute('aria-label',label);b.innerHTML=`<span class="nav-glyph" aria-hidden="true">${['◷','◫','▤','✧','⊞','◉','↻','♡','◷','⚙','↗'][i]||'·'}</span><span class="nav-label">${esc(label.replace(/^[◷◫▤✧⊞◷⚙↗]\s*/,''))}</span>`});if(!$('#railToggle'))rail.insertAdjacentHTML('afterbegin','<button id="railToggle" onclick="railToggle()"></button>');if(!$('#railGrip'))rail.insertAdjacentHTML('beforeend','<div id="railGrip" role="separator" tabindex="0" aria-label="调整侧栏宽度，左右键调宽，Home收起，Enter折叠或展开，双击复位" aria-orientation="vertical" ondblclick="railReset()" onkeydown="railKey(event)"></div>');const grip=$('#railGrip');bindRailGrip(grip,rail);railApply()};
window.addEventListener('resize',railApply);
if(!location.hash){state.page='action';appState.actionTab='goals'}render();
// Preserve the old "move to calendar and archive source" operation as an explicit choice.
const scheduleV3=boardSchedule,commitScheduleV3=boardScheduleCommit;
boardSchedule=function(id){scheduleV3(id);$('#boardPurpose').parentElement.insertAdjacentHTML('afterend','<label><input type="checkbox" id="purposeAsGoal"> 将填写的目的另建为今日目标（旧版能力）</label><label><input type="checkbox" id="archiveAfterSchedule"> 同时归档来源目标（旧版“移到日程”）</label><p class="muted">默认仅排期并保留目标；上面的选项保留旧版转移方式。归档不是完成。</p>')};
boardScheduleCommit=function(id){const create=$('#purposeAsGoal').checked,archive=$('#archiveAfterSchedule').checked,purpose=$('#boardPurpose').value.trim();if(create&&!purpose)return toast('请填写需要另建为目标的目的。');commitScheduleV3(id);if($('#dialog').open)return;if(archive)boardState.goals.find(g=>g.id===id).archived=true;if(create)boardState.goals.push({id:'bg'+boardState.sequence++,column:'today',title:purpose,status:'todo',done:false,archived:false,deleted:false,source:[...boardState.goals.find(g=>g.id===id).source],when:''});render()};
