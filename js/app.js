/* Точка входа: вкладки, загрузка файлов, проверки, страницы позиций, отчёт */
import { parseContractPdf, CONTRACT_PARSER_VERSION } from './pdf-contract.js?v=wide-units-1';
import { parseActWorkbook, ACT_PARSER_VERSION } from './xlsx-act.js?v=act-14col-1';
import { parseMarketWorkbook } from './xlsx-market.js';
import { compareAct } from './compare-act.js?v=strict-material-code-1';
import { compareMarket } from './compare-market.js';
import { exportActReport, exportMarketReport } from './report-export.js?v=export-name-1';
import { kvSet, kvGet, historyAdd } from './store.js';

const $ = id => document.getElementById(id);
const ACT_COMPARISON_VERSION = 8;
const SLICE = 200;

let state = {
  contract: null,   // { rows, meta, fileName }
  act: null,
  market: null,
  report: null,     // последний отчёт для вкладки «Отчет»: { kind, report, summary, tolerance }
  reportAct: null,  // сохранённые отчёты для статусов на страницах позиций
  reportMarket: null,
  showAll: { contract: false, act: false, market: false },
};

/* ── Тема ───────────────────────────────────────────────────── */

const savedTheme = localStorage.getItem('theme');
let theme = savedTheme || 'dark';
applyTheme(theme);
function applyTheme(t) {
  theme = t;
  document.documentElement.dataset.theme = t;
  $('theme-toggle').textContent = '◐';
  $('theme-toggle').title = t === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему';
  $('theme-toggle').setAttribute('aria-label', $('theme-toggle').title);
}
$('theme-toggle').addEventListener('click', () => {
  applyTheme(theme === 'dark' ? 'light' : 'dark');
  localStorage.setItem('theme', theme);
});

/* ── Вкладки ────────────────────────────────────────────────── */

const tabs = $('tabs');
tabs.addEventListener('click', e => {
  const btn = e.target.closest('button[data-tab]');
  if (!btn) return;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b === btn));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + btn.dataset.tab));
  renderPositionPages();
  if (btn.dataset.tab === 'report') renderReport();
  window.scrollTo(0,0);
});
function gotoTab(name) {
  tabs.querySelector(`[data-tab="${name}"]`).click();
}

for(const input of document.querySelectorAll('.upload input[type=file]')){
 const name=input.closest('.upload').querySelector('h2').textContent;
 input.setAttribute('aria-label',name);
 const replace=document.createElement('button');
 replace.type='button';replace.classList.add('ghost','su-replace');replace.hidden=true;replace.textContent='Заменить файл';
 replace.setAttribute('aria-label','Заменить файл · '+name);
 replace.onclick=()=>input.click();
 input.after(replace);
}
function setStatus(id, text, cls) {
  const input=$('file-'+id.split('-')[0]);
  if(input&&input.type==='file'){
    input.hidden=cls==='success';
    input.nextElementSibling.hidden=!input.hidden;
  }
  const el = $(id);
  const source=state[id.split('-')[0]];
  el.textContent = cls==='success'&&source?.fileName&&!text.includes(source.fileName)?source.fileName+' · '+text:text||'';
  el.className = 'status' + (cls ? ' ' + cls : '');
}

function setProgress(id, frac) {
  const el = $(id);
  if (frac == null) { el.style.display = 'none'; return; }
  el.style.display = 'block';
  el.firstElementChild.style.width = Math.round(frac * 100) + '%';
}

async function readFile(file) { return new Uint8Array(await file.arrayBuffer()); }

/* ── Статусная строка в шапке ───────────────────────────────── */

function renderStatusbar() {
  const el = $('statusbar');
  const parts = [];
  if (state.contract) {
    const m = state.contract.meta;
    parts.push(`ДОГОВОР: ${esc(state.contract.fileName)}`);
    parts.push(`${state.contract.rows.length} РАСЦЕНОК · СТР. ${m.startPage}–${m.endPage}`);
  }
  if (state.reportAct) {
    const good = state.reportAct.summary.totalErrors ? '' : ' good';
    const bad = state.reportAct.summary.totalErrors ? ' bad' : '';
    parts.push(`<b class="${good || bad}">КС-2: ${state.reportAct.summary.ok}/${state.reportAct.summary.ok + state.reportAct.summary.totalErrors}</b>`);
  }
  if (state.reportMarket) {
    const good = state.reportMarket.summary.totalErrors ? '' : ' good';
    const bad = state.reportMarket.summary.totalErrors ? ' bad' : '';
    parts.push(`<b class="${good || bad}">Мастер-каталог: ${state.reportMarket.summary.ok}/${state.reportMarket.summary.ok + state.reportMarket.summary.totalErrors}</b>`);
  }
  if (!parts.length) { el.hidden = true; return; }
  el.innerHTML = (state.contract?'<details class="fold42"><summary>Договор · '+state.contract.rows.length+' расц.</summary><div>'+parts.slice(0,2).join(' · ')+'</div></details>':'')+'<span>'+parts.slice(state.contract?2:0).join(' · ')+'</span>';
}

/* ── Бейджи статусов ────────────────────────────────────────── */

