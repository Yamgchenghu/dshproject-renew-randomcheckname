// 随机点名系统 —— 界面与交互。
//
// 【和原版的关系】原版 pygame 是 50FPS 的主循环 + 每帧重绘整屏；
//   网页不需要那样，滚动只用 requestAnimationFrame 推进一个数字，
//   其余界面变化都是事件驱动。抽取逻辑本身与 core.js 完全一致。

import {
  SetMode, MODE_LABEL, computeSet, parseRoster, eligiblePool,
  pickCandidate, rebuildPool, setOpSummary, rollTick, applyAvoid, ROLL,
} from './core.js';

const VERSION = 'v2.2.0';

// 滚动一格的视觉高度：名字行高。位移走满这个距离就绕回，接上下一个名字。
const LINE_H = 84;
const DEV_UNLOCK_CLICKS = 7;

// ---------------------------------------------------------------- 状态

const state = {
  lang: 'CN',
  classes: [],            // [{name, students:[]}]
  curIndex: 0,
  cmpIndex: -1,
  mode: SetMode.NONE,

  avoid: false,           // 避重：中签者移出池
  guard: false,           // 规避：把某些人排除
  guardName: '',
  spec: false,            // 指定：一半概率给指定的人
  specName: '',

  drawn: new Set(),       // 避重：本轮已抽中的人
  base: [],               // 本班完整名单
  students: [],           // 当前抽取池（集合运算后）
  pool: [],               // 再排除规避后

  rolling: false,
  speed: 8,
  time: 0,
  y: ROLL.Y_START,
  sec: '',                // 最上面一行（random_student_lastsec）
  mid: '',                // 中间一行（random_student_last）—— 中奖的是它
  cur: '',                // 最下面一行（random_student）
  result: '',

  devUnlocked: false,
  devClicks: 0,
  devLog: [],
};

// ---------------------------------------------------------------- 工具

const $ = (id) => document.getElementById(id);

function toast(msg) {
  const box = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s, transform .25s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 280);
  }, 1900);
}

// ---------------------------------------------------------------- 名单

const DEMO = {
  '示例 A 班': ['张一', '王二', '李三', '赵四', '钱五', '孙六', '周七', '吴八'],
  '示例 B 班': ['张一', '王二', '李三', '郑九', '冯十', '陈十一'],
  '示例 C 班': ['林十二', '何十三', '高十四', '罗十五', '梁十六'],
};

function loadDemoClasses() {
  state.classes = Object.keys(DEMO).map((name) => ({
    name,
    students: DEMO[name].slice(),
  }));
  state.curIndex = 0;
  state.cmpIndex = state.classes.length > 1 ? 1 : -1;
}

function curClass() { return state.classes[state.curIndex] || null; }
function cmpClass() {
  if (state.mode === SetMode.NONE) return null;
  return state.classes[state.cmpIndex] || null;
}

function cmpName() { const c = cmpClass(); return c ? c.name : ''; }

/** 重算抽取池。任何影响范围的操作都要调它。 */
function refreshPool() {
  const c = curClass();
  if (!c) { state.base = []; state.students = []; state.pool = []; return; }

  const r = rebuildPool({
    all: c.students,
    mode: state.mode,
    otherRoster: cmpClass() ? cmpClass().students : null,
    avoidMode: state.guard,
    avoidName: state.guardName,
    blocked: [],
    specified: state.spec,
    specifiedName: state.specName,
  });

  state.base = r.base;
  state.students = r.students;

  // 【避重为什么在这里过滤】refreshPool 每次都从原始名单重算，
  //   如果只在抽取后改 students，下一次重算就会把移除结果冲掉。
  //   所以已抽中的人记在 drawn 里，重算时统一排除。
  let pool = r.pool;
  if (state.avoid && state.drawn.size) {
    pool = pool.filter((n) => !state.drawn.has(n));
  }
  state.pool = pool;
  for (const w of r.warnings) toast(w);
}

// ---------------------------------------------------------------- 渲染