const BADGE_CLS = { 'ОК': 'ok', 'ТРЕБУЕТ ПРОВЕРКИ ДУБЛЯ': 'warn' };
function badgeHtml(status) {
  if (!status) return '<span class="badge dim">—</span>';
  const missing=status==='ШИФР НЕ НАЙДЕН'||status==='ПОЗИЦИЯ КП НЕ НАЙДЕНА'
  return `<span class="badge ${BADGE_CLS[status] || 'err'}${missing?' absent43':''}">${esc(status)}</span>`;
}
function rowCls(status) {
  return status === 'ОК' ? 'row-ok' : status === 'ТРЕБУЕТ ПРОВЕРКИ ДУБЛЯ' ? 'row-warn' : status ? 'row-err' : '';
}

/* ── Загрузка договора ──────────────────────────────────────── */

async function invalidateReports() {
  state.report = state.reportAct = state.reportMarket = null;
  await Promise.all([kvSet('report-act', null), kvSet('report-market', null)]);
  $('empty-state').style.display = '';
  $('report-table').style.display = 'none';
  $('summary').innerHTML = ''; $('quick-filter').hidden=true;for(const id of ['v3-score','v3-query','su-pager'])document.getElementById(id)?.remove(); $('report-cards').replaceChildren();
}

async function invalidateActReport() {
  state.reportAct = null;
  await kvSet('report-act', null);
  if (state.report?.kind === 'act') {
    state.report = null;
    $('empty-state').style.display = '';
    $('report-table').style.display = 'none';
    $('summary').innerHTML = ''; $('quick-filter').hidden=true;for(const id of ['v3-score','v3-query','su-pager'])document.getElementById(id)?.remove(); $('report-cards').replaceChildren();
  }
}

$('file-contract').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  setStatus('contract-status', 'Разбор PDF...', '');
  setProgress('contract-progress', 0.02);
  try {
    const data = await readFile(file);
    const { rows, meta } = await parseContractPdf(data, (msg, frac) => {
      setStatus('contract-status', msg);
      if (frac != null) setProgress('contract-progress', frac);
    });
    state.contract = { rows, meta, fileName: file.name };
    await kvSet('contract', state.contract);document.getElementById('contract-meta').title='Сохранено · '+new Date().toLocaleTimeString('ru-RU');
    await invalidateReports();
    setProgress('contract-progress', null);
    setStatus('contract-status', `Загружено ${rows.length} договорных расценок СМР (страницы ${meta.startPage}–${meta.endPage}).`, 'success');
    $('contract-meta').textContent = `Всего страниц PDF: ${meta.pages}`;
    renderPositionPages();
    renderStatusbar();
    gotoTab('contract');
  } catch (err) {
    setProgress('contract-progress', null);
    setStatus('contract-status', 'Не удалось загрузить договор из PDF.\n' + err.message, 'error');
  }
});

/* ── Загрузка КС-2 ──────────────────────────────────────────── */

$('file-act').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  setStatus('act-status', 'Разбор Excel...');
  try {
    const parsed = parseActWorkbook(await readFile(file));
    state.act = { ...parsed, fileName: file.name };
    await kvSet('act', state.act);document.getElementById('act-meta').title='Сохранено · '+new Date().toLocaleTimeString('ru-RU');
    await invalidateActReport();
    setStatus('act-status', `Акт загружен: ${parsed.rows.length} позиций (лист «${parsed.meta.sheet}»), пропущено строк: ${parsed.meta.skipped}.`, 'success');
    $('act-meta').textContent = `Колонки: обоснование — ${parsed.meta.cols.code}, наименование — ${parsed.meta.cols.name}, ед.изм. — ${parsed.meta.cols.unit}, цена — ${parsed.meta.cols.price}; первая строка данных: ${parsed.meta.headerRow}`;
    renderPositionPages();
    renderStatusbar();
  } catch (err) {
    setStatus('act-status', 'Ошибка загрузки акта: ' + err.message, 'error');
  }
});

/* ── Загрузка Мастер-каталога ───────────────────────────────── */

$('file-market').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  setStatus('market-status', 'Разбор Excel...');
  try {
    const parsed = parseMarketWorkbook(await readFile(file));
    state.market = { ...parsed, fileName: file.name };
    await kvSet('market', state.market);document.getElementById('market-meta').title='Сохранено · '+new Date().toLocaleTimeString('ru-RU');
    setStatus('market-status', `Мастер-каталог загружен: ${parsed.rows.length} позиций (лист «${parsed.meta.sheet}»), пропущено строк: ${parsed.meta.skipped}.`, 'success');
    renderPositionPages();
    renderStatusbar();
  } catch (err) {
    setStatus('market-status', 'Ошибка загрузки Мастер-каталога: ' + err.message, 'error');
  }
});

/* ── Проверки ───────────────────────────────────────────────── */

async function runCheck(kind) {
  if (!state.contract) { alert('Сначала загрузите договор из PDF.'); gotoTab('check'); return; }
  if (state.contract.meta.parserVersion !== CONTRACT_PARSER_VERSION) { alert('Обновлён разбор строк PDF. Загрузите исходный договор повторно и выполните сверку заново.'); gotoTab('check'); return; }
  if (kind === 'act' && !state.act) { alert('Сначала загрузите файл КС-2.'); return; }
  if (kind === 'market' && !state.market) { alert('Сначала загрузите файл Мастер-каталога.'); return; }

  const tolerance = parseFloat($('tolerance').value) || 0;
  if (kind === 'act' && state.act.meta.parserVersion !== ACT_PARSER_VERSION) { alert('Обновлён импорт позиций КС-2. Загрузите исходный Excel повторно и выполните сверку заново.'); gotoTab('check'); return; }
  const res = kind === 'act'
    ? compareAct(state.contract.rows, state.act.rows, tolerance)
    : compareMarket(state.contract.rows, state.market.rows, tolerance);
  const stored = { kind, report: res.report, summary: res.summary, tolerance,
    comparisonVersion: kind === 'act' ? ACT_COMPARISON_VERSION : undefined };
  state.report = stored;
  if (kind === 'act') { state.reportAct = stored; await kvSet('report-act', stored); }
  else { state.reportMarket = stored; await kvSet('report-market', stored); }
  await historyAdd({ kind, tolerance, ok: res.summary.ok, errors: res.summary.totalErrors, contract: state.contract.fileName });
  renderPositionPages();
  renderStatusbar();
  renderReport();
  gotoTab('report');
}
$('btn-check-act').addEventListener('click', () => runCheck('act'));
$('btn-check-market').addEventListener('click', () => runCheck('market'));

/* ── Вкладка «Отчет» ────────────────────────────────────────── */

const CHIP_KEYS_ACT = [
  ['ОК', 'ok'], ['Цена выше договорной', 'priceTooHigh'], ['Не найдено в договоре', 'codeNotFound'],
  ['Не совпадает ед. изм.', 'unitMismatch'], ['Цена не распознана', 'priceUnreadable'],
  ['Неоднозначный дубль', 'ambiguous'], ['Отсутствует шифр', 'missingCode'],
  ['Отсутствует ед. изм.', 'missingUnit'], ['Отсутствует наименование', 'missingName'], ['Всего ошибок', 'totalErrors'],
];
const CHIP_KEYS_MARKET = [
  ['ОК', 'ok'], ['Цена не равна договорной', 'priceNotEqual'], ['Шифр не найден', 'codeNotFound'],
  ['Цена не распознана', 'priceUnreadable'], ['Неоднозначный дубль', 'ambiguous'], ['Всего ошибок', 'totalErrors'],
];