function renderClasses() {
  const ul = $('classList');
  ul.innerHTML = '';

  if (!state.classes.length) {
    const li = document.createElement('li');
    li.className = 'class-item';
    li.textContent = '没有可用的班级名单';
    ul.appendChild(li);
    return;
  }

  state.classes.forEach((c, i) => {
    const li = document.createElement('li');
    const isSel = i === state.curIndex;
    const isCmp = state.mode !== SetMode.NONE && i === state.cmpIndex;
    li.className = 'class-item' + (isSel ? ' sel' : '') + (isCmp ? ' cmp' : '');

    const nm = document.createElement('span');
    nm.className = 'cname';
    nm.textContent = c.name;

    const ct = document.createElement('span');
    ct.className = 'ccount';
    ct.textContent = c.students.length + ' 人';

    li.append(nm, ct);
    li.onclick = () => chooseClass(i);
    ul.appendChild(li);
  });
}

function renderStage() {
  // 静止时中间行显示结果；未抽过就显示提示语
  const mid = $('rlMid');
  if (mid && !state.rolling) {
    mid.textContent = state.result || '点 击 此 处 开 始';
  }

  $('btnIntersect').classList.toggle('on', state.mode === SetMode.INTERSECT);
  $('btnDiff').classList.toggle('on', state.mode === SetMode.DIFFERENCE);
  $('tAvoid').classList.toggle('on', state.avoid);
  $('tGuard').classList.toggle('on', state.guard);
  $('tSpec').classList.toggle('on', state.spec);

  const chip = $('btnCompare');
  chip.textContent = '对照：' + (cmpName() || '—');
  chip.classList.toggle('on', state.mode !== SetMode.NONE);

  const c = curClass();
  $('classMeta').textContent = c
    ? c.name + ' · ' + state.pool.length + ' / ' + state.base.length + ' 人'
      + (state.avoid && state.drawn.size ? '（已抽 ' + state.drawn.size + '）' : '')
    : '—';
}

function renderAll() {
  renderClasses();
  renderStage();
}

// ---------------------------------------------------------------- 抽取

// 滚动过程中一律纯随机。
//
// 【为什么指定只在定格时生效】滚动一次会换十几个名字，如果每次换名都按 50%
//   给指定的人，最终命中的概率会被放大到 56% 以上，而且越滚越偏。
//   原版的 50% 是「这一次抽取」的概率，所以只在最后一格应用。
function nextName() {
  return pickCandidate(state.pool) || '';
}

function finalName() {
  return pickCandidate(state.pool, {
    specified: state.spec,
    specifiedName: state.specName,
  }) || '';
}

let rafId = 0;

function startDraw() {
  if (state.rolling) return;
  refreshPool();

  if (!state.pool.length) {
    toast('抽取池为空：检查班级名单与规避设置');
    return;
  }

  // 原版 start_draw：y=290, speed=8, time=0, 先随机一个人放进"当前"行
  state.rolling = true;
  state.result = '';
  state.y = ROLL.Y_START;
  state.speed = 8;
  state.time = 0;
  state.sec = '';
  state.mid = '';
  state.cur = nextName();

  loop();
}

function loop() {
  // 【逐行照抄 main-0922old.py L172-227 的滚动算法】
  //
  //    random_y -= random_speed*(1.1+random_speed*0.2)*2      ← 浮点，不取整
  //    if random_speed > 2: random_time += 1
  //         if random_time > 130 - random_speed*22: 归零、speed -= 1
  //    if random_y < 145: 复位 290、三层名字下移、换人
  //         if random_speed == 2: 再等 3 格才把 speed 降 1（这才是最后的顿挫）
  //         if random_speed == 1: 定格
  //
  // 【为什么最后会有明显的"拖一下"】因为 speed 到 2 之后并不立刻停，
  //   还要再滚 3 整格（每格 145px），期间 random_time 数到 3 才降到 1。
  //   这个停顿是原版手感的核心，不是 bug，不能优化掉。
  const step = state.speed * (1.1 + state.speed * 0.2) * 2;
  state.y -= step;

  if (state.speed > 2) {
    state.time += 1;
    if (state.time > 130 - state.speed * 22) {
      state.time = 0;
      state.speed -= 1;
    }
  }

  if (state.y >= ROLL.TOP_LIMIT) {
    paintTrack(state.y);
    rafId = requestAnimationFrame(loop);
    return;
  }

  // 走完一格
  state.y = ROLL.Y_START;
  state.sec = state.mid;
  state.mid = state.cur;
  state.cur = nextName();

  if (state.speed === 2) {
    state.time += 1;
    if (state.time === 3) {
      state.speed = 1;
      state.time = 0;
    }
  }

  if (state.speed === 1) {
    // 定格：中奖的是中间那行（random_student_last）
    state.speed = 8;
    state.time = 0;
    state.rolling = false;
    state.sec = '';

    if (state.spec) {
      // 指定模式只在最终定格时应用一次
      const pick = pickCandidate(state.pool, {
        specified: true, specifiedName: state.specName,
      });
      if (pick) state.mid = pick;
    }
    state.cur = '';
    state.result = state.mid;

    paintTrack(ROLL.Y_START);
    onSettled(state.result);
    return;
  }

  paintTrack(state.y);
  rafId = requestAnimationFrame(loop);
}

/** 把 random_y 换算成三条名字的位置，与原版三个 moutput 调用一一对应。
 *  原版：random_student 画在 random_y-20，_last 在 -165，_lastsec 在 -310。 */
function paintTrack(y) {
  const sec = $('rlSec'), mid = $('rlMid'), cur = $('rlCur');
  if (!sec || !mid || !cur) return;

  // 【三行位置】原版：random_student 画在 random_y-20（最下），
  //   _last 在 -165（中间），_lastsec 在 -310（最上）。行距恒为 145。
  //   所以以「中间行」为基准：它随 y 走，另两行各偏 ±145。
  //   y 从 290 走到 145 是一格，位移即 (y - 290)。
  const shift = y - ROLL.Y_START;
  const L = 145;

  mid.style.transform = 'translateY(' + shift.toFixed(2) + 'px)';
  cur.style.transform = 'translateY(' + (shift + L).toFixed(2) + 'px)';
  sec.style.transform = 'translateY(' + (shift - L).toFixed(2) + 'px)';

  cur.textContent = state.cur || '';
  mid.textContent = state.mid || '';
  sec.textContent = state.sec || '';
}

function onSettled(name) {
  if (!name) return;

  if (state.avoid) {
    state.drawn.add(name);

    // 剩余不足时重置：阈值与原版一致 min(15, max(1, 总人数/3))
    const floor = Math.min(15, Math.max(1, Math.trunc(state.base.length / 3)));
    const left = state.base.length - state.drawn.size;
    if (left <= floor) {
      state.drawn.clear();
      toast('避重：剩余不足，已重置抽取池');
    } else {
      toast('避重：已移除 ' + name + '，剩余 ' + left + ' 人');
    }
    refreshPool();
  }
  paintTrack(ROLL.Y_START);
  renderAll();
}

// ---------------------------------------------------------------- 交互

function chooseClass(i) {
  if (i < 0 || i >= state.classes.length) return;
  if (state.rolling) return;
  state.curIndex = i;
  state.drawn.clear();
  // 对照班不能是本班，自动挪一个
  if (state.cmpIndex === i) state.cmpIndex = (i + 1) % state.classes.length;
  state.result = '';
  refreshPool();
  renderAll();
}

function ensureCompare() {
  if (state.cmpIndex >= 0 && state.cmpIndex !== state.curIndex) return true;
  if (state.classes.length < 2) { toast('只有一个班级，无法做集合运算'); return false; }
  state.cmpIndex = (state.curIndex + 1) % state.classes.length;
  return true;
}

function setMode(m) {
  if (state.rolling) return;
  if (state.mode === m) { state.mode = SetMode.NONE; }
  else {
    if (!ensureCompare()) return;
    state.mode = m;
  }
  refreshPool();
  renderAll();
}

function cycleCompare() {
  if (state.classes.length < 2) return;
  let n = state.cmpIndex;
  for (let k = 0; k < state.classes.length; k++) {
    n = (n + 1) % state.classes.length;
    if (n !== state.curIndex) break;
  }
  state.cmpIndex = n;
  refreshPool();
  renderAll();
}

// ---------------------------------------------------------------- 小窗
//
// 【小窗的来历】原版要复刻的是「闵智作业」平台的用法：
//   老师在大屏上放 PPT，底部工具栏里有个「随机点名」按钮，
//   点一下弹出一个浮层抽人，抽完关掉继续讲课。
//   所以小窗不是独立页面，而是浮在内容之上的一个小卡片。
//
// 【和原版的差别】原版只能把整个窗口缩到 220x80，因为 pygame 只有一块画布；
//   网页可以做到真正的浮层 —— 小窗浮着的同时，主界面仍在下面，
//   老师要回头看名单随时能展开。