const review41=new WeakMap()
function renderReport() {
  document.querySelector('#su-pager')?.remove();const rep = state.report;
  document.querySelector('#v3-score')?.remove()
 if (!rep) return;
  const { kind, report, summary, tolerance } = rep;
  $('empty-state').style.display = 'none';
  $('report-table').style.display = '';
  const chips = kind === 'act' ? CHIP_KEYS_ACT : CHIP_KEYS_MARKET;
  $('summary').innerHTML =
    `<span class="chip">Правило цены: ${kind === 'act' ? 'цена в акте &lt;= цена по договору' : 'цена Мастер-каталога = цена по договору'}</span>` +
    `<span class="chip">Допуск: ${tolerance}</span>` +
    chips.filter(([,key])=>summary[key]>0).map(([label, key]) => `<span class="chip ${key === 'ok' ? 'ok' : key === 'totalErrors' ? 'err' : ''}">${label}: ${summary[key] ?? 0}</span>`).join('');

  const zero=chips.filter(([,key])=>!summary[key]);
  if(zero.length)$('summary').insertAdjacentHTML('beforeend','<details><summary>Все статусы</summary>'+zero.map(([label])=>'<span class="chip">'+label+': 0</span>').join(' ')+'</details>');
  const filter = $('status-filter').value;
  const errors=report.filter(r=>r.status!=='ОК').length;
  $('quick-filter').hidden=false;
  $('quick-filter').querySelector('strong').innerHTML='<span class="su-chip">Проверено '+report.length+'</span> <span class="su-chip su-done">Совпало '+(report.length-errors)+'</span> <span class="su-chip su-mark">Замечаний '+errors+' из '+report.length+'</span>';
  const quick=$('errors-only');
  quick.hidden=!errors&&!filter;
  quick.textContent=filter==='errors'||!errors?'Все позиции ('+report.length+')':'Показать замечания ('+errors+')';
  quick.onclick=()=>{$('status-filter').value=filter==='errors'||!errors?'':'errors';renderReport()};
  let query=$('v3-query')
 if(!query){
 query=document.createElement('input');query.type='search';query.id='v3-query';query.className='v3-input';query.placeholder='Шифр или наименование расценки';query.ariaLabel=query.placeholder;query.oninput=renderReport;$('quick-filter').before(query)}
 const q=query.value.trim().toLowerCase()
 const good=report.length-errors,percent=report.length?100*good/report.length:0
 const score=v3bars('Сверка · '+(report.length?percent.toLocaleString('ru-RU',{maximumFractionDigits:2})+'% совпадений':'нет позиций'),[['Совпадает',good],['Требует проверки',errors]],'',report.length)
 score.id='v3-score';query.before(score)
 const info=document.createElement('small');info.textContent='Разница за единицу = договор − проверяемая цена. ';score.append(info)
 const tiles=document.createElement('div');tiles.className='iv-grid'
 const missing=report.filter(r=>['ШИФР НЕ НАЙДЕН','ПОЗИЦИЯ КП НЕ НАЙДЕНА'].includes(r.status)).length
 for(const [label,n,value] of [['Совпало',good,'ОК'],['Все замечания',errors,'errors'],['Из них не найдено',missing,'not-found']]){
 const btn=document.createElement('button');btn.type='button';btn.className='iv-btn';btn.textContent=label+' · '+n;btn.setAttribute('aria-pressed',String(filter===value));btn.disabled=!n
 btn.onclick=()=>{$('status-filter').value=filter===value?'':value;renderReport()};tiles.append(btn)
 }
 score.append(tiles)
 if(!errors&&report.length){
 const ok=document.createElement('div');ok.className='pro41 p41-note';ok.textContent='✓ Проверка завершена. Все '+report.length+' позиций прошли сверку с заданным допуском.';score.append(ok)
 }

 const visible = report.filter(r=>!q||[r.code,r.name,r.contractName].join(' ').toLowerCase().includes(q)).filter(r => !filter || (filter === 'errors'
    ? r.status !== 'ОК'
    : filter === 'not-found'
      ? r.status === 'ШИФР НЕ НАЙДЕН' || r.status === 'ПОЗИЦИЯ КП НЕ НАЙДЕНА'
      : r.status === filter));
  const shown=document.createElement('small');shown.textContent='В выборке · '+visible.length+' из '+report.length;score.append(shown)
 const cols = kind === 'act'
    ? [['Строка акта', r => r.actRow], ['Шифр', r => r.code], ['Наименование в акте', r => r.name], ['Ед. изм.', r => r.unit],
       ['Цена в акте', r => fmtNum(r.actPrice), 'num'], ['Статус', r => r.status], ['Комментарий', r => r.note],
       ['Позиция договора', r => r.contractPrintedRow ?? r.contractRow], ['Цена по договору', r => fmtNum(r.contractPrice), 'num'],
       ['Разница', r => fmtNum(r.diff), 'num'], ['Дублей', r => r.duplicates]]
    : [['Строка Мастер-каталога', r => r.marketRow], ['Шифр', r => r.code], ['Наименование', r => r.name],
       ['Цена', r => fmtNum(r.marketPrice), 'num'], ['Статус', r => r.status], ['Комментарий', r => r.note],
       ['Строка договора', r => r.contractRow], ['Наименование в договоре', r => r.contractName],
       ['Цена по договору', r => fmtNum(r.contractPrice), 'num'], ['Разница', r => fmtNum(r.diff), 'num'], ['Дублей', r => r.duplicates]];

  const table = $('report-table');
 document.querySelector('#su-pager')?.remove()
 if(visible.some(r=>r.status!=='ОК')){
 const pager=document.createElement('div');pager.id='su-pager';pager.className='su-screen su-track'
 pager.innerHTML='<button type="button" aria-label="Предыдущее замечание">←</button><span>По замечаниям</span><button type="button" aria-label="Следующее замечание">→</button>'
 let current=-1
 pager.querySelectorAll('button').forEach((btn,i)=>btn.onclick=()=>{
 const rows=Array.from(document.querySelectorAll('#report-cards .row-err,#report-cards .row-warn,#report-table tr.row-err,#report-table tr.row-warn')).filter(x=>x.getClientRects().length)
 if(!rows.length)return
 current=(current<0?(i?0:rows.length-1):(current+(i?1:-1)+rows.length)%rows.length)
 const row=rows[current];row.scrollIntoView({block:'center',inline:'nearest'});row.classList.add('su-alert');setTimeout(()=>row.classList.remove('su-alert'),1800)
 pager.querySelector('span').textContent='Замечание '+(current+1)+' из '+rows.length;pager.classList.add('pointing42')})
 $('quick-filter').after(pager)
 const list=visible.filter(x=>x.status!=='ОК')
 let seen=review41.get(rep)
 if(!seen){seen=new Set();review41.set(rep,seen)}
 const launch=document.createElement('button');launch.className='iv-btn';launch.type='button'
 const label=()=>{launch.textContent='Разбор · '+list.filter(r=>seen.has(r)).length+' из '+list.length}
 pager.querySelector("span").setAttribute("aria-live","polite");label();launch.classList.add("review42");pager.append(launch)
 launch.onclick=()=>{
 let i=current<0?Math.max(0,list.findIndex(x=>!seen.has(x))):current%list.length
 const modal=document.createElement('dialog');modal.className='iv-modal pro41';modal.ariaLabel='Разбор замечаний'
 const paint=()=>{
 const r=list[i],a=kind==='act',contract=state.contract?.rows.find(x=>x.row===r.contractRow)
 const money=n=>n==null?'—':esc(fmtNum(n))+' ₽'
 modal.innerHTML='<div class="iv-row"><strong>Замечание '+(i+1)+' из '+list.length+'</strong><button class="iv-btn" type="button">Закрыть</button></div><h3>'+esc(r.code||'Без шифра')+'</h3><div>'+esc(r.name||'')+'</div><div class="iv-grid"><div class="iv-tile"><small>'+(a?'Акт':'Каталог')+' · № '+esc(a?r.actRow:r.marketRow)+'</small><strong class="v3-hot">'+money(a?r.actPrice:r.marketPrice)+'</strong><small>'+esc(r.unit||'')+'</small></div><div class="iv-tile"><small>Договор · '+esc(contract?.printedRow??r.contractRow??'—')+'</small><strong>'+money(r.contractPrice)+'</strong><small>'+esc(contract?.unit||'')+'</small></div></div><div class="p41-note">'+badgeHtml(r.status)+'<br>'+esc(r.note||'')+'</div><p>Разница за единицу · '+money(r.diff)+'</p><small>Отметки действуют до перезагрузки. Результат сверки остаётся прежним.</small><div class="p41-tools"></div>'
 modal.querySelector('button').onclick=()=>modal.close()
 const reason=modal.querySelector('.p41-note'),heading=modal.querySelector('h3')
 heading.after(reason)
 const prices=modal.querySelector('.iv-grid')
 prices.classList.add('prices44')
 if(list.length>5){
 const pick=document.createElement('select');pick.setAttribute('aria-label','Перейти к замечанию')
 list.forEach((row,n)=>pick.add(new Option((n+1)+' · '+(row.code||'Без шифра')+' · '+row.status,String(n))))
 pick.selectedIndex=i
 pick.onchange=()=>{i=pick.selectedIndex;paint();modal.scrollTop=0;modal.querySelector('select').focus()}
 heading.before(pick)
 }
 const act=(txt,fn)=>{const b=document.createElement('button');b.type='button';b.className='iv-btn';b.textContent=txt;b.onclick=fn;modal.lastChild.append(b);return b}
 if(contract)act('К позиции договора',()=>{
 modal.close();state.showAll.contract=true;gotoTab('contract');renderContractPage()
 const row=$('table-contract').tBodies[0]?.rows[state.contract.rows.indexOf(contract)]
 if(row){row.tabIndex=-1;row.focus({preventScroll:true});row.scrollIntoView({block:'center',inline:'nearest'});row.classList.add('su-alert');setTimeout(()=>row.classList.remove('su-alert'),2400)}
 })
 const mark=act('Просмотрено',()=>{if(seen.has(r))seen.delete(r);else seen.add(r);mark.setAttribute('aria-pressed',String(seen.has(r)));mark.textContent=seen.has(r)?'✓ Просмотрено':'Просмотрено';label()})
 mark.setAttribute('aria-pressed',String(seen.has(r)));if(seen.has(r))mark.textContent='✓ Просмотрено'
 for(const [text,step] of [['Назад',-1],['Далее',1]])act(text,()=>{i+=step;paint();modal.scrollTop=0;modal.querySelector('button').focus()}).disabled=!list[i+step]
 current=i
 }
 paint();document.body.append(modal);modal.onclose=()=>modal.remove();modal.showModal()
 }}
 
  $('report-cards').innerHTML=visible.map(r=>{
    const money=v=>v==null?'—':esc(fmtNum(v))+' ₽';
    return `<article class="compare-card ${rowCls(r.status)}"><b>№ ${esc(kind==='act'?r.actRow:r.marketRow)} · ${esc(r.code)}</b>
    <div>${badgeHtml(r.status)}</div>
    <div class="price-pair ${r.status!=='ОК'?'v3-diff':''}"><span>${kind==='act'?'В акте':'В каталоге'}<strong>${money(kind==='act'?r.actPrice:r.marketPrice)}</strong></span>
    <span>В договоре<strong>${money(r.contractPrice)}</strong></span></div>
    <p class="${r.status!=='ОК'?'v3-hot':''}">Разница · ${money(r.diff)}</p>
    <details><summary>Описание и сверка</summary>${cols.filter(([key])=>!['Статус','Шифр','Цена','Цена в акте','Цена по договору','Разница'].includes(key)).map(([key,get])=>'<p><b>'+key+'</b> '+esc(get(r))+'</p>').join('')}</details></article>`;
  }).join('')||'<p>По выбранному фильтру позиций нет.</p>';
  table.innerHTML = '<thead><tr>' + cols.map(([h]) => `<th>${h}</th>`).join('') + '</tr></thead>' +
    '<tbody>' + visible.map(r => {
      const cls = rowCls(r.status);
      return `<tr class="${cls}">` + cols.map(([h, get, cls2]) => {
        if(r.status!=='ОК'&&['Цена в акте','Цена по договору','Цена','Разница'].includes(h))return '<td class="num v3-hot">'+esc(get(r))+'</td>'
        if (h === 'Статус') return `<td class="status-cell">${badgeHtml(r.status)}</td>`;
        if (h === 'Шифр') return `<td class="code-cell">${esc(get(r))}</td>`;
        return `<td${cls2 ? ` class="${cls2}"` : ''}>${esc(get(r))}</td>`;
      }).join('') + '</tr>';
    }).join('') + '</tbody>';
}
$('status-filter').addEventListener('change', renderReport);