let mini = false;

function setMini(on) {
  mini = on;
  document.body.classList.toggle('mini', on);
  if (on) renderMini();
  else renderAll();
}

function renderMini() {
  const n = $('miniName');
  if (n) n.textContent = state.result || state.mid || '—';
  const g = $('miniPrev');
  if (g) g.textContent = state.sec || '—';
  const b = $('miniBtn');
  if (b) b.textContent = state.rolling ? '抽 取 中…' : '抽 一 下';
}

/** 小窗里抽人：复用主流程，但只更新小窗。 */
function miniDraw() {
  if (state.rolling) return;
  refreshPool();
  if (!state.pool.length) { toast('抽取池为空'); return; }

  // 小窗不播滚动动画：老师等着继续讲课，慢一点都是干扰
  const name = pickCandidate(state.pool, {
    specified: state.spec,
    specifiedName: state.specName,
  }) || '';

  state.sec = state.result || '';
  state.result = name;
  state.y = ROLL.Y_START;
  state.mid = name;
  renderMini();
  if (state.avoid) onSettled(name);
}

// ---------------------------------------------------------------- 设置页

function settingRows() {
  return [
    { key: 'spec', label: '指定模式', value: state.spec ? '开' : '关', on: state.spec },
    { key: 'avoid', label: '避重模式', value: state.avoid ? '开' : '关', on: state.avoid },
    { key: 'mini', label: '小窗口模式', value: mini ? '开' : '关', on: mini },
    { key: 'lang', label: '语言设置', value: 'CN / EN / HK / JP   (' + state.lang + ')', on: false },
    { key: 'guard', label: '规避模式', value: state.guard ? (state.guardName || '开') : '关', on: state.guard },
    { key: 'and', label: '交集模式', value: modeDesc(SetMode.INTERSECT), on: state.mode === SetMode.INTERSECT },
    { key: 'diff', label: '差集模式', value: modeDesc(SetMode.DIFFERENCE), on: state.mode === SetMode.DIFFERENCE },
    { key: 'reload', label: '重载名单', value: '重新扫描并清空缓存', on: false },
    { key: 'back', label: '返回主页', value: '', on: false },
  ];
}

function modeDesc(m) {
  if (state.mode !== m) return '关';
  return '开  < ' + (cmpName() || '?') + ' >  ' + state.students.length + ' 人';
}

function renderSettings() {
  const box = $('settingRows');
  box.innerHTML = '';

  for (const r of settingRows()) {
    const row = document.createElement('div');
    row.className = 'srow' + (r.on ? ' on' : '');
    const a = document.createElement('span');
    a.className = 'slabel';
    a.textContent = r.label;
    const b = document.createElement('span');
    b.className = 'svalue';
    b.textContent = r.value;
    row.append(a, b);
    row.onclick = () => onSettingClick(r.key);
    box.appendChild(row);
  }

  // 班级人数表
  const tb = $('rosterTable');
  tb.innerHTML = '';
  state.classes.forEach((c, i) => {
    const tr = document.createElement('tr');
    if (i === state.curIndex) tr.className = 'cur';
    const mark = i === state.curIndex ? '→'
      : (state.mode !== SetMode.NONE && i === state.cmpIndex ? '*' : ' ');
    const t1 = document.createElement('td');
    t1.textContent = mark;
    const t2 = document.createElement('td');
    t2.textContent = c.name;
    const t3 = document.createElement('td');
    t3.textContent = c.students.length + ' 人';
    tr.append(t1, t2, t3);
    tb.appendChild(tr);
  });

  const op = $('setOpLine');
  op.textContent = state.mode === SetMode.NONE
    ? ''
    : setOpSummary(state.students.length, state.base.length, state.mode, cmpName());
}

function onSettingClick(key) {
  switch (key) {
    case 'spec': state.spec = !state.spec; refreshPool(); break;
    case 'avoid': state.avoid = !state.avoid; refreshPool(); break;
    case 'guard':
      if (!state.guard) {
        if (!state.pool.length) { toast('抽取池为空，无法设置规避'); break; }
        state.guardName = state.pool[0];
      }
      state.guard = !state.guard;
      refreshPool();
      break;
    case 'and': setMode(SetMode.INTERSECT); break;
    case 'diff': setMode(SetMode.DIFFERENCE); break;
    case 'mini': openMini(); closeSettings(); return;
    case 'lang': cycleLang(); break;
    case 'reload':
      toast('已重载（示例数据，无外部名单）');
      refreshPool();
      break;
    case 'back': closeSettings(); return;
  }
  renderSettings();
  renderAll();
}

function openSettings() {
  renderSettings();
  $('settingsPage').hidden = false;
}
function closeSettings() { $('settingsPage').hidden = true; }

// ---------------------------------------------------------------- 语言

const LANGS = ['CN', 'EN', 'HK', 'JP'];
function cycleLang() {
  state.lang = LANGS[(LANGS.indexOf(state.lang) + 1) % LANGS.length];
  $('langZone').textContent = state.lang;
}

// ---------------------------------------------------------------- 开发者

const DEV_HELP = [
  'help            显示本帮助',
  'list            列出所有班级与人数',
  'pick <名字>     把指定模式的目标设为该名字',
  'guard <名字>    把规避模式的目标设为该名字',
  'reset           清空避重池，恢复完整名单',
  'clear           清屏',
];

function devPrint(line) {
  state.devLog.push(line);
  if (state.devLog.length > 200) state.devLog.shift();
  $('devLog').textContent = state.devLog.join('\n');
  $('devLog').scrollTop = $('devLog').scrollHeight;
}

function devRun(raw) {
  const line = String(raw || '').trim();
  if (!line) return;
  devPrint('> ' + line);

  const sp = line.indexOf(' ');
  const cmd = (sp < 0 ? line : line.slice(0, sp)).toLowerCase();
  const arg = sp < 0 ? '' : line.slice(sp + 1).trim();

  switch (cmd) {
    case 'help': DEV_HELP.forEach(devPrint); break;
    case 'list':
      state.classes.forEach((c, i) => devPrint((i === state.curIndex ? '→ ' : '  ') + c.name + ' : ' + c.students.length));
      break;
    case 'pick':
      if (!arg) { devPrint('用法：pick <名字>'); break; }
      state.specName = arg; state.spec = true; refreshPool();
      devPrint('指定模式 → ' + arg);
      break;
    case 'guard':
      if (!arg) { devPrint('用法：guard <名字>'); break; }
      state.guardName = arg; state.guard = true; refreshPool();
      devPrint('规避模式 → ' + arg);
      break;
    case 'reset':
      refreshPool(); devPrint('已重置抽取池');
      break;
    case 'clear': state.devLog = []; $('devLog').textContent = ''; break;
    default: devPrint('未知命令：' + cmd + '（输入 help 查看）');
  }
  renderAll();
}

function openDev() {
  if (!state.devLog.length) {
    devPrint('开发者模式已解锁');
    DEV_HELP.forEach(devPrint);
  }
  $('devPage').hidden = false;
  $('devInput').focus();
}
function closeDev() { $('devPage').hidden = true; }

// ---------------------------------------------------------------- 名单导入

function importRoster(text, name) {
  const names = parseRoster(text);
  if (!names.length) { toast('文件里没有读到名字'); return; }
  const cls = { name: name || ('导入 ' + (state.classes.length + 1)), students: names };
  state.classes.push(cls);
  state.curIndex = state.classes.length - 1;
  state.result = '';
  refreshPool();
  renderAll();
  toast('已导入 ' + cls.name + '（' + names.length + ' 人）');
}

// ---------------------------------------------------------------- 初始化