/* ── Страницы позиций: Договор / КС-2 / Мастер-каталог ──────── */

function statusMapOf(rep, rowKey) {
  const map = new Map();
  if (rep) for (const r of rep.report) map.set(r[rowKey], r);
  return map;
}

function chipRow(items) {
  return items.map(([label, n, cls]) => `<span class="chip ${cls || ''}">${label}: ${n}</span>`).join('');
}

function renderContractPage() {
  const c = state.contract;
  const empty = $('contract-empty'), table = $('table-contract'), more = $('btn-contract-more');
  if (!c) { empty.style.display = ''; table.style.display = 'none'; more.hidden = true; $('contract-info').innerHTML = ''; $('contract-chips').innerHTML = ''; return; }
  empty.style.display = 'none'; table.style.display = '';

  const m = c.meta;
  $('contract-info').innerHTML = '<h3>Сведения о договоре</h3><dl>' +
    `<div><dt>Файл</dt><dd>${esc(c.fileName)}</dd></div>` +
    `<div><dt>Всего страниц PDF</dt><dd>${m.pages}</dd></div>` +
    `<div><dt>Страницы приложения расценок</dt><dd>${m.startPage}–${m.endPage}</dd></div>` +
    `<div><dt>Распознано расценок</dt><dd>${c.rows.length}</dd></div></dl>`;

  const actMap = statusMapOf(state.reportAct, 'contractRow');
  const mktMap = statusMapOf(state.reportMarket, 'contractRow');
  let actMentioned = 0, mktMentioned = 0;
  for (const r of c.rows) { if (actMap.has(r.row)) actMentioned++; if (mktMap.has(r.row)) mktMentioned++; }
  const mentioned = new Set([...actMap.keys(), ...mktMap.keys()].filter(k => k != null));
  $('contract-chips').innerHTML = chipRow([
    ['Всего строк', c.rows.length],
    ['Упомянуты КС-2', actMentioned, actMentioned ? 'ok' : ''],
    ['Упомянуты Мастер-каталогом', mktMentioned, mktMentioned ? 'ok' : ''],
    ['Без упоминаний', c.rows.length - mentioned.size],
  ]);

  const rows = state.showAll.contract ? c.rows : c.rows.slice(0, SLICE);
  more.hidden = rows.length >= c.rows.length;
  more.textContent = `Показать все ${c.rows.length}`;
  table.innerHTML = '<thead><tr><th>№</th><th>Шифр</th><th>Наименование</th><th>Ед. изм.</th><th>Цена, руб</th><th>КС-2</th><th>Мастер-каталог</th></tr></thead><tbody>' +
    rows.map(r => {
      const a = actMap.get(r.row), mk = mktMap.get(r.row);
      const st = a ? a.status : (mk ? mk.status : '');
      return `<tr class="${rowCls(st)}"><td class="code-cell">${r.printedRow ?? r.row}</td><td class="code-cell">${esc(r.code)}</td><td>${esc(r.name)}</td>` +
        `<td class="code-cell">${esc(r.unit)}</td><td class="num">${fmtNum(r.price)}</td>` +
        `<td class="status-cell">${badgeHtml(a ? a.status : '')}</td><td class="status-cell">${badgeHtml(mk ? mk.status : '')}</td></tr>`;
    }).join('') + '</tbody>';
}