function bind() {
  $('rollBox').onclick = startDraw;
  $('rollBox').onkeydown = (e) => {
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); startDraw(); }
  };

  $('btnSettings').onclick = openSettings;
  $('btnSettingsClose').onclick = closeSettings;
  $('btnDevClose').onclick = closeDev;
  $('btnReload').onclick = () => { refreshPool(); renderAll(); toast('已刷新'); };

  $('btnIntersect').onclick = () => setMode(SetMode.INTERSECT);
  $('btnDiff').onclick = () => setMode(SetMode.DIFFERENCE);
  $('btnCompare').onclick = () => {
    if (state.mode === SetMode.NONE) setMode(SetMode.INTERSECT);
    else cycleCompare();
  };

  $('tAvoid').onclick = () => { state.avoid = !state.avoid; renderAll(); };
  $('tGuard').onclick = () => {
    if (!state.guard && state.pool.length) state.guardName = state.pool[0];
    state.guard = !state.guard;
    refreshPool(); renderAll();
  };
  $('tSpec').onclick = () => pickSpecified();

  $('btnMini').onclick = () => openMini();
  $('miniClose').onclick = () => closeMini();
  $('miniBtn').onclick = miniDraw;

  $('langZone').onclick = cycleLang;

  // 开发者入口：左上角连点 7 次
  $('devZone').onclick = () => {
    if (state.devUnlocked) { openDev(); return; }
    state.devClicks += 1;
    if (state.devClicks >= DEV_UNLOCK_CLICKS) {
      state.devUnlocked = true;
      toast('恭喜解锁高级设置');
      openDev();
    }
  };

  $('devInput').onkeydown = (e) => {
    if (e.key === 'Enter') { devRun(e.target.value); e.target.value = ''; }
  };

  $('btnImport').onclick = () => $('fileRoster').click();
  $('fileRoster').onchange = (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => importRoster(String(rd.result), f.name.replace(/\.txt$/i, ''));
    rd.readAsText(f, 'utf-8');
    e.target.value = '';
  };

  document.addEventListener('keydown', onKey);
}

function onKey(e) {
  if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;

  if (e.key === 'Escape') {
    if (!$('devPage').hidden) { closeDev(); return; }
    if (!$('settingsPage').hidden) { closeSettings(); return; }
    if (mini) { setMini(false); return; }
    return;
  }

  if (e.key === ' ') { e.preventDefault(); startDraw(); return; }
  if (e.key === 'i' || e.key === 'I') { setMode(SetMode.INTERSECT); return; }
  if (e.key === 'd' || e.key === 'D') { setMode(SetMode.DIFFERENCE); return; }
  if (e.key === 'c' || e.key === 'C') {
    if (state.mode === SetMode.NONE) setMode(SetMode.INTERSECT);
    else cycleCompare();
    return;
  }
}

function init() {
  loadDemoClasses();
  bind();
  refreshPool();
  renderAll();
  $('verLine').textContent = VERSION;
}

init();

function openMini() {
  $('miniWin').hidden = false;
  document.body.classList.add('mini');
  renderMini();
}

function closeMini() {
  $('miniWin').hidden = true;
  document.body.classList.remove('mini');
}

// ---------------------------------------------------------------- 指定模式
//
// 【原版是怎么做的】指定模式写死了一个人名（源码里叫「指定模式」），
//   打开后有一半概率抽到那个人。这里把名字做成可选的，语义不变。
//
// 【为什么是 50%】原版就是 50%：既要「保证能抽到」，又不能每次都点同一个人，
//   否则全班立刻看出来。这个概率是有意为之，不是随手写的。

function pickSpecified() {
  if (state.spec) {
    state.spec = false;
    refreshPool();
    renderAll();
    toast('指定模式已关闭');
    return;
  }

  if (!state.pool.length) { toast('抽取池为空'); return; }

  // 用一个轻量选择层，避免为这一件事再写一整个页面
  const names = state.pool.slice();
  const box = document.createElement('div');
  box.className = 'overlay';

  const card = document.createElement('div');
  card.className = 'overlay-card';
  card.style.width = 'min(460px, 100%)';

  const head = document.createElement('div');
  head.className = 'overlay-head';
  const h2 = document.createElement('h2');
  h2.textContent = '指定模式：选一个人';
  const x = document.createElement('button');
  x.className = 'btn btn-mini';
  x.textContent = '取消';
  x.onclick = () => box.remove();
  head.append(h2, x);

  const body = document.createElement('div');
  body.className = 'overlay-body';

  const tip = document.createElement('p');
  tip.className = 'dev-tip';
  tip.textContent = '开启后每次抽取有 50% 概率抽到这个人。';
  body.appendChild(tip);

  const wrap = document.createElement('div');
  wrap.className = 'pick-grid';

  for (const n of names) {
    const b = document.createElement('button');
    b.className = 'pick-chip';
    b.textContent = n;
    b.onclick = () => {
      state.specName = n;
      state.spec = true;
      box.remove();
      refreshPool();
      renderAll();
      toast('指定模式 → ' + n);
    };
    wrap.appendChild(b);
  }

  body.appendChild(wrap);
  card.append(head, body);
  box.appendChild(card);
  box.onclick = (e) => { if (e.target === box) box.remove(); };
  document.body.appendChild(box);
}