function renderActPage() {
  const a = state.act;
  const empty = $('act-empty'), table = $('table-act'), more = $('btn-act-more');
  if (!a) { empty.style.display = ''; table.style.display = 'none'; more.hidden = true; $('act-info').innerHTML = ''; $('act-chips').innerHTML = ''; $('act-hint').hidden = true; return; }
  empty.style.display = 'none'; table.style.display = '';

  const m = a.meta;
  $('act-info').innerHTML = '<h3>Сведения о КС-2</h3><dl>' +
    `<div><dt>Файл</dt><dd>${esc(a.fileName)}</dd></div>` +
    `<div><dt>Лист</dt><dd>${esc(m.sheet)}</dd></div>` +
    `<div><dt>Колонки (обоснование/наименование/ед./цена)</dt><dd>${m.cols.code} / ${m.cols.name} / ${m.cols.unit} / ${m.cols.price}</dd></div>` +
    `<div><dt>Первая строка данных</dt><dd>${m.headerRow}</dd></div>` +
    `<div><dt>Загружено позиций</dt><dd>${a.rows.length}</dd></div>` +
    `<div><dt>Пропущено строк</dt><dd>${m.skipped}</dd></div></dl>`;

  const rep = state.reportAct;
  $('act-hint').hidden = !!rep;
  const map = statusMapOf(rep, 'actRow');
  let ok = 0, err = 0;
  if (rep) { ok = rep.summary.ok; err = rep.summary.totalErrors; }
  $('act-chips').innerHTML = rep ? chipRow([['ОК', ok, 'ok'], ['Ошибок', err, err ? 'err' : '']]) : '';

  const rows = state.showAll.act ? a.rows : a.rows.slice(0, SLICE);
  more.hidden = rows.length >= a.rows.length;
  more.textContent = `Показать все ${a.rows.length}`;
  table.innerHTML = '<thead><tr><th>№</th><th>Шифр</th><th>Наименование</th><th>Ед. изм.</th><th>Цена, руб</th><th>Статус сверки</th><th>Комментарий</th></tr></thead><tbody>' +
    rows.map(r => {
      const it = map.get(r.row);
      const st = it ? it.status : '';
      return `<tr class="${rowCls(st)}"><td class="code-cell">${r.row}</td><td class="code-cell">${esc(r.code)}</td><td>${esc(r.name)}</td>` +
        `<td class="code-cell">${esc(r.unit)}</td><td class="num">${fmtNum(r.price)}</td>` +
        `<td class="status-cell">${badgeHtml(it ? it.status : '')}</td><td>${it ? esc(it.note) : ''}</td></tr>`;
    }).join('') + '</tbody>';
}

function renderMarketPage() {
  const mk = state.market;
  const empty = $('market-empty'), table = $('table-market'), more = $('btn-market-more');
  if (!mk) { empty.style.display = ''; table.style.display = 'none'; more.hidden = true; $('market-info').innerHTML = ''; $('market-chips').innerHTML = ''; $('market-hint').hidden = true; return; }
  empty.style.display = 'none'; table.style.display = '';

  const m = mk.meta;
  $('market-info').innerHTML = '<h3>Сведения о Мастер-каталоге</h3><dl>' +
    `<div><dt>Файл</dt><dd>${esc(mk.fileName)}</dd></div>` +
    `<div><dt>Лист</dt><dd>${esc(m.sheet)}</dd></div>` +
    `<div><dt>Колонки (шифр/наименование/цена)</dt><dd>${m.cols.code} / ${m.cols.name} / ${m.cols.price}</dd></div>` +
    `<div><dt>Загружено позиций</dt><dd>${mk.rows.length}</dd></div>` +
    `<div><dt>Пропущено строк</dt><dd>${m.skipped}</dd></div></dl>`;

  const rep = state.reportMarket;
  $('market-hint').hidden = !!rep;
  const map = statusMapOf(rep, 'marketRow');
  let ok = 0, err = 0;
  if (rep) { ok = rep.summary.ok; err = rep.summary.totalErrors; }
  $('market-chips').innerHTML = rep ? chipRow([['ОК', ok, 'ok'], ['Ошибок', err, err ? 'err' : '']]) : '';

  const rows = state.showAll.market ? mk.rows : mk.rows.slice(0, SLICE);
  more.hidden = rows.length >= mk.rows.length;
  more.textContent = `Показать все ${mk.rows.length}`;
  table.innerHTML = '<thead><tr><th>№</th><th>Шифр</th><th>Наименование</th><th>Цена, руб</th><th>Статус сверки</th><th>Комментарий</th></tr></thead><tbody>' +
    rows.map(r => {
      const it = map.get(r.row);
      const st = it ? it.status : '';
      return `<tr class="${rowCls(st)}"><td class="code-cell">${r.row}</td><td class="code-cell">${esc(r.code)}</td><td>${esc(r.name)}</td>` +
        `<td class="num">${fmtNum(r.price)}</td>` +
        `<td class="status-cell">${badgeHtml(it ? it.status : '')}</td><td>${it ? esc(it.note) : ''}</td></tr>`;
    }).join('') + '</tbody>';
}

function renderPositionPages() {
  renderContractPage();
  renderActPage();
  renderMarketPage();
}

$('btn-contract-more').addEventListener('click', () => { state.showAll.contract = true; renderContractPage(); });
$('btn-act-more').addEventListener('click', () => { state.showAll.act = true; renderActPage(); });
$('btn-market-more').addEventListener('click', () => { state.showAll.market = true; renderMarketPage(); });

/* ── Утилиты ────────────────────────────────────────────────── */

function fmtNum(v) { return v == null ? '' : Number(v).toLocaleString('ru-RU', { minimumFractionDigits: 2 }); }
function esc(v) { return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;'); }

$('btn-export').addEventListener('click', () => {
  if (!state.report) { alert('Сначала выполните проверку.'); return; }
  if (state.report.kind === 'act') exportActReport(state.report.report, state.report.summary, state.report.tolerance, state.act);
  else exportMarketReport(state.report.report, state.report.summary, state.report.tolerance);
});

/* ── Восстановление последнего состояния ────────────────────── */

(async () => {
  for (const key of ['contract', 'act', 'market']) {
    const v = await kvGet(key);
    if (v) {
      state[key] = v;
      const label = key === 'contract' ? 'contract-status' : key + '-status';
      setStatus(label, `Загружено ранее: ${v.fileName} (${v.rows.length} позиций).`, 'success');
    }
  }
  for (const key of ['report-act', 'report-market']) {
    const v = await kvGet(key);
    if (v) {
      if (key === 'report-act' && v.comparisonVersion !== ACT_COMPARISON_VERSION) {
        await kvSet(key, null);
        setStatus('act-status', 'Правила сопоставления обновлены. Повторите сверку КС-2 для актуального отчёта.', 'success');
        continue;
      }
      if (key === 'report-act') state.reportAct = v; else state.reportMarket = v;
      if (!state.report) state.report = v;
    }
  }
  if (state.contract && state.contract.meta.parserVersion !== CONTRACT_PARSER_VERSION) {
    await invalidateReports();
    setStatus('contract-status', 'Обновлён разбор строк PDF. Загрузите исходный договор повторно и выполните сверку заново. Сохранённые исходные данные оставлены.', 'error');
  }
  if (state.act && state.act.meta.parserVersion !== ACT_PARSER_VERSION) {
    await invalidateActReport();
    setStatus('act-status', 'Обновлён импорт позиций КС-2. Загрузите исходный Excel повторно и выполните сверку заново. Сохранённые исходные данные оставлены.', 'error');
  }
  renderPositionPages();
  renderStatusbar();
  if (state.report) renderReport();
})();


// INSAFIN 21.12.2026 • local UI only
;(()=>{
 const init=()=>{
 const app='ks2', theme=document.querySelector('#theme,#theme-toggle,#visual-theme')
 if(!theme||document.querySelector('#suite-info'))return
 const b=document.createElement('button');b.type='button';b.id='suite-info';b.innerHTML='<span aria-hidden="true">?</span>';theme.before(b)
 const panel=document.createElement('dialog');panel.id='suite-panel';panel.setAttribute('aria-labelledby','suite-title')
 panel.innerHTML='<form method="dialog"><button aria-label="Закрыть" type="submit">×</button></form><small>INSAFIN 4.4 · 22.12.2026</small><h2 id="suite-title">О приложении</h2><h3>Как работать</h3><p>Загрузите договор PDF и акт или каталог Excel. Выберите проверку, откройте замечания и сопоставьте их со строками договора.</p><h3>Связь и доступ</h3><p id="suite-state"></p><p id="suite-access"></p><p id="suite-saved"></p><button type="button" id="suite-update">Проверить обновления</button><p role="status" id="suite-message"></p><small>Разработчик · Сафин Инсаф Фидаэлевич </small>'
 document.body.append(panel)
 const guide=document.createElement('ol');guide.className='iv-guide'
 for(const txt of ["Загрузите договор и выберите акт или каталог.", "Запустите проверку. Для просмотра расхождений откройте замечания.", "Сверьте единицы измерения и цены перед экспортом."]){const item=document.createElement('li');item.textContent=txt;guide.append(item)}
 const sub=panel.querySelector('h3')
 if(sub){sub.textContent='Три шага';if(sub.nextElementSibling?.tagName==='P')sub.nextElementSibling.remove();sub.after(guide)}else panel.append(guide)
 const el=id=>panel.querySelector('#suite-'+id)
 const status=()=>{b.dataset.online=String(navigator.onLine);b.title=b.ariaLabel='Справка и доступ · '+(navigator.onLine?'сеть подключена':'без сети');el('state').textContent=(navigator.onLine?'Сеть подключена':'Без сети')+' · '+(navigator.serviceWorker?.controller?'страницу обслуживает сервис-воркер':'автономная копия пока не подтверждена')}
 const sync=()=>{b.classList.toggle('iv-disconnected',!navigator.onLine)}
 sync();addEventListener('offline',sync);addEventListener('online',sync)
 status();navigator.serviceWorker?.addEventListener('controllerchange',status);addEventListener('online',status);addEventListener('offline',status)
 b.onclick=()=>{status();el('access').textContent=document.querySelector('#access-status,#offline-status')?.textContent?.trim()||'Вход через Cloudflare Access. Срок подписки приложению не передаётся.';el('saved').textContent=app==='gnb'?'Сохраните расчёт в Excel.':'Для переноса данных используйте экспорт. Не очищайте данные сайта.';panel.showModal()}
 const notify=()=>{b.dataset.update='yes';b.title=b.ariaLabel='Справка и доступ · доступно обновление';el('message').textContent='Версия обновляется. Сохраните работу и откройте приложение заново.'}
 navigator.serviceWorker?.addEventListener('controllerchange',()=>{if(controlled)notify();status()})
 const controlled=!!navigator.serviceWorker?.controller
 el('update').onclick=async()=>{try{const reg=await navigator.serviceWorker?.getRegistration();if(!reg)throw Error();await reg.update();if(reg.installing||reg.waiting||b.dataset.update)notify();else el('message').textContent='Новых версий нет.'}catch{el('message').textContent='Проверка недоступна. Проверьте соединение и вход.'}}
 }
 if(document.readyState!=='complete')document.addEventListener('DOMContentLoaded',init);init()
})()
function suiteUndo(label,restore){
 document.querySelector('#suite-undo')?.remove()
 const box=document.createElement('div'),action=document.createElement('button')
 box.id='suite-undo';box.role='status';box.textContent=label;action.type='button';action.textContent='Вернуть'
 box.append(action);document.body.append(box)
 action.onclick=async()=>{action.disabled=true;try{if(await restore()===false)box.textContent='Исходные данные изменились. Возврат недоступен.';else box.remove()}catch{box.textContent='Не удалось восстановить запись'}}
 setTimeout(()=>box.remove(),20000)
}


function v3bars(title,entries,unit='',max=0){
 const box=document.createElement('section');box.className='v3-box'
 const h=document.createElement('h3');h.textContent=title;box.append(h)
 const bars=document.createElement('div');bars.className='v3-bars';box.append(bars)
 const limit=max||Math.max(1,...entries.map(x=>Math.abs(x[1])||0))
 for(const [label,n] of entries){
 const row=document.createElement('div');row.className='v3-bar'
 const caption=document.createElement('span'),val=document.createElement('b'),bar=document.createElement('i')
 caption.textContent=label;val.textContent=Number.isFinite(n)?n.toLocaleString('ru-RU',{maximumFractionDigits:2})+(unit?' '+unit:''):'—'
 bar.style.setProperty('--ratio',Math.min(100,100*Math.abs(n||0)/limit)+'%');if(n<0)val.className='v3-hot'
 row.append(caption,val,bar);bars.append(row)
 }
 return box
}

