
const DATA = window.CALC_DATA;

const A = DATA.artifact, X = DATA.explain, EV = DATA.eval, CC = DATA.coef;
const META = {
  '일반청약경쟁률': { label: '일반청약 경쟁률', short: '청약', unit: '대 1', step: 1, help: '일반 투자자 청약 경쟁률. 증권발행실적보고서에 나옵니다.' },
  '확약신청률': { label: '의무보유 확약 신청률', short: '확약', unit: '%', step: 0.1, help: '수요예측 기관 중 15일~6개월 보유를 약속한 신청 비율.' },
  '기관수요예측경쟁률': { label: '기관 수요예측 경쟁률', short: '기관', unit: '대 1', step: 1, help: '기관 수요예측 경쟁률. 청약 경쟁률과 정보가 많이 겹칩니다.' },
  '확정유통가능비율': { label: '상장일 유통가능 비율', short: '유통', unit: '%', step: 0.1, help: '상장 첫날 팔 수 있는 주식 비율(보호예수·확약 제외).' },
  '최근공모주고가배수중앙값': { label: '최근 공모주 분위기(5개 중앙값)', short: '분위기', unit: '배', step: 0.01, help: '이 종목 직전에 상장한 공모주 5개의 상장일 고가/공모가 중앙값(v1.0.0·v1.1.0 정의).' },
  '최근공모주고가배수삼개평균': { label: '최근 공모주 분위기', short: '분위기', unit: '배', step: 0.01, help: '이 종목 직전에 상장한 공모주 3개의 상장일 고가/공모가 평균. 같은 날 상장 종목 제외.' },
  '공모가조정률': { label: '공모가 조정률', short: '조정률', unit: '%', step: 0.1, help: '(확정 공모가 − 희망밴드 중간) ÷ 희망밴드 중간. 밴드 상단 확정이면 보통 +5~+15%.' },
  '공모금액': { label: '공모금액', short: '공모금액', unit: '억 원', step: 1, scale: 1e8, help: '공모가 × 공모주식수.' },
};
const FIELDS = A.features.map(key => ({ key, ...META[key] }));
const MOOD = A.features.find(k => k.startsWith('최근공모주'));
const PRICE = { key: '공모가', label: '확정 공모가', unit: '원', step: 100, help: '목표가를 원화와 호가 단위로 바꿀 때만 씁니다(모델 입력 아님).' };

function q(key, p) { return X['변수'][key]['분포'][String(p)]; }
function presetRow(name) {
  if (name === 'example') {  // 가상의 종목: 청약·분위기는 좋지만 첫날 물량이 많고 확약이 적은 경우
    return { ...presetRow('median'), '일반청약경쟁률': q('일반청약경쟁률', 75), [MOOD]: q(MOOD, 75),
      '확정유통가능비율': q('확정유통가능비율', 75), '확약신청률': q('확약신청률', 25) };
  }
  const row = {};
  for (const f of FIELDS) {
    const good = ['공모금액', '확정유통가능비율'].includes(f.key) ? 25 : 75;
    const bad = good === 75 ? 25 : 75;
    row[f.key] = name === 'median' ? q(f.key, 50) : name === 'hot' ? q(f.key, good) : q(f.key, bad);
  }
  return row;
}

function z(part, row) {
  const logs = new Set(A.log_features);
  return A.features.map(c => {
    let v = row[c];
    if (v === null || v === undefined || Number.isNaN(v)) v = part.fill[c];  // fill is already log-scale
    else if (logs.has(c)) v = Math.sign(v) * Math.log1p(Math.abs(v));
    return (v - part.mean[c]) / part.std[c];
  });
}
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
function predict(row) {
  const { floor, cap } = A.price_band;
  const zb = z(A.band, row);
  const raw = Object.values(A.band.quantiles).map(p => Math.min(cap, Math.max(floor, Math.exp(dot(zb, p.coef) + p.intercept)))).sort((a, b) => a - b);
  const band = { Q20: raw[0], Q50: raw[1], Q80: raw[2] };
  band.safe = Math.max(floor, band.Q20 * A.lower_safety);
  const zr = z(A.reach, row);
  const probs = {}; let ceiling = 1;
  for (const [t, p] of Object.entries(A.reach.thresholds).sort((a, b) => +a[0] - +b[0])) {
    const v = Math.min(0.999, Math.max(0.001, 1 / (1 + Math.exp(-(dot(zr, p.coef) + p.intercept)))));
    ceiling = Math.min(ceiling, v); probs[t] = ceiling;
  }
  return { band, probs, zb };
}
// P(고가 ≥ m): 0.6배(하한)에서 1, 기준점 사이 직선 보간, 4배 초과는 0
function survival(probs, m) {
  const pts = [[A.price_band.floor, 1], ...Object.entries(probs).map(([t, p]) => [+t, p]).sort((a, b) => a[0] - b[0])];
  if (m <= pts[0][0]) return 1;
  if (m > A.price_band.cap + 1e-9) return 0;
  for (let i = 1; i < pts.length; i++) if (m <= pts[i][0] + 1e-9) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    return y0 + (y1 - y0) * (m - x0) / (x1 - x0);
  }
  return pts[pts.length - 1][1];
}
function renderRange(probs, price) {
  const el = document.getElementById('rangeOut'), lo = parseFloat(document.getElementById('rLo').value), hiS = document.getElementById('rHi').value.trim();
  if (!price) { el.textContent = '공모가를 넣으면 원화 구간을 계산합니다.'; return; }
  if (!Number.isFinite(lo)) { el.textContent = '하한 가격을 넣어 주세요.'; return; }
  const hi = hiS === '' ? null : parseFloat(hiS);
  if (hi !== null && !(hi > lo)) { el.textContent = '상한은 하한보다 커야 합니다.'; return; }
  const p = survival(probs, lo / price) - (hi === null ? 0 : survival(probs, hi / price));
  el.innerHTML = `${won(lo)}(${fx(lo / price)}배) ${hi === null ? '이상' : `~ ${won(hi)}(${fx(hi / price)}배)`}: 약 <b>${pct(Math.max(0, p))}</b>`;
}
// KRX 호가가격단위(2023-01-25~, 유가·코스닥 공통)
function tick(p) { return p < 2000 ? 1 : p < 5000 ? 5 : p < 20000 ? 10 : p < 50000 ? 50 : p < 200000 ? 100 : p < 500000 ? 500 : 1000; }
function roundTick(p, mode) { const t = tick(p); return (mode === 'down' ? Math.floor(p / t) : mode === 'up' ? Math.ceil(p / t) : Math.round(p / t)) * t; }
const won = v => Math.round(v).toLocaleString('ko-KR') + '원';
const fx = (v, d = 2) => (+v).toFixed(d);
const pct = v => Math.round(v * 100) + '%';
const sgn = v => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v * 100).toFixed(1) + '%';
const fmt = (c, v) => { const f = FIELDS.find(f2 => f2.key === c); const s = v / (f.scale || 1); return (Math.abs(s) >= 100 ? Math.round(s).toLocaleString('ko-KR') : (+s).toFixed(2)) + ' ' + f.unit; };

// ---------- 입력(한 벌): 청약 판단과 상장일 목표가가 같은 칸을 쓴다 ----------
const GROUPS = [
  ['공모 조건', [
    { key: '공모가', label: '확정 공모가', unit: '원', step: 100, help: '발행조건확정 공시(수요예측 뒤)의 확정 공모가.' },
    { key: '공모주식수', label: '공모 주식 수', unit: '주', step: 1000, help: '신주 + 구주매출. 공모금액 = 공모가 × 주식 수(자동 계산).' }]],
  ['수요예측 결과 · 청약 전에 공시', [
    { key: '확약신청률', label: '의무보유 확약 신청률', unit: '%', step: 0.1, help: '수요예측 결과 "확약기간별 참여내역": 확약한 신청 수량 ÷ 전체 신청 수량.' },
    { key: '밴드상단초과신청비율', label: '밴드 상단 초과 신청 비율', unit: '%', step: 0.1, help: '수요예측 "신청가격 분포"에서 희망밴드 상단보다 높은 가격을 쓴 수량 ÷ 전체(상단과 같은 가격은 빼고).' },
    { key: '기관수요예측경쟁률', label: '기관 수요예측 경쟁률', unit: '대 1', step: 1, help: '균등 배정 주식 수를 어림할 때만 씁니다.' }]],
  ['청약 결과 · 상장 전에 공시', [
    { key: '일반청약경쟁률', ...META['일반청약경쟁률'] },
    { key: '확정유통가능비율', ...META['확정유통가능비율'] }]],
  ['최근 공모주 분위기 · 직전 3개의 상장일 고가÷공모가 평균', [
    { key: '청약일분위기', label: '청약일 기준', unit: '배', step: 0.01, help: '청약 시작일 전에 상장한 직전 3개. 청약 판단에 씁니다.' },
    { key: MOOD, label: '상장일 기준', unit: '배', step: 0.01, help: '상장일 전에 상장한 직전 3개(같은 날 상장 제외). 상장일 목표가에 씁니다.' }]],
];
const ALL = GROUPS.flatMap(g => g[1]);
const el = {};
(function buildFields() {
  const box = document.getElementById('fields');
  for (const [title, fields] of GROUPS) {
    const h = document.createElement('div'); h.className = 'fgroup'; h.textContent = title; box.appendChild(h);
    for (const f of fields) {
      const id = 'in-' + f.key, div = document.createElement('div'); div.className = 'field';
      div.innerHTML = `<label for="${id}">${f.label}</label><span class="inbox"><input id="${id}" type="number" inputmode="decimal" step="${f.step}"><span class="unit">${f.unit}</span></span><span class="help">${f.help}</span>`;
      box.appendChild(div); el[f.key] = div.querySelector('input');
    }
  }
})();
// 상장일 모델 코드가 쓰는 이름. 공모금액은 칸이 없고 공모가 × 공모 주식 수로 계산한다
const inputs = Object.fromEntries([PRICE, ...FIELDS].filter(f => el[f.key]).map(f => [f.key, el[f.key]]));
let loaded = null;  // 목록에서 불러온 종목 { r, edited: Set }
function rawOf(key) {  // 불러온 값은 화면 반올림 전 원자료 정밀도로 계산한다
  if (!loaded || loaded.edited.has(key)) return undefined;
  const a = loaded.r['청약입력'] || {}, b = loaded.r['상장입력'] || {};
  return a[key] !== undefined && a[key] !== null ? a[key] : b[key];
}
function val(key) {
  const s = el[key] ? el[key].value.trim() : '';
  if (s === '') return null;
  const raw = rawOf(key);
  return raw !== undefined && raw !== null ? raw : parseFloat(s);
}
function readRow() {
  const row = {};
  for (const f of FIELDS) {
    if (f.key === '공모금액') { const p = val('공모가'), n = val('공모주식수'); row[f.key] = p && n ? p * n : (rawOf('공모금액') ?? null); }
    else row[f.key] = val(f.key);
  }
  return row;
}
function putValue(key, v) {
  const f = ALL.find(x => x.key === key);
  if (!f) return;
  el[key].value = v === undefined || v === null ? '' : f.step >= 1 ? String(Math.round(v)) : (+v).toFixed(2);
}

const baseRow = presetRow('median'), base = predict(baseRow);

// 계산 과정 표: log(배수) = 출발점 + Σ 영향력 × (평균에서 몇 단계 떨어졌나)
const LOGS = new Set(A.log_features);
const avgRaw = c => LOGS.has(c) ? Math.expm1(A.band.mean[c]) : A.band.mean[c];
function zWord(v) {
  const a = Math.abs(v); if (a < 0.25) return '평균과 비슷';
  return (a < 0.75 ? '조금 ' : a < 1.5 ? '꽤 ' : '매우 ') + (v > 0 ? '높음' : '낮음');
}
const f3 = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(3);
function renderCalc(row, out, price) {
  const qs = ['0.2', '0.5', '0.8'], names = { '0.2': 'Q20 (하단)', '0.5': 'Q50 (중앙)', '0.8': 'Q80 (상단)' };
  const P = A.band.quantiles;
  const rows = A.features.map((c, i) => ({ c, i, zv: out.zb[i], add: P['0.5'].coef[i] * out.zb[i] }))
    .sort((a, b) => Math.abs(b.add) - Math.abs(a.add));
  const sums = Object.fromEntries(qs.map(k => [k, P[k].intercept + dot(out.zb, P[k].coef)]));
  const { floor, cap } = A.price_band;
  const step2 = rows.map(({ c, i, zv, add }) => {
    const f = FIELDS.find(f2 => f2.key === c), coef = P['0.5'].coef[i], v = row[c];
    const per = Math.exp(coef) - 1;
    return `<tr><td>${f.label}</td><td class="n">${v === null ? '<span class="muted">비어 있음→평균</span>' : fmt(c, v)}</td><td class="n">${fmt(c, avgRaw(c))}${LOGS.has(c) ? '<span class="muted">*</span>' : ''}</td>
      <td class="n">${zWord(zv)} <span class="muted">(${zv >= 0 ? '+' : '−'}${Math.abs(zv).toFixed(2)}단계)</span></td>
      <td class="n">${f3(coef)} <span class="muted">(1단계당 ${per >= 0 ? '+' : '−'}${Math.abs(per * 100).toFixed(0)}%)</span></td>
      <td class="n ${add > 0.001 ? 'up' : add < -0.001 ? 'down' : 'muted'}"><b>${f3(add)}</b></td></tr>`;
  }).join('');
  const sumVars = sums['0.5'] - P['0.5'].intercept;
  const multRow = k => {
    const raw = Math.exp(sums[k]), clipped = Math.min(cap, Math.max(floor, raw));
    return `<tr><td>${names[k]}</td><td class="n">${f3(P[k].intercept)}</td><td class="n">${f3(sums[k] - P[k].intercept)}</td><td class="n"><b>${sums[k].toFixed(3)}</b></td>
      <td class="n"><b>${clipped.toFixed(2)}배</b>${raw !== clipped ? ` <span class="muted">(계산 ${raw.toFixed(2)}배 → 가격제한으로 자름)</span>` : ''}</td></tr>`;
  };
  const b = out.band, money = m => price ? won(price * m) : '—';
  document.getElementById('calc').innerHTML = `
    <div class="stepcard"><h3>① 출발점</h3>
      <p>${A.features.length}개 숫자가 모두 학습 종목 <b>평균</b>인 가상의 종목에서 시작합니다. 중앙(Q50) 출발점은 <b class="num">${P['0.5'].intercept.toFixed(3)}</b>이고, 배수로 바꾸면 <b class="num">${Math.exp(P['0.5'].intercept).toFixed(2)}배</b>입니다.</p></div>
    <div class="stepcard"><h3>② 숫자마다 "평균에서 얼마나 떨어졌나 × 영향력"을 더합니다 (중앙 Q50 기준)</h3>
      <div class="tablewrap"><table><thead><tr><th>변수</th><th>이 종목</th><th>학습 평균</th><th>평균과 비교</th><th>영향력</th><th>더하는 값</th></tr></thead>
      <tbody>${step2}<tr><td colspan="5"><b>변수 합계</b> (빨강은 올림, 파랑은 내림)</td><td class="n"><b>${f3(sumVars)}</b></td></tr></tbody></table></div>
      <p class="why"><b>단계</b>는 학습 종목들 사이의 보통 차이(표준편차)를 1로 본 거리입니다. 예를 들어 "+0.66단계"는 평균보다 보통 차이의 2/3만큼 높다는 뜻입니다. *표시(경쟁률·공모금액)는 큰 값 몇 개가 결과를 좌우하지 않도록 log로 줄여서 잽니다. 그래서 평균도 "곱셈 기준 평균"이라 보통 평균보다 낮게 보입니다(경쟁률이 30 대 1인 종목과 2,000 대 1인 종목의 중간을 1,015가 아니라 약 250으로 봄). <b>영향력</b>은 그 변수가 1단계 높을 때 더해지는 값이고, 괄호는 배수로 몇 % 변하는지입니다.</p></div>
    <div class="stepcard"><h3>③ 합계를 배수로 바꿉니다: 배수 = e<sup>출발점 + 변수 합계</sup></h3>
      <p>하단·중앙·상단은 같은 방식이고 <b>영향력 숫자만 다릅니다</b>(아래 "자세히 ⑥" 계수 표).</p>
      <div class="tablewrap"><table><thead><tr><th>구분</th><th>출발점</th><th>변수 합계</th><th>합계</th><th>배수</th></tr></thead><tbody>${qs.map(multRow).join('')}</tbody></table></div></div>
    <div class="stepcard"><h3>④ 공모가를 곱해 목표가로 바꿉니다</h3>
      <div class="tablewrap"><table><tbody>
        <tr><td>보수 하단</td><td class="n">Q20 ${b.Q20.toFixed(2)}배 × 0.90 = ${b.safe.toFixed(2)}배</td><td class="n">× ${price ? won(price) : '공모가'} = ${money(b.safe)}</td><td class="n"><b>${price ? won(roundTick(price * b.safe, 'down')) : '—'}</b> <span class="muted">(호가 단위로 내림)</span></td></tr>
        <tr><td>중앙</td><td class="n">Q50 ${b.Q50.toFixed(2)}배</td><td class="n">= ${money(b.Q50)}</td><td class="n"><b>${price ? won(roundTick(price * b.Q50, 'near')) : '—'}</b> <span class="muted">(반올림)</span></td></tr>
        <tr><td>상단</td><td class="n">Q80 ${b.Q80.toFixed(2)}배</td><td class="n">= ${money(b.Q80)}</td><td class="n"><b>${price ? won(roundTick(price * b.Q80, 'up')) : '—'}</b> <span class="muted">(올림)</span></td></tr>
      </tbody></table></div>
      <p class="why">보수 하단의 0.90은 사용자가 정한 안전 여유입니다. 모델 하단(Q20) 그대로는 과거에 약 72%만 도달해서, 10% 낮춰 약 80%가 되게 했습니다.</p></div>`;
}
document.getElementById('ver').textContent = A.model_version;
for (const id of ['nfeat', 'nfeat2']) document.getElementById(id).textContent = A.features.length;
(function facts() {
  const V = X['변수'], el = document.getElementById('facts'), out = [];
  const flow = V['확정유통가능비율'];
  if (flow) { const m = flow['하위25→상위25'];
    out.push(`<div class="fact"><span class="big down">${pct(m['P2배'][0])} → ${pct(m['P2배'][1])}</span><span>첫날 풀리는 주식이 <b>${fx(m['입력'][0], 0)}% → ${fx(m['입력'][1], 0)}%</b>로 늘면(하위 25% → 상위 25% 종목 수준), 2배까지 갈 확률이 이만큼 줄었습니다. 공모금액이 커질 때도 비슷합니다.</span></div>`); }
  const mood = V[MOOD], lock = V['확약신청률'];
  if (mood && lock) out.push(`<div class="fact"><span class="big up">+${Math.round(mood['한단계']['P2배변화'] * 100)}%p</span><span>직전 공모주들이 0.5배 더 잘 갔으면 2배 확률이 ${Math.round(mood['한단계']['P2배변화'] * 100)}%p 올랐습니다. 확약이 10%p 늘면 +${Math.round(lock['한단계']['P2배변화'] * 100)}%p입니다.</span></div>`);
  out.push(`<div class="fact"><span class="big muted">거의 0</span><span>회사 매출·이익, 기관 경쟁률, 공모가 조정률은 결과를 거의 바꾸지 못해 뺐습니다. 첫날은 실적보다 수급 싸움이고, 기관이 몰리면 청약도 몰려 같은 정보이기 때문입니다.</span></div>`);
  el.innerHTML = out.join('');
})();
if (EV) {
  const r = EV.reference_2026.band[EV.current_key], b0 = EV.reference_2026.band['과거분포'], w = EV.band_walk_forward[EV.current_key];
  document.getElementById('p5').textContent = `시간순 시험: 보수 하단 도달 ${pct(w.safe_lower_hit_rate)}, 중앙 오차 평균 ${fx(w.Q50_MAE)}배. 2026년(참고): 중앙 오차 중앙값 ${fx(r.Q50_MedAE)}배(과거 평균만 쓰면 ${fx(b0.Q50_MedAE)}배), 보수 하단 도달 ${pct(r.safe_lower_hit_rate)}.`;
}
document.getElementById('ver2').textContent = A.model_version;
document.getElementById('safety').textContent = '×' + A.lower_safety.toFixed(2);

const LAST = { sub: null, sell: null };  // 요약 카드가 읽는 최신 계산 결과
function render() {
  const row0 = readRow(), price0 = val('공모가') || 0;
  const blank = [PRICE, ...FIELDS].filter(f => f.key === '공모가' ? !price0 : row0[f.key] === null);
  if (blank.length) {  // 빈 값을 학습 중앙값으로 채워 계산하지 않는다
    const names = blank.map(f => f.key === '공모금액' ? '공모 주식 수' : f.key === MOOD ? '분위기(상장일 기준)' : f.label);
    const after = blank.some(f => ['일반청약경쟁률', '확정유통가능비율'].includes(f.key));
    document.getElementById('ladder').innerHTML = `<div class="rung"><span class="name">계산 보류</span><span class="price">—</span><span class="mult"></span><span class="note">${after ? '청약 결과(증권발행실적보고서)가 나오면 계산합니다. ' : ''}빈 값: ${names.map(esc).join(', ')}</span></div>`;
    document.getElementById('tickNote').textContent = '';
    document.getElementById('probs').innerHTML = '';
    document.getElementById('rangeOut').textContent = '';
    document.getElementById('calc').innerHTML = '<p class="muted">입력이 모두 공개되면 계산 과정을 보여 줍니다.</p>';
    document.getElementById('capWarn').hidden = true;
    LAST.sell = { blank: names, after };
    return;
  }
  const row = row0, out = predict(row), price = price0;
  const b = out.band;
  LAST.sell = { b, price };
  const rungs = [
    ['상단 Q80', b.Q80, 'up', '잘 되면 여기까지. 넘을 확률 약 20%.', ''],
    ['중앙 Q50', b.Q50, 'near', '넘을 확률과 못 넘을 확률이 반반인 가격.', ''],
    ['보수 하단', b.safe, 'down', `모델 하단(Q20 ${fx(b.Q20)}배) × ${A.lower_safety.toFixed(2)}. 검증에서 약 80~85% 도달. 이 가격에 지정가를 걸어도 시가 매도보다 낫지는 않았습니다(아래).`, 'safe'],
  ];
  document.getElementById('ladder').innerHTML = rungs.map(([n, m, mode, note, cls]) =>
    `<div class="rung ${cls}"><span class="name">${n}</span><span class="price">${price ? won(roundTick(price * m, mode)) : '—'}</span><span class="mult">${fx(m)}배</span><span class="note">${note}</span></div>`).join('');
  document.getElementById('tickNote').textContent = price ? `원화 목표가는 호가 단위(${won(tick(price * b.Q50)).replace('원', '')}원 등)에 맞췄습니다. 하단은 내림, 상단은 올림.` : '공모가를 넣으면 원화 목표가가 나옵니다.';
  const capT = Math.max(...Object.keys(out.probs).map(Number));
  const tLabel = t => +t === 4 ? '4.0배 (따따블)' : `${(+t).toFixed(1)}배 이상`;
  document.getElementById('probs').innerHTML = Object.entries(out.probs).map(([t, p]) =>
    `<div class="prob"><span>${tLabel(t)}${price ? `<br><span class="muted num" style="font-size:.78rem">${won(roundTick(price * t, 'near'))}</span>` : ''}</span><div class="bar"><span style="width:${(p * 100).toFixed(1)}%"></span></div><span class="pct">${pct(p)}</span></div>`).join('');
  renderRange(out.probs, price);
  renderCalc(row, out, price);
  document.getElementById('capWarn').hidden = !(b.Q50 >= 3.6);
}
for (const id of ['rLo', 'rHi']) document.getElementById(id).addEventListener('input', () => render());
document.getElementById('reachWarn').innerHTML = EV ? (() => {
  const w = EV.reach_walk_forward[EV.reach_key], t4 = w['4.0배'], low = w['구간']['구간표'][0];
  const mid = EV.ladder.filter(t => t >= 1.2 && t <= 3.0).map(t => w[`${(+t).toFixed(1)}배`].auc);
  return `<b>읽을 때 주의</b> · 따따블(4.0배) 확률은 시간순 시험에서 구분력이 ${t4.auc < 0.6 ? '없었습니다' : '약했습니다'}(AUC ${fx(t4.auc)}, 0.5 = 동전 던지기, 시험 ${t4.n}종목 중 ${Math.round(t4['실제비율'] * t4.n)}건). 참고로만 보세요. 공모가 아래(1.0배 미만)로 끝날 확률은 시험에서 평균 ${pct(low['평균예측'])}로 예측했지만 실제는 ${pct(low['실제비율'])}였습니다(낮게 나옴). 1.2~3.0배 기준점은 구분력 ${fx(Math.min(...mid))}~${fx(Math.max(...mid))}로 쓸 만합니다.`;
})() : '';

// 변수 사전
document.getElementById('dict').innerHTML = Object.entries(X['변수']).sort((a, b) => b[1]['빼면_손실증가'] - a[1]['빼면_손실증가']).map(([c, v]) => {
  const f = FIELDS.find(f2 => f2.key === c), m = v['하위25→상위25'], st = v['한단계'];
  const dir = st['Q50변화율'] > 0.005 ? ['up', '올림'] : st['Q50변화율'] < -0.005 ? ['down', '내림'] : ['flat', '영향 거의 없음'];
  const imp = v['빼면_손실증가'] >= 0.01 ? '핵심' : v['빼면_손실증가'] > 0 ? '보조' : '중복(빼도 됨)';
  return `<article class="card"><div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline;flex-wrap:wrap"><h3>${f.label}</h3><span class="chip ${dir[0]}">${dir[1]} · ${imp}</span></div>
  <p class="why">${v['설명']}</p>
  <dl class="kv"><dt>보통 범위(25~75%)</dt><dd>${fmt(c, v['분포']['25'])} ~ ${fmt(c, v['분포']['75'])}</dd>
  <dt>중앙값</dt><dd>${fmt(c, v['분포']['50'])}</dd>
  <dt>하위25→상위25: Q50</dt><dd>${fx(m['Q50배수'][0])}배 → ${fx(m['Q50배수'][1])}배</dd>
  <dt>하위25→상위25: 2배 확률</dt><dd>${pct(m['P2배'][0])} → ${pct(m['P2배'][1])}</dd>
  <dt>${st['변화']} 바뀌면</dt><dd class="${st['Q50변화율'] > 0 ? 'up' : st['Q50변화율'] < 0 ? 'down' : ''}">Q50 ${sgn(st['Q50변화율'])}, 2배 확률 ${st['P2배변화'] >= 0 ? '+' : '−'}${Math.abs(st['P2배변화'] * 100).toFixed(0)}%p</dd>
  <dt>빼면 손실 증가</dt><dd>${v['빼면_손실증가'] >= 0 ? '+' : ''}${v['빼면_손실증가'].toFixed(4)}</dd>
  <dt>결측률</dt><dd>${pct(v['결측률'])}</dd></dl></article>`;
}).join('');

// 조합 실험
const C = DATA.combos;
function tableHtml(head, rows) {
  return `<div class="tablewrap"><table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((v, i) => `<td class="${i === 0 || typeof v === 'string' ? '' : 'n'}">${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
if (C) {
  const b0 = C.baseline_past_distribution.pinball_mean, core = (X['모델_walk_forward_pinball'] ?? X['7변수_walk_forward_pinball']);
  document.getElementById('comboLede').textContent = `상장 전 숫자 변수 ${C.usable_columns}개로 만들 수 있는 1·2·3개 조합 전부와, 최종 7변수의 모든 부분집합(127개)을 합쳐 ${C.combinations_scored.toLocaleString('ko-KR')}가지 모델을 같은 시간순 검증(2024년 7월~2025년 12월 상장 120종목)으로 비교했습니다. 숫자는 예측 손실(pinball, 낮을수록 좋음)입니다. 변수 없이 과거 분포만 쓰면 ${b0.toFixed(3)}, 이 모델(${A.features.length}변수)은 ${core.toFixed(3)}입니다. 이 실험은 v1.0.0 7변수 기준으로 했습니다. 수만 개 중 최고를 고르면 운이 섞이므로, 아래 순위는 "어떤 변수가 꾸준히 강한가"를 보는 참고 자료입니다.`;
  const s1 = Object.entries(C.single_variable_rank);
  const parts = [];
  parts.push(`<h3>변수 1개만 쓸 때 (상위 12 / 전체 ${s1.length})</h3>` + tableHtml(['변수', '손실', '과거분포 대비'], s1.slice(0, 12).map(([k, v]) => [k, v.toFixed(4), sgn(v / b0 - 1)])));
  parts.push(`<h3>변수 2개 조합 상위 10</h3>` + tableHtml(['변수', '손실', 'Q50 오차(배)'], C.best_pairs.slice(0, 10).map(r => [r['변수'], r.pinball_mean.toFixed(4), r.Q50_MAE.toFixed(3)])));
  const t3 = (C.best_by_size['3'] || []);
  parts.push(`<h3>변수 3개 조합 상위 10</h3>` + tableHtml(['변수', '손실', 'Q50 오차(배)', '하단 도달'], t3.slice(0, 10).map(r => [r['변수'], r.pinball_mean.toFixed(4), r.Q50_MAE.toFixed(3), pct(r.Q20_hit_rate)])));
  const freq = Object.entries(C.top1pct_triples_variable_frequency).slice(0, 12);
  parts.push(`<h3>3개 조합 상위 1%에 자주 나온 변수</h3>` + tableHtml(['변수', '등장 횟수'], freq.map(([k, v]) => [k, v])));
  const fs = Object.entries(C.final7_subsets_best_by_size).map(([n, rows]) => [n + '개', rows[0]['변수'], rows[0].pinball_mean.toFixed(4), rows[0].Q50_MAE.toFixed(3)]);
  parts.push(`<h3>최종 7변수에서 몇 개만 쓸 때 가장 좋은 조합</h3>` + tableHtml(['개수', '변수', '손실', 'Q50 오차(배)'], fs));
  document.getElementById('combos').innerHTML = parts.join('');
} else {
  document.getElementById('comboLede').textContent = '조합 실험 결과가 아직 없습니다.';
}

// 성능
const H = DATA.holdout, F = DATA.featureSets;
const evalParts = !EV ? [] : (() => {
  const W = EV.band_walk_forward, R = EV.reach_walk_forward[EV.reach_key], P0 = EV.reach_walk_forward['과거비율'];
  const ths = EV.ladder.map(String);
  const k = t => `${(+t).toFixed(1)}배`;
  return [
    `<h3>${EV.version} 시간순 시험 (2024년 7월~2025년 12월, ${W[EV.current_key].n}종목, 매번 그 이전 종목만으로 학습)</h3>`,
    tableHtml(['모델', '손실(낮을수록)', '중앙 오차 평균', '하단~상단 안에 든 비율', '보수 하단 도달'], Object.entries(W).map(([n, v]) => [n, v.pinball_mean.toFixed(4), fx(v.Q50_MAE, 3) + '배', pct(v.Q20_Q80_coverage), pct(v.safe_lower_hit_rate)])),
    `<h3>분기별 손실 — 이 모델과 이전 모델${EV.previous ? `(${EV.previous_key})` : ''}</h3>`,
    tableHtml(['분기', '종목 수', ...Object.keys(W)], EV.band_per_quarter.map(r => [r['분기'], r.n, ...Object.keys(W).map(n => r[n].toFixed(4))])),
    `<h3>도달 확률 기준점별 성적 (Brier: 낮을수록 좋음 · AUC: 갈 종목과 못 갈 종목을 순서대로 맞히는 능력, 0.5 = 동전)</h3>`,
    tableHtml(['기준점', '실제 도달 비율', 'Brier 모델', 'Brier 과거비율만', 'AUC 모델'], ths.map(t => [k(t) + (+t === 4 ? ' (따따블)' : ''), pct(R[k(t)]['실제비율']), R[k(t)].brier.toFixed(4), P0[k(t)].brier.toFixed(4), R[k(t)].auc === null ? '—' : fx(R[k(t)].auc)])),
    `<p class="why">전체 누적 확률 오차(RPS): 모델 ${R['구간'].rps.toFixed(3)} vs 과거 비율만 ${P0['구간'].rps.toFixed(3)}. 2026년 참고(재사용): 모델 ${EV.reference_2026.reach[EV.reach_key]['구간'].rps.toFixed(3)} vs ${EV.reference_2026.reach['과거비율']['구간'].rps.toFixed(3)}.</p>`,
    `<h3>아래는 v1.0.0(7변수)을 2026년 48종목에 딱 한 번 시험한 기록입니다</h3>`,
  ];
})();
document.getElementById('perf').innerHTML = [...evalParts,
  `<p class="lede">2026년 이전 198종목으로 학습하고, 한 번도 보지 않은 2026년 상장 48종목으로 딱 한 번 평가한 결과입니다(이 화면의 모델은 그 뒤 246종목 전체로 다시 학습).</p>`,
  tableHtml(['지표', '이 모델', '과거 평균만', '목표'], [
    ['중앙 목표가 오차(중앙값)', H.band['7변수선형분위수'].Q50_MedAE.toFixed(2) + '배', H.band['과거분포'].Q50_MedAE.toFixed(2) + '배', '낮을수록'],
    ['보수 하단 도달률', pct(H.band['7변수선형분위수'].safe_lower_hit_rate), pct(H.band['과거분포'].safe_lower_hit_rate), '80%'],
    ['중앙 목표가 도달률', pct(H.band['7변수선형분위수'].Q50_hit_rate), pct(H.band['과거분포'].Q50_hit_rate), '50%'],
    ['2배 확률 구분력(AUC)', H.reach['로지스틱7']['2.0배'].auc.toFixed(2), '0.50', '1.0=완벽'],
    ['3배 확률 구분력(AUC)', H.reach['로지스틱7']['3.0배'].auc.toFixed(2), '0.50', '1.0=완벽'],
  ]),
  `<h3>논문별 변수 묶음 비교 (같은 조건, 손실 낮을수록 좋음)</h3>`,
  tableHtml(['변수 묶음', '손실', 'Q50 오차(배)', '하단 도달(×1.0)'], F.map(r => [r.name, r.pinball.toFixed(3), r.mae.toFixed(3), pct(r.q20)])),
  `<div class="warnbox">상장 전 정보만으로는 시장 급랭을 미리 알 수 없습니다. 2024년 4분기(28종목 중 9개가 공모가 아래로 마감)처럼 공모주 시장이 갑자기 식은 시기에는 보수 하단 도달률이 50%대까지 떨어졌습니다.</div>`,
].join('');

document.getElementById('method').innerHTML = [
  `<p><b>예측 시점</b>: ${A.prediction_time}. 246종목 모두 이 공시가 상장 2거래일 이상 전에 나왔습니다(중앙 3거래일).</p>`,
  `<p><b>학습 데이터</b>: ${A.training.source}, 상장 ${A.training.listing_from} ~ ${A.training.listing_to} 일반기업 신규상장 ${A.training.rows}종목. 2023년 6월 26일부터 상장일 가격제한이 공모가의 60~400%로 바뀌어 이후 종목만 씁니다.</p>`,
  `<p><b>정답</b>: 상장일 장중 고가 ÷ 확정 공모가. 상장일 시가·고가·종가는 정답으로만 쓰고 입력에는 넣지 않습니다.</p>`,
  `<p class="muted">모델 파일 <span class="num">models/${A.model_version}.json</span> · 데이터 지문 <span class="num">${A.training.data_sha256.slice(0, 12)}…</span> · 생성 ${A.created_at}</p>`,
].join('');

const TH = Object.keys(A.reach.thresholds).sort((a, b) => +a - +b);
const coefRows = A.features.map((c, i) => [FIELDS.find(f => f.key === c).label + (A.log_features.includes(c) ? ' (log)' : ''),
  ...['0.2', '0.5', '0.8'].map(k => A.band.quantiles[k].coef[i].toFixed(3)), ...TH.map(t => A.reach.thresholds[t].coef[i].toFixed(2))]);
coefRows.push(['절편', ...['0.2', '0.5', '0.8'].map(k => A.band.quantiles[k].intercept.toFixed(3)), ...TH.map(t => A.reach.thresholds[t].intercept.toFixed(2))]);
document.getElementById('coefTable').innerHTML = `<thead><tr><th>변수</th><th>Q20</th><th>Q50</th><th>Q80</th>${TH.map(t => `<th>P≥${(+t).toFixed(1)}배</th>`).join('')}</tr></thead><tbody>${coefRows.map(r => `<tr>${r.map((v, i) => `<td class="${i ? 'n' : ''}">${v}</td>`).join('')}</tr>`).join('')}</tbody>`;
// ⑥ 계수 근거 검증 (models/<version>.coefcheck.json)
(function coefCheck() {
  const el = document.getElementById('coefcheck');
  if (!CC) { el.textContent = '이 모델 버전의 검증 결과 파일이 없습니다.'; return; }
  const feats = CC.features, short = c => (META[c] || { short: c }).short;
  const tip = document.createElement('div'); tip.className = 'tip'; tip.hidden = true; document.body.appendChild(tip);
  function showTip(x, y, html) {
    tip.innerHTML = html; tip.hidden = false;
    tip.style.left = Math.max(8, Math.min(x + 14, innerWidth - tip.offsetWidth - 8)) + 'px';
    tip.style.top = Math.max(8, y - tip.offsetHeight - 12) + 'px';
  }
  const hideTip = () => { tip.hidden = true; };
  const atEl = (node, html) => { const r = node.getBoundingClientRect(); showTip(r.right, r.top, html); };
  const p1 = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1) + '%';
  let Q = '0.5', heatMode = 'full', pair = feats.includes('확정유통가능비율') && feats.includes('공모금액') ? '확정유통가능비율|공모금액' : Object.keys(CC.grid_full['0.5'].heatmaps_min_over_others)[0];
  const qName = { '0.2': 'Q20 하단', '0.5': 'Q50 중앙', '0.8': 'Q80 상단' };

  el.innerHTML = `
    <p class="lede">영향력(계수)은 사람이 고른 숫자가 아니라, 과거 ${CC.rows}종목에서 <b>오차(pinball 손실)가 가장 작아지는 값</b>을 컴퓨터가 찾은 것입니다. 정말 최적인지, 데이터가 조금 달랐으면 얼마나 바뀌었을지를 세 가지 방법으로 확인했습니다.</p>
    <div class="seg-ctl" role="group" aria-label="분위수 선택"><span class="tag">보는 값</span>${Object.entries(qName).map(([k, n]) => `<button type="button" data-q="${k}" aria-pressed="${k === Q}">${n}</button>`).join('')}</div>
    <div class="stepcard"><h3>① 손실 곡선 — 계수 하나를 절반(×0.5)부터 1.5배(×1.5)까지 움직여 보기</h3><p class="why" id="lcSay"></p>
      <div class="legend"><span><span class="key" style="background:var(--s1)"></span>나머지 계수는 그대로</span><span><span class="key" style="background:var(--s2)"></span>나머지 계수는 다시 맞춤</span><span><span class="key" style="background:var(--axis)"></span>×1.0 = 학습된 계수</span></div>
      <div class="multiples" id="lc"></div><div id="lcTable"></div></div>
    <div class="stepcard"><h3>② 부트스트랩 1,000회 — 종목을 무작위로 다시 뽑아 1,000번 학습하면</h3><p class="why" id="bsSay"></p>
      <div id="bs" style="max-width:640px"></div><div id="bsTable"></div></div>
    <div class="stepcard"><h3>③ 격자 전수 시험 — 비중을 100만 가지 직접 넣어 보기</h3>
      <p class="why">5개 계수마다 부호(+/−)는 고정하고 크기를 0~0.30까지 0.02 간격(16단계)으로 바꿔, 16<sup>5</sup> = <span class="num">1,048,576</span>가지 조합의 손실을 전부 계산했습니다. 조합마다 출발점(절편)은 가장 좋은 값을 씁니다.</p>
      <div id="gridTable"></div>
      <div class="seg-ctl"><label for="pairSel" class="tag">변수 쌍</label><select id="pairSel"></select>
        <span class="tag" style="margin-left:8px">기준</span><button type="button" data-hm="full" aria-pressed="true">246종목 전체</button><button type="button" data-hm="wf" aria-pressed="false">시간순 시험(사후)</button></div>
      <div class="legend" id="heatLegend"></div>
      <div class="heatwrap"><span class="ylab" id="heatY"></span><div class="heat" id="heat" role="grid" aria-label="계수 두 개를 바꿀 때의 손실 지도"></div><span class="xlab" id="heatX"></span></div>
      <p class="why" id="heatSay"></p>
      <h3>정직한 확인: 앞 3분기에서 고른 비중을 뒤 3분기에 쓰면?</h3>
      <div id="elTable"></div><p class="why" id="elSay"></p></div>
    <div class="warnbox" id="ccConclusion"></div>`;

  const scales = CC.loss_curves.scales;
  function lossCurves() {
    const L = CC.loss_curves[Q]['변수'], rows = feats.filter(c => L[c].curve_fixed);
    const rel = arr => { const m = Math.min(...arr); return arr.map(v => (v / m - 1) * 100); };
    const series = rows.map(c => ({ c, a: rel(L[c].curve_fixed), b: rel(L[c].curve_refit) }));
    const ymax = Math.max(2, Math.ceil(Math.max(...series.flatMap(s => [...s.a, ...s.b]))));
    const W = 240, H = 150, x0 = 30, x1 = 232, y0 = 12, y1 = 124;
    const X = v => x0 + (v - scales[0]) / (scales[scales.length - 1] - scales[0]) * (x1 - x0), Y = v => y1 - v / ymax * (y1 - y0);
    const path = arr => arr.map((v, i) => `${i ? 'L' : 'M'}${X(scales[i]).toFixed(1)},${Y(v).toFixed(1)}`).join('');
    const at1 = scales.findIndex(v => Math.abs(v - 1) < 1e-9);
    document.getElementById('lc').innerHTML = series.map((s, k) => `<figure><figcaption>${short(s.c)} <span class="muted num">(계수 ${f3(L[s.c].coef)})</span></figcaption>
      <svg viewBox="0 0 ${W} ${H}" data-i="${k}" role="img" aria-label="${short(s.c)} 손실 곡선: 최저점 배율 ${L[s.c].argmin_scale_fixed}">
        <line x1="${x0}" x2="${x1}" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--grid)"/><line x1="${x0}" x2="${x1}" y1="${Y(ymax)}" y2="${Y(ymax)}" stroke="var(--grid)"/>
        <line x1="${X(1)}" x2="${X(1)}" y1="${y0 - 4}" y2="${y1}" stroke="var(--axis)"/>
        <text x="${x0 - 4}" y="${Y(0) + 3}" text-anchor="end">0%</text><text x="${x0 - 4}" y="${Y(ymax) + 3}" text-anchor="end">+${ymax}%</text>
        <text x="${X(0.5)}" y="${H - 8}" text-anchor="start">×0.5</text><text x="${X(1)}" y="${H - 8}" text-anchor="middle">×1.0</text><text x="${X(1.5)}" y="${H - 8}" text-anchor="end">×1.5</text>
        <path d="${path(s.a)}" fill="none" stroke="var(--s1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
        <path d="${path(s.b)}" fill="none" stroke="var(--s2)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
        <circle cx="${X(1)}" cy="${Y(s.a[at1])}" r="4" fill="var(--s1)" stroke="var(--panel)" stroke-width="2"/>
        <g class="cross" visibility="hidden"><line y1="${y0}" y2="${y1}" stroke="var(--muted)"/><circle r="4" fill="var(--s1)" stroke="var(--panel)" stroke-width="2"/><circle r="4" fill="var(--s2)" stroke="var(--panel)" stroke-width="2"/></g>
        <rect x="${x0}" y="0" width="${x1 - x0}" height="${H}" fill="transparent" class="hit"/></svg></figure>`).join('');
    document.querySelectorAll('#lc svg').forEach(svg => {
      const s = series[+svg.dataset.i], g = svg.querySelector('.cross'), [ln, ca, cb] = g.children;
      const move = e => {
        const r = svg.getBoundingClientRect(), vx = (e.clientX - r.left) / r.width * W;
        const i = Math.max(0, Math.min(scales.length - 1, Math.round((vx - x0) / (x1 - x0) * (scales.length - 1))));
        const cx = X(scales[i]); ln.setAttribute('x1', cx); ln.setAttribute('x2', cx);
        ca.setAttribute('cx', cx); ca.setAttribute('cy', Y(s.a[i])); cb.setAttribute('cx', cx); cb.setAttribute('cy', Y(s.b[i]));
        g.setAttribute('visibility', 'visible');
        showTip(e.clientX, e.clientY, `${short(s.c)} 계수 ×${scales[i].toFixed(2)} = ${f3(L[s.c].coef * scales[i])}<br><b>${p1(s.a[i])}</b> 그대로 · <b>${p1(s.b[i])}</b> 다시 맞춤<br><span class="muted">최저점 대비 손실 증가</span>`);
      };
      svg.addEventListener('pointermove', move); svg.addEventListener('pointerleave', () => { g.setAttribute('visibility', 'hidden'); hideTip(); });
    });
    const allAt1 = rows.every(c => L[c].argmin_scale_fixed === 1 && L[c].argmin_scale_refit === 1);
    const lo = Math.min(...rows.flatMap(c => [...L[c]['loss_pct_at_0.5_1.5_fixed']])), hi = Math.max(...rows.flatMap(c => [...L[c]['loss_pct_at_0.5_1.5_fixed']]));
    document.getElementById('lcSay').innerHTML = `세로축은 "가장 낮은 손실보다 몇 % 나빠지나"입니다. ${allAt1 ? `<b>${rows.length}개 모두 가장 낮은 점이 정확히 ×1.0(학습된 계수)</b>입니다 = 계수는 진짜 최저점입니다.` : '일부 계수의 최저점이 ×1.0이 아닙니다(아래 표).'} 다만 곡선이 평평해서, 계수를 절반이나 1.5배로 바꿔도 손실은 ${lo.toFixed(1)}~${hi.toFixed(1)}%만 나빠집니다. "가장 좋은 값"은 맞지만 "근처 값도 거의 비슷하게 좋다"는 뜻입니다.`;
    document.getElementById('lcTable').innerHTML = tableHtml(['변수', '학습 계수', '최저점(그대로)', '최저점(다시 맞춤)', '×0.5일 때', '×1.5일 때'], rows.map(c => [short(c), f3(L[c].coef), '×' + L[c].argmin_scale_fixed.toFixed(2), '×' + L[c].argmin_scale_refit.toFixed(2), p1(L[c]['loss_pct_at_0.5_1.5_fixed'][0]), p1(L[c]['loss_pct_at_0.5_1.5_fixed'][1])]));
  }

  function bootstrap() {
    const B = CC.bootstrap[Q], V = B['변수'];
    const hi = Math.max(...feats.map(c => V[c].share_pct_ci95[1]));
    const W = Math.round(Math.min(640, Math.max(300, document.getElementById('bs').clientWidth || 520)));
    const xmax = Math.ceil(hi / 10) * 10, rowH = 30, x0 = 70, x1 = W - 48, H = feats.length * rowH + 22;
    const X = v => x0 + v / xmax * (x1 - x0);
    const ticks = Array.from({ length: xmax / 10 + 1 }, (_, i) => i * 10);
    document.getElementById('bs').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="변수별 비중과 95% 범위">
      ${ticks.map(t => `<line x1="${X(t)}" x2="${X(t)}" y1="4" y2="${H - 18}" stroke="var(--grid)"/><text x="${X(t)}" y="${H - 4}" text-anchor="middle">${t}%</text>`).join('')}
      ${feats.map((c, i) => { const v = V[c], y = 14 + i * rowH; return `<g class="bsrow" data-c="${c}" tabindex="0">
        <rect x="0" y="${y - 13}" width="${W}" height="${rowH}" fill="transparent"/>
        <text x="0" y="${y + 4}" style="fill:var(--ink);font-family:var(--sans);font-size:12px">${short(c)}</text>
        <rect x="${X(v.share_pct_ci95[0])}" y="${y - 3}" width="${X(v.share_pct_ci95[1]) - X(v.share_pct_ci95[0])}" height="6" rx="3" fill="var(--s1)" opacity=".35"/>
        <circle cx="${X(v.share_pct)}" cy="${y}" r="5" fill="var(--s1)" stroke="var(--panel)" stroke-width="2"/>
        <text x="${X(v.share_pct_ci95[1]) + 6}" y="${y + 4}">${v.share_pct.toFixed(0)}%</text></g>`; }).join('')}</svg>`;
    document.querySelectorAll('#bs .bsrow').forEach(g => {
      const v = V[g.dataset.c], html = `<b>${v.share_pct.toFixed(1)}%</b> ${short(g.dataset.c)} 비중<br>95% 범위 ${v.share_pct_ci95[0]}~${v.share_pct_ci95[1]}%<br>계수 ${f3(v.coef)} (95% ${f3(v.ci95[0])} ~ ${f3(v.ci95[1])})`;
      g.addEventListener('pointermove', e => showTip(e.clientX, e.clientY, html)); g.addEventListener('pointerleave', hideTip);
      g.addEventListener('focus', () => atEl(g, html)); g.addEventListener('blur', hideTip);
    });
    const flips = Math.max(...feats.map(c => V[c].sign_flip_rate || 0));
    const top = feats.map(c => [c, V[c].rank_dist['1']]).sort((a, b) => b[1] - a[1])[0];
    document.getElementById('bsSay').innerHTML = `점은 이 모델의 <b>비중</b>(계수 크기 ÷ 다섯 계수 크기 합, 표준화 기준), 옅은 막대는 1,000번 재학습했을 때 95%가 들어온 범위입니다. <b>방향(+/−)은 확실합니다</b>: 부호가 뒤집힌 경우가 가장 많은 변수도 ${(flips * 100).toFixed(1)}%뿐입니다. <b>크기와 순위는 확실하지 않습니다</b>: 다섯 변수 순위가 이 모델과 똑같이 나온 경우는 ${(B.same_full_ranking_rate * 100).toFixed(1)}%, 가장 자주 1위인 변수(${short(top[0])})도 ${pct(top[1])}뿐입니다. 비중은 "몇 %"로 딱 정해진 숫자가 아니라 막대만큼의 범위로 읽어야 합니다.`;
    document.getElementById('bsTable').innerHTML = tableHtml(['변수', '계수', '계수 95% 범위', '부호 뒤집힘', '비중', '비중 95% 범위', '1위가 된 비율'], feats.map(c => [short(c), f3(V[c].coef), `${f3(V[c].ci95[0])} ~ ${f3(V[c].ci95[1])}`, pct(V[c].sign_flip_rate || 0), V[c].share_pct.toFixed(1) + '%', `${V[c].share_pct_ci95[0]} ~ ${V[c].share_pct_ci95[1]}%`, pct(V[c].rank_dist['1'])]));
  }

  const HCLS = [[1, 'var(--h1)', '최저 +1% 이내'], [3, 'var(--h2)', '+1~3%'], [10, 'var(--h3)', '+3~10%'], [Infinity, 'var(--h4)', '+10% 넘음']];
  function grid() {
    const G = CC.grid_full[Q], WF = CC.grid_walk_forward[Q], reg = G.regression_coef;
    document.getElementById('gridTable').innerHTML = tableHtml(['변수', '회귀로 찾은 계수(배포)', '246종목 격자 최저', '최저 +1% 이내 범위', '시간순 시험 사후 최저'], feats.map(c => [short(c), f3(reg[c]), f3(G.best_coef[c]), `${f3(G.within_1pct_range[c][0])} ~ ${f3(G.within_1pct_range[c][1])}`, f3(WF.best_coef[c])]))
      + `<p class="why">246종목 전체로 보면 100만 조합 중 가장 좋은 조합이 회귀 계수와 격자 한 칸 안(최대 차이 ${G.max_abs_gap_to_regression.toFixed(3)})으로 같습니다 = <b>회귀 계수가 진짜 최저점이라는 두 번째 확인</b>입니다. 최저 손실의 1% 안에 드는 조합은 ${G.within_1pct_count.toLocaleString('ko-KR')}개이고, 계수 범위는 표의 "+1% 이내 범위"만큼 넓습니다.</p>`;
    const sel = document.getElementById('pairSel');
    if (!sel.options.length) {
      sel.innerHTML = Object.keys(G.heatmaps_min_over_others).map(k => `<option value="${k}">${k.split('|').map(short).join(' × ')}</option>`).join('');
      sel.addEventListener('change', () => { pair = sel.value; heat(); });
    }
    sel.value = pair; heat();
    const E = q => CC.grid_walk_forward[q].choose_early_score_late;
    document.getElementById('elTable').innerHTML = tableHtml(['분위수', '격자(앞 3분기에서 고름)', '회귀(분기마다 재학습)', '뒤 3분기 사후 최저(참고)'], ['0.2', '0.5', '0.8'].map(q => [qName[q], E(q).grid_late_loss.toFixed(4), E(q).regression_late_loss.toFixed(4), E(q).late_best_possible.toFixed(4)]));
    const e = E(Q);
    document.getElementById('elSay').innerHTML = `숫자는 2025년 2~4분기 종목의 손실(낮을수록 좋음)입니다. "시간순 시험(사후)" 지도에서 가장 좋은 비중(공모금액 ${f3(WF.best_coef['공모금액'] ?? 0)} 등)은 시험 답을 보고 고른 것이라 실제로는 쓸 수 없습니다. 미리(앞 3분기로) 골랐더니 ${qName[Q]}에서는 격자 ${e.grid_late_loss.toFixed(3)} vs 회귀 ${e.regression_late_loss.toFixed(3)}로 ${e.grid_late_loss > e.regression_late_loss * 1.01 ? '<b>회귀가 더 좋았습니다</b>' : '<b>둘이 비슷했습니다</b>'}. 그래서 배포 모델은 회귀 방식을 그대로 씁니다.`;
  }
  function heat() {
    const S = heatMode === 'full' ? CC.grid_full[Q] : CC.grid_walk_forward[Q], M = S.heatmaps_min_over_others[pair], base = S.best_loss;
    const [ci, cj] = pair.split('|'), reg = CC.grid_full[Q].regression_coef, g = CC.grid, n = g.length;
    const sg = c => (reg[c] < 0 ? -1 : 1), idx = c => Math.round(Math.abs(reg[c]) / 0.02), bidx = c => Math.round(Math.abs(S.best_coef[c]) / 0.02);
    const cells = [];
    for (let r = n - 1; r >= 0; r--) for (let c = 0; c < n; c++) {
      const v = M[r][c], pc = (v / base - 1) * 100, cls = HCLS.find(h => pc <= h[0]);
      const isReg = r === idx(ci) && c === idx(cj), isBest = r === bidx(ci) && c === bidx(cj);
      cells.push(`<div class="cell${isReg ? ' reg' : ''}${isBest ? ' best' : ''}" tabindex="-1" role="gridcell" style="background:${cls[1]}" data-r="${r}" data-c="${c}" data-p="${pc.toFixed(2)}"></div>`);
    }
    const hm = document.getElementById('heat'); hm.innerHTML = cells.join('');
    hm.querySelectorAll('.cell').forEach(d => {
      const html = () => `<b>${p1(+d.dataset.p)}</b> 최저 대비 손실<br>${short(ci)} ${f3(sg(ci) * g[+d.dataset.r])} · ${short(cj)} ${f3(sg(cj) * g[+d.dataset.c])}<br><span class="muted">나머지 계수는 이 칸에서 가장 좋은 값</span>`;
      d.addEventListener('pointermove', e => showTip(e.clientX, e.clientY, html())); d.addEventListener('pointerleave', hideTip);
      d.addEventListener('focus', () => atEl(d, html())); d.addEventListener('blur', hideTip);
    });
    const first = hm.querySelector('.reg') || hm.firstElementChild; if (first) first.tabIndex = 0;
    document.getElementById('heatY').textContent = `↑ ${short(ci)} 계수 (0 → ${f3(sg(ci) * g[n - 1])})`;
    document.getElementById('heatX').textContent = `${short(cj)} 계수 (0 → ${f3(sg(cj) * g[n - 1])}) →`;
    document.getElementById('heatLegend').innerHTML = HCLS.map(h => `<span><span class="sw" style="background:${h[1]}"></span>${h[2]}</span>`).join('') + `<span>◯ 회귀 계수(배포)</span><span>× 이 기준의 격자 최저</span>`;
    document.getElementById('heatSay').innerHTML = heatMode === 'full'
      ? `각 칸은 두 계수를 그 값으로 고정하고 나머지 세 계수는 가장 좋은 값으로 둘 때의 손실입니다. 진한 영역(최저 +1% 이내)이 넓을수록 "비중이 하나로 안 정해진다"는 뜻입니다. ◯(회귀)과 ×(격자 최저)가 같은 곳이거나 바로 옆입니다.`
      : `같은 지도를 시간순 시험(2024년 7월~2025년 12월 새 종목) 손실로 다시 그린 것입니다. 시험 답을 보고 그린 지도라 ×는 실제로 미리 알 수 없습니다. 공모금액처럼 ×가 ◯에서 멀리(가장자리) 있으면 "최근 종목에서는 그 변수 효과가 더 컸을 수 있다"는 신호로, 새 상장 종목으로 계속 추적합니다.`;
    // keyboard: arrows move focus inside the grid
    hm.onkeydown = e => {
      const cur = document.activeElement; if (!cur.classList.contains('cell')) return;
      const i = [...hm.children].indexOf(cur), d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: n, ArrowUp: -n }[e.key];
      if (d === undefined) return; e.preventDefault();
      const nx = hm.children[i + d]; if (nx) { cur.tabIndex = -1; nx.tabIndex = 0; nx.focus(); }
    };
  }
  function conclusion() {
    document.getElementById('ccConclusion').innerHTML = `<b>정리</b> · ① 계수는 사람이 정한 값이 아니라 손실이 가장 낮은 점입니다(손실 곡선·격자 두 방법으로 확인). ② 각 변수가 목표가를 올리는지 내리는지(방향)는 확실합니다. ③ 크기와 비중은 ±50% 정도 흔들릴 수 있습니다(${qName[Q]} 비중 범위: ${feats.map(c => `${short(c)} ${CC.bootstrap[Q]['변수'][c].share_pct_ci95[0].toFixed(0)}~${CC.bootstrap[Q]['변수'][c].share_pct_ci95[1].toFixed(0)}%`).join(', ')}). 그래서 위 계산 과정의 "영향력"은 정확한 상수가 아니라 가장 그럴듯한 대표값으로 보세요.`;
  }
  function all() { lossCurves(); bootstrap(); grid(); conclusion(); }
  el.querySelectorAll('[data-q]').forEach(b => b.addEventListener('click', () => { Q = b.dataset.q; el.querySelectorAll('[data-q]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); all(); }));
  el.querySelectorAll('[data-hm]').forEach(b => b.addEventListener('click', () => { heatMode = b.dataset.hm; el.querySelectorAll('[data-hm]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); heat(); }));
  all();
  // the section starts folded (width 0): redraw the width-dependent chart when it opens or the window resizes
  el.closest('details').addEventListener('toggle', bootstrap);
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(bootstrap, 150); });
})();

// ---------- 매도 전략 시험 ----------
(function sellNote() {
  const el = document.getElementById('sellNote'), S = DATA.sell;
  if (!S) { el.hidden = true; return; }
  const g = S['구간']['개발(2024Q3~2025Q4)'], st = g['전략'];
  el.innerHTML = `<b>이 목표가로 지정가를 걸면 이득일까?</b> 과거 ${g.n}종목에서 상장일에 이렇게 팔았다면 평균: 시가 매도 <b>${fx(st['시가 매도']['평균'])}배</b> · 보수 하단 지정가 ${fx(st['보수 하단 지정가']['평균'])}배 · 중앙 지정가 ${fx(st['Q50 지정가']['평균'])}배 · 종가 매도 ${fx(st['종가 매도']['평균'])}배. 목표가에 지정가를 걸어도 <b>그냥 시가에 파는 것보다 낫지 않았습니다</b>(${pct(g['시가가_보수하단_이상'])}는 시가가 이미 보수 하단보다 높았음). 목표가는 "이 정도까지 갈 가능성"으로 읽으세요. 이 모델이 잘하는 것은 좋은 종목과 나쁜 종목을 가르는 일(순위 상관 ${fx(g['순위상관_예측Q50']['실제고가'])})이라 ① 청약 판단에 더 쓸모가 있습니다.`;
})();

// ---------- ① 청약할까? ----------
const SB = DATA.sub, SE = DATA.subEval;
const SUB_FIELDS = [
  { key: '공모가', label: '확정 공모가', unit: '원', step: 100, help: '발행조건확정 공시(수요예측 뒤)의 확정 공모가.' },
  { key: '공모주식수', label: '공모 주식 수', unit: '주', step: 1000, help: '이번에 공모하는 총 주식 수(신주 + 구주매출). 공모금액 = 공모가 × 주식 수.' },
  { key: '확약신청률', label: '의무보유 확약 신청률', unit: '%', step: 0.1, help: '수요예측 결과 "확약기간별 참여내역": 확약한 신청 수량 ÷ 전체 신청 수량.' },
  { key: '밴드상단초과신청비율', label: '밴드 상단 초과 신청 비율', unit: '%', step: 0.1, help: '수요예측 "신청가격 분포"에서 희망밴드 상단보다 높은 가격을 쓴 수량 ÷ 전체(상단과 같은 가격은 빼고).' },
  { key: '기관수요예측경쟁률', label: '기관 수요예측 경쟁률', unit: '대 1', step: 1, help: '균등 배정 주식 수를 어림할 때만 씁니다.' },
  { key: '청약일분위기', label: '최근 공모주 분위기 (청약일 기준)', unit: '배', step: 0.01, help: '청약 시작일 전에 상장한 직전 공모주 3개의 "상장일 고가 ÷ 공모가" 평균.' },
];
function subPreset(kind) {
  const Q = SB.input_quantiles_recent, row = {};
  const good = { 확약신청률: 75, 밴드상단초과신청비율: 75, 기관수요예측경쟁률: 75, 청약일분위기: 75, 공모주식수: 25 };
  for (const f of SUB_FIELDS) {
    const g = good[f.key];
    const q = kind === 'mid' || g === undefined ? 50 : kind === 'strong' ? g : 100 - g;
    row[f.key] = Q[f.key][String(q)];
  }
  return row;
}
function subZ(part, feats, row, standardize = true) {
  const logs = new Set(SB.log_features);
  return feats.map(c => {
    let v = row[c];
    if (v === null || v === undefined || Number.isNaN(v)) v = part.fill[c];
    else if (logs.has(c)) v = Math.sign(v) * Math.log1p(Math.abs(v));
    return standardize ? (v - part.mean[c]) / part.std[c] : v;
  });
}
function subPredict(row) {
  const { floor, cap } = SB.price_band, B = SB.band;
  const zb = subZ(B, B.features, row);
  const raw = Object.values(B.quantiles).map(p => Math.min(cap, Math.max(floor, Math.exp(dot(zb, p.coef) + p.intercept)))).sort((a, b) => a - b);
  const L = SB.loss, up = Math.min(0.999, Math.max(0.001, 1 / (1 + Math.exp(-(dot(subZ(L, L.features, row), L.coef) + L.intercept)))));
  const H = SB.shares, shares = Math.exp(dot(subZ(H, H.features, row, false), H.coef) + H.intercept);
  return { Q20: raw[0], Q50: raw[1], Q80: raw[2], loss: 1 - up, shares };
}
const subInputs = Object.fromEntries(SUB_FIELDS.map(f => [f.key, el[f.key]]));
if (SB) document.getElementById('subVer').textContent = SB.model_version;
function subRead() {
  const row = {};
  for (const f of SUB_FIELDS) row[f.key] = val(f.key);
  row['공모금액'] = row['공모가'] && row['공모주식수'] ? row['공모가'] * row['공모주식수'] : null;
  return row;
}
function pastRuleRows(sample, rules, threshold) {
  const thresholds = new Set(rules.map(rule => rule['규칙'] === '전부 청약' ? 1 : +rule['규칙'].match(/\d+/)[0] / 100));
  thresholds.add(threshold);
  const outcomes = sample.map(r => {
    const listing = { 주관사: r.brokers.map(name => ({ 이름: name })) };
    return { probability: r.lossProbability, net: r.grossWon - (feeFor(listing) ?? FEE_BASE) };
  });
  return [...thresholds].sort((a, b) => a - b).map(rate => {
    const r = { 규칙: rate >= 1 ? '전부 청약' : `손실확률 ${Math.round(rate * 100)}% 이하만`,
      청약: 0, 건너뜀: 0, '손실 종목': 0, '건너뛴 손실 종목': 0, '놓친 이익 종목': 0,
      '총이익(원)': 0, '손실 합(원)': 0, '피한 손실(원)': 0, '놓친 이익(원)': 0 };
    for (const { probability, net } of outcomes) {
      if (rate >= 1 || probability <= rate) {
        r['청약'] += 1;
        r['총이익(원)'] += net;
        if (net < 0) {
          r['손실 종목'] += 1;
          r['손실 합(원)'] += net;
        }
      } else {
        r['건너뜀'] += 1;
        if (net < 0) {
          r['건너뛴 손실 종목'] += 1;
          r['피한 손실(원)'] += net;
        } else if (net > 0) {
          r['놓친 이익 종목'] += 1;
          r['놓친 이익(원)'] += net;
        }
      }
    }
    r['청약당 평균(원)'] = r['청약'] ? r['총이익(원)'] / r['청약'] : 0;
    return r;
  });
}

function subRules() {
  const section = document.getElementById('subSeg').value === 'dev' ? '개발_walk_forward' : '2026_처음평가';
  const block = SE[section];
  const th = +document.getElementById('subTh').value;
  const want = th >= 1 ? '전부 청약' : `손실확률 ${Math.round(th * 100)}% 이하만`;
  const stored = block['판단규칙'].filter(r => r['규칙'] !== '중앙 예측 시가 > 공모가');
  const sample = DATA.subRows?.[section];
  const perBroker = sample?.length === block['점수']['n'];
  const rows = perBroker ? pastRuleRows(sample, stored, th) : stored;
  const all = rows.find(r => r['규칙'] === '전부 청약');
  const avoidOf = r => r['피한 손실(원)'] ?? all['손실 합(원)'] - r['손실 합(원)'];
  const missCount = r => r['놓친 이익 종목'] ?? r['건너뜀'] - r['건너뛴 손실 종목'];
  const withFlatFee = r => r['총이익(원)'] - FEE_BASE * r['청약'];
  const showShare = (amount, baseline) => baseline > 0 ? pct(amount / baseline) : '—';
  const ruleName = r => r['규칙'] === '전부 청약' ? r['규칙'] : '손실 확률 ≤ ' + r['규칙'].match(/\d+/)[0] + '%';
  const impact = (count, amount, color) => `<td class="n">${count}개<span class="cellsub ${Math.round(amount) ? color : 'muted'}">${signWon(amount)}</span></td>`;
  const feeHeader = perBroker ? '' : `<th>수수료 ${won(FEE_BASE)}씩 뺀 총손익 <span class="muted">(전부 대비)</span></th>`;
  document.getElementById('subRules').innerHTML = `<thead><tr><th>규칙</th><th>청약</th><th>청약했는데 손실</th><th>피한 손실</th><th>놓친 이익</th><th>총손익${perBroker ? ' (수수료 반영)' : ''}</th><th>전부 청약 대비</th><th>청약 1번당</th>${feeHeader}</tr></thead><tbody>${rows.map(r => {
    const flatFee = perBroker ? '' : `<td class="n">${won(withFlatFee(r))} <span class="muted">${showShare(withFlatFee(r), withFlatFee(all))}</span></td>`;
    return `<tr class="${r['규칙'] === want ? 'on' : ''}"><td style="white-space:nowrap">${ruleName(r)}</td><td class="n">${r['청약']}</td>${impact(r['손실 종목'], r['손실 합(원)'], 'loss')}${impact(r['건너뛴 손실 종목'], avoidOf(r), 'gain')}${impact(missCount(r), r['놓친 이익(원)'], 'loss')}<td class="n">${won(r['총이익(원)'])}</td><td class="n">${showShare(r['총이익(원)'], all['총이익(원)'])}</td><td class="n">${won(r['청약당 평균(원)'])}</td>${flatFee}</tr>`;
  }).join('')}</tbody>`;
  const mine = rows.find(r => r['규칙'] === want);
  const score = perBroker ? r => r['총이익(원)'] : withFlatFee;
  const best = rows.reduce((a, b) => score(b) > score(a) ? b : a);
  const now = mine ? `${ruleName(mine)} 기준으로 ${mine['청약']}종목에 청약했고 그중 ${mine['손실 종목']}종목이 손실이었습니다. 총손익 ${signWon(mine['총이익(원)'])}. 거른 효과 ${signWon(-avoidOf(mine) - mine['놓친 이익(원)'])}.`
    : `지금 고른 ${pct(th)} 기준은 이 과거 집계표에 아직 없습니다.`;
  const basis = perBroker
    ? '맨 위 무료 증권사 체크를 반영해 종목마다 청약 1건의 수수료를 뺐습니다. 여러 증권사 중 가장 낮은 수수료를 적용하고, 증권사 미확인 건은 2,000원으로 계산합니다.'
    : '과거 평가의 종목별 자료가 없어 기존 집계를 표시합니다. 마지막 열은 종목마다 2,000원씩 뺀 값입니다.';
  document.getElementById('subRulesSay').textContent = `${basis} ${now} 이 구간의 총손익이 가장 높은 기준은 ${ruleName(best)}(${signWon(score(best))})였습니다. 매번 이전 종목으로 학습했습니다. 시가 기준 손실 확률 구분력(AUC) ${fx(block['점수']['손실확률_AUC'])}.`;
}
// CMA_QUOTE_BEGIN
function cmaQuote(values) {
  const keys = ['offerPrice', 'additionalDeposit', 'depositRatioPercent', 'proportionalCompetition', 'cmaNetRatePercent', 'refundDays', 'afterDays'];
  const n = {};
  for (const key of keys) {
    const value = values[key];
    if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) throw new Error('missing:' + key);
    n[key] = Number(value);
    if (!Number.isFinite(n[key])) throw new Error('invalid:' + key);
  }
  const { offerPrice: price, additionalDeposit: deposit, proportionalCompetition: competition } = n;
  if (price <= 0 || deposit < 0 || competition <= 0 || n.depositRatioPercent <= 0 || n.depositRatioPercent > 100 || n.cmaNetRatePercent < 0 || n.cmaNetRatePercent > 100 || n.refundDays < 0 || n.afterDays < 0) throw new Error('invalid:range');
  const ratio = n.depositRatioPercent / 100, annual = n.cmaNetRatePercent / 100;
  if (ratio * competition < 1) throw new Error('additional-payment');
  const shares = deposit / (price * ratio * competition);
  const cost = annual / 365 * (deposit * n.refundDays + shares * price * n.afterDays);
  const breakEven = shares ? price + cost / shares : null;
  if (![shares, cost, breakEven === null ? 0 : breakEven].every(Number.isFinite)) throw new Error('invalid:overflow');
  return { shares, cost, breakEven };
}
// CMA_QUOTE_END

const CMA_FIELDS = [
  { key: 'additionalDeposit', label: '추가 증거금', unit: '원', min: 0, step: 10000, help: '균등 최소 청약 증거금 외에 추가로 넣는 금액. 0원이면 추가 비례 없음.' },
  { key: 'depositRatioPercent', label: '증거금률', unit: '%', min: 0, max: 100, step: 1, help: '해당 공모의 실제 증거금률. 예: 50%라면 50을 입력.' },
  { key: 'proportionalCompetition', label: '비례경쟁률', unit: '대 1', min: 0, step: 1, help: '증권사별 비례경쟁률. 일반청약 경쟁률과 구분하며 마감 전에는 변할 수 있습니다.' },
  { key: 'cmaNetRatePercent', label: 'CMA 세후 연 수익률', unit: '%', min: 0, max: 100, step: 0.01, help: '사용 중인 CMA에서 실제로 받을 세후 연 수익률. 2%라면 2를 입력. 빈 칸은 0%로 대체하지 않습니다.' },
  { key: 'refundDays', label: '환불까지 묶이는 기간', unit: '일', min: 0, step: 1, help: 'CMA에서 돈이 빠진 때부터 환불 후 다시 운용할 때까지의 달력일. 주말·휴일도 포함.' },
  { key: 'afterDays', label: '환불 후 대금 회수까지 기간', unit: '일', min: 0, step: 1, help: '환불 후에도 배정 주식 대금이 묶이는 달력일. 매도 후 CMA에 다시 운용할 수 있을 때까지 포함하세요.' },
];
const cmaInputs = {};
for (const f of CMA_FIELDS) {
  const id = 'cma-' + f.key, div = document.createElement('div'); div.className = 'field';
  div.innerHTML = `<label for="${id}">${f.label}</label><span class="inbox"><input id="${id}" type="number" inputmode="decimal" min="${f.min}" ${f.max === undefined ? '' : `max="${f.max}"`} step="${f.step}"><span class="unit">${f.unit}</span></span><span class="help">${f.help}</span>`;
  document.getElementById('cmaFields').appendChild(div); cmaInputs[f.key] = div.querySelector('input');
}
function cmaRender() {
  const priceText = subInputs['공모가'] ? subInputs['공모가'].value.trim() : '';
  const price = Number(priceText), priceReady = priceText !== '' && Number.isFinite(price) && price > 0;
  document.getElementById('cmaOffer').textContent = priceReady ? won(price) : '—';
  const status = document.getElementById('cmaStatus'), summary = document.getElementById('cmaSummary');
  const table = document.getElementById('cmaPrices'), custom = document.getElementById('cmaCustom');
  summary.innerHTML = ''; table.innerHTML = ''; custom.textContent = '';
  const missing = CMA_FIELDS.filter(f => cmaInputs[f.key].value.trim() === '');
  if (!priceReady || missing.length) {
    status.textContent = '계산 대기 · ' + [!priceReady ? '위 공모가' : '', ...missing.map(f => f.label)].filter(Boolean).join(', ') + ' 입력이 필요합니다.';
    return;
  }
  const values = { offerPrice: price };
  for (const f of CMA_FIELDS) values[f.key] = cmaInputs[f.key].value;
  let quote;
  try { quote = cmaQuote(values); }
  catch (error) {
    status.textContent = error.message === 'additional-payment' ? '이 조건은 배정대금이 추가 증거금보다 커질 수 있습니다. 증권사 배정·추가 납입 규칙을 확인해 주세요.' : '입력값 확인 필요 · 금액·경쟁률·기간은 음수가 될 수 없고, 증거금률은 0% 초과~100%입니다.';
    return;
  }
  if (quote.shares === 0) {
    status.textContent = '추가 증거금이 0원입니다. 균등 최소 청약에 추가 자금을 넣지 않는 기준점입니다.';
    summary.innerHTML = '<dt>추가 배정 근사</dt><dd>0주</dd><dt>추가 CMA 기회비용</dt><dd>0원</dd>';
    return;
  }
  status.textContent = '입력한 조건의 연속 근사입니다. 아래 매도가별 손익을 비교하세요.';
  const breakEven = roundTick(quote.breakEven, 'up');
  summary.innerHTML = `<dt>추가 배정 근사</dt><dd>${fx(quote.shares, 3)}주</dd><dt>포기하는 CMA 이자</dt><dd>${won(Math.round(quote.cost))}</dd><dt>본전 매도가 · 호가 올림</dt><dd>${won(breakEven)}</dd><dt>공모가 대비 필요한 상승</dt><dd>${fx((breakEven / price - 1) * 100, 2)}%</dd>`;
  const cases = [['공모가 −20%', price * 0.8], ['공모가', price], ['+20%', price * 1.2], ['+50%', price * 1.5], ['+100%', price * 2]];
  const saleText = document.getElementById('cmaSale').value.trim();
  if (saleText !== '') {
    const sale = Number(saleText);
    if (!Number.isFinite(sale) || sale < 0) custom.textContent = '직접 정한 매도가는 0원 이상으로 입력해 주세요.';
    else {
      const net = quote.shares * (sale - price) - quote.cost;
      custom.textContent = `${won(sale)}에 판다는 가정: 추가 매매손익에서 CMA 이자를 뺀 금액은 ${net >= 0 ? '+' : '−'}${won(Math.abs(Math.round(net)))}입니다.`;
      cases.push(['직접 입력', sale]);
    }
  }
  // 좁은 화면에서도 가장 중요한 "CMA 이자 뺀 손익"이 잘리지 않게 두 번째 숫자 열에 둔다
  const show = value => Math.round(value) === 0 ? '0원' : `${value > 0 ? '+' : '−'}${won(Math.abs(Math.round(value)))}`;
  const tone = value => Math.round(value) === 0 ? 'muted' : value > 0 ? 'gain' : 'loss';  // + 초록, − 빨강
  table.innerHTML = `<thead><tr><th>매도가 가정</th><th>매도가</th><th>CMA 이자 뺀 손익</th><th>매매손익만</th></tr></thead><tbody>${cases.map(([label, sale]) => {
    const gross = quote.shares * (sale - price), net = gross - quote.cost;
    return `<tr><td style="white-space:nowrap">${label}</td><td class="n">${won(Math.round(sale))}</td><td class="n ${tone(net)}"><b>${show(net)}</b></td><td class="n ${tone(gross)}">${show(gross)}</td></tr>`;
  }).join('')}</tbody>`;
}
for (const input of [...Object.values(cmaInputs), document.getElementById('cmaSale')]) input.addEventListener('input', () => {
  document.getElementById('cmaMode').textContent = '직접 입력한 조건'; cmaRender();
});
document.getElementById('cmaForm').addEventListener('submit', event => event.preventDefault());
document.getElementById('cmaDemo').addEventListener('click', () => {
  const example = { additionalDeposit: 100000000, depositRatioPercent: 50, proportionalCompetition: 2000, cmaNetRatePercent: 2, refundDays: 3, afterDays: 5 };
  for (const [key, value] of Object.entries(example)) cmaInputs[key].value = value;
  document.getElementById('cmaSale').value = '';
  document.getElementById('cmaMode').textContent = '가상 예시 · 세후 연 2% 등은 실제 상품 조건이 아닙니다'; cmaRender();
});
document.getElementById('cmaClear').addEventListener('click', () => {
  for (const input of [...Object.values(cmaInputs), document.getElementById('cmaSale')]) input.value = '';
  document.getElementById('cmaMode').textContent = '실제 조건을 직접 입력'; cmaRender();
});

// ---------- 청약 수수료 ----------
// 2026-11-30 사용자 결정: 맨 위 "수수료 무료 증권사" 카드에서 체크한 증권사가 주관·인수한 종목은 0원, 나머지는 청약 1건 2,000원
// (IBK투자증권은 1,500원). 여러 증권사가 함께 맡으면 가장 싼 곳 기준. 체크는 그 기기 브라우저에 기억한다(처음엔 아무것도 체크 안 됨).
const FEE_BASE = 2000, FEE_BROKER = { IBK투자증권: 1500 };
const FEE_BROKERS = ['한국투자증권', 'NH투자증권', '미래에셋증권', 'KB증권', '삼성증권', '신한투자증권', '대신증권', '키움증권', '하나증권', 'IBK투자증권', '유안타증권', '유진투자증권', '신영증권', 'BNK투자증권'];
const BROKER_ALIAS = { 케이비증권: 'KB증권', 아이비케이투자증권: 'IBK투자증권', 엔에이치투자증권: 'NH투자증권', 신한금융투자: '신한투자증권', 비엔케이투자증권: 'BNK투자증권', 에스케이증권: 'SK증권', 유진증권: '유진투자증권' };
const brkName = n => { const t = String(n || '').replace(/\s/g, ''); return BROKER_ALIAS[t] || t; };
const FEE_KEY = 'ipo-fee-free-brokers';
const feeFree = new Set();
try { const v = JSON.parse(localStorage.getItem(FEE_KEY) || '[]'); if (Array.isArray(v)) for (const n of v) feeFree.add(brkName(n)); } catch (e) { /* 기억 없음 = 체크 없음 */ }
const signWon = v => Math.round(v) === 0 ? '0원' : (v > 0 ? '+' : '−') + won(Math.abs(v));
const brkShort = n => n.replace(/증권$/, '');  // 카드에서는 짧게: 한국투자 · KB · IBK투자
const feeListed = n => FEE_BROKER[n] ?? FEE_BASE;  // 무료 체크가 없을 때 그 증권사 수수료
function feeOpts(r) { return ((r && r['주관사']) || []).map(x => brkName(x['이름'])).filter((n, i, a) => a.indexOf(n) === i).map(n => ({ name: n, role: ((r['주관사'].find(x => brkName(x['이름']) === n)) || {})['역할'], pay: feeFree.has(n) ? 0 : feeListed(n) })).sort((a, b) => a.pay - b.pay); }
function feeFor(r) { const o = feeOpts(r); return o.length ? o[0].pay : null; }
function feeNow() {  // 지금 보는 종목: pay = 실제 계산 금액, paid = 무료 체크가 없었다면
  const r = loaded && loaded.r, opts = feeOpts(r), best = opts[0] || null;
  return { pay: best ? best.pay : FEE_BASE, paid: opts.length ? Math.min(...opts.map(o => feeListed(o.name))) : FEE_BASE, best, opts, r };
}
function feeWhyText(F) {
  if (!F.r) return '예시 종목은 증권사가 없어 수수료 2,000원으로 계산합니다.';
  if (!F.best) return '주관사를 확인하지 못해 수수료 2,000원으로 계산합니다.';
  const list = F.opts.map(o => `${esc(o.name)}${o.role === '인수' ? '(인수)' : ''} ${o.pay ? won(o.pay) : '무료'}`).join(' · ');
  return F.pay === 0 ? `이 종목 증권사: ${list}. 수수료 무료로 체크한 ${esc(F.best.name)}${F.best.role === '인수' ? '(인수 증권사라 배정 물량이 적을 수 있음)' : ''} 기준 0원으로 계산합니다.`
    : `이 종목 증권사: ${list}. 맨 위 "수수료 무료 증권사"에서 체크하면 0원으로 바뀝니다.`;
}
function feeCmpRender(o, price) {  // 예상 이익을 수수료 0원 · 2,000원(IBK 종목은 1,500원도)으로 나란히
  const t = document.getElementById('feeCmp'), F = feeNow();
  document.getElementById('feeWhy').innerHTML = feeWhyText(F);
  if (!o || !price) { t.innerHTML = ''; t.parentElement.hidden = true; return; }
  t.parentElement.hidden = false;
  const sh = o.shares, cols = [...new Set([0, F.paid, FEE_BASE])].sort((a, b) => a - b), on = c => c === F.pay ? ' on' : '';
  const cell = (m, c) => { const v = sh * price * (m - 1) - c; return `<td class="n${on(c)} ${Math.round(v) === 0 ? 'muted' : v > 0 ? 'gain' : 'loss'}">${signWon(v)}</td>`; };
  const be = c => { const m = 1 + c / (sh * price); return m > 4 ? '<span class="down">4배 넘어야</span>' : `${won(roundTick(price * m, 'up'))}<span class="sub">${fx(m)}배</span>`; };
  t.innerHTML = `<caption>1계좌 예상 이익 · 시가에 팔 때 · 수수료별</caption><thead><tr><th>수수료</th>${cols.map(c => `<th class="n${on(c)}">${c ? won(c) : '0원'}${c === F.pay ? `<span class="sub">${F.r ? '이 종목' : '지금'}</span>` : ''}</th>`).join('')}</tr></thead><tbody>
    ${[['중앙', o.Q50], ['나쁘면', o.Q20], ['좋으면', o.Q80]].map(([n, m]) => `<tr><td>${n}<span class="sub">시가 ${fx(m)}배</span></td>${cols.map(c => cell(m, c)).join('')}</tr>`).join('')}
    <tr><td>본전 시가<span class="sub">수수료 포함</span></td>${cols.map(c => `<td class="n${on(c)}">${be(c)}</td>`).join('')}</tr></tbody>`;
}
function feeCardRender() {  // 맨 위 카드: 주요 증권사 + 목록에 나온 증권사, 체크 = 수수료 무료
  const box = document.getElementById('feeBrokers'), names = [...FEE_BROKERS], extra = new Set(feeFree);
  for (const r of (UP && UP['종목']) || []) for (const x of r['주관사'] || []) extra.add(brkName(x['이름']));
  for (const rows of Object.values(DATA.subRows || {})) {
    for (const r of rows) for (const name of r.brokers) extra.add(brkName(name));
  }
  for (const n of [...extra].sort((a, b) => a.localeCompare(b, 'ko'))) if (!names.includes(n)) names.push(n);
  if (box.dataset.key !== names.join('|')) {  // 증권사 목록이 바뀔 때만 다시 만든다(체크 중 포커스 유지)
    box.dataset.key = names.join('|');
    box.innerHTML = names.map(n => `<label class="brk" title="${esc(n)}"><input type="checkbox" data-b="${esc(n)}">${esc(brkShort(n))}${FEE_BROKER[n] ? `<span class="muted">${won(FEE_BROKER[n])}</span>` : ''}</label>`).join('');
    for (const c of box.querySelectorAll('input')) c.addEventListener('change', () => {
      if (c.checked) feeFree.add(c.dataset.b); else feeFree.delete(c.dataset.b);
      try { localStorage.setItem(FEE_KEY, JSON.stringify([...feeFree])); } catch (e) { /* 기억 못 해도 화면은 바뀜 */ }
      feeCardRender(); subRender(); sumRender(); if (UP) upList();
    });
  }
  for (const c of box.querySelectorAll('input')) c.checked = feeFree.has(c.dataset.b);
  const on = names.filter(n => feeFree.has(n));
  document.getElementById('feeSum').textContent = on.length
    ? `체크한 ${on.length}곳(${on.map(brkShort).join('·')})이 맡은 종목은 청약 수수료 0원, 나머지는 1건 2,000원(IBK투자증권 1,500원)으로 계산합니다.`
    : '수수료가 무료인 증권사를 체크하면 그 증권사가 맡은 종목에 0원이 자동 반영됩니다. 체크 없으면 1건 2,000원(IBK투자증권 1,500원).';
  applyLock();
}
{  // 카드 접기: 누른 상태를 그 기기에 기억. 기억이 없으면 체크해 둔 증권사가 있을 때 접힌 채로 시작(체크한 곳은 위 문장에 이름으로 보임)
  const card = document.getElementById('feeCard'), btn = document.getElementById('feeToggle'), KEY = 'ipo-fee-card-folded';
  const setFold = fold => { card.classList.toggle('compact', fold); btn.textContent = fold ? '펼치기' : '접기'; btn.setAttribute('aria-expanded', String(!fold)); };
  let saved = null; try { saved = localStorage.getItem(KEY); } catch (e) { saved = null; }
  setFold(saved === null ? feeFree.size > 0 : saved === '1');
  btn.addEventListener('click', () => {
    const fold = !card.classList.contains('compact'); setFold(fold);
    try { localStorage.setItem(KEY, fold ? '1' : '0'); } catch (e) { /* 기억 못 해도 화면은 접힘 */ }
  });
}

function subRender() {
  if (!SB) return;
  const row = subRead(), th = +document.getElementById('subTh').value;
  const blank = SUB_FIELDS.filter(f => row[f.key] === null);
  if (blank.length) {  // 빈 값을 학습 중앙값으로 채워 계산하지 않는다
    document.getElementById('subVerdict').className = 'verdict skip';
    document.getElementById('subVerdict').innerHTML = `<span class="head">판단 보류</span><span>아직 없는 값이 있어 계산하지 않았습니다: ${blank.map(f => esc(f.key === '청약일분위기' ? '분위기(청약일 기준)' : f.label)).join(', ')}</span>`;
    document.getElementById('subCalib').textContent = '';
    document.getElementById('subLadder').innerHTML = '<div class="rung"><span class="name">시가 예상</span><span class="price">—</span><span class="mult"></span></div>';
    document.getElementById('subShares').innerHTML = '<dt>예상 균등 배정</dt><dd>—</dd>';
    LAST.sub = { blank: blank.map(f => f.key === '청약일분위기' ? '분위기(청약일 기준)' : f.label) };
    feeCmpRender(null, 0); subRules(); cmaRender(); return;
  }
  const o = subPredict(row), price = row['공모가'] || 0;
  const go = o.loss <= th;
  LAST.sub = { o, price };
  document.getElementById('subVerdict').className = 'verdict ' + (go ? 'go' : 'skip');
  document.getElementById('subVerdict').innerHTML = `<span class="head">${go ? '청약 추천' : '건너뛰기 추천'}</span>
    <span>상장일 시가가 공모가보다 낮을 확률 <span class="big">${pct(o.loss)}</span> ${go ? '≤' : '>'} 기준 ${th >= 1 ? '없음' : pct(th)}</span>`;
  const d = SE['개발_walk_forward']['점수'], r = SE['2026_처음평가']['점수'];
  document.getElementById('subCalib').textContent = `참고: 시험에서 손실 확률 평균 예측 ${pct(d['손실확률_평균예측'])} vs 실제 ${pct(d['실제_시가손실비율'])}(2024~2025), ${pct(r['손실확률_평균예측'])} vs ${pct(r['실제_시가손실비율'])}(2026). 실제 손실이 예측보다 조금 더 잦았으니 경계선 근처면 보수적으로 보세요.`;
  const rungs = [['좋으면 Q80', o.Q80, 'up', '시가가 이보다 높을 확률 약 20%'], ['중앙 Q50', o.Q50, 'near', '반반'], ['나쁘면 Q20', o.Q20, 'down', '시가가 이보다 낮을 확률 약 20%']];
  document.getElementById('subLadder').innerHTML = rungs.map(([n, m, mode, note]) =>
    `<div class="rung ${m < 1 ? 'safe' : ''}"><span class="name">${n}</span><span class="price">${price ? won(roundTick(price * m, mode)) : '—'}</span><span class="mult">${fx(m)}배</span><span class="note">${note}${m < 1 ? ' · 공모가 아래' : ''}</span></div>`).join('');
  const sh = o.shares;
  document.getElementById('subShares').innerHTML = `<dt>예상 균등 배정</dt><dd>${sh >= 1 ? fx(sh, 1) + '주' : `1주 받을 확률 약 ${pct(Math.min(1, sh))}(추첨)`}</dd>
    <dt>필요 증거금(10주 기준)</dt><dd>${price ? won(price * 10 * 0.5) : '—'} <span class="muted">(청약 후 돌려받음)</span></dd>`;
  feeCmpRender(o, price);
  subRules();
  cmaRender();
}
if (SB) {
  for (const [key, input] of Object.entries(el)) input.addEventListener('input', () => {
    for (const b of document.querySelectorAll('[data-preset]')) b.setAttribute('aria-pressed', 'false');
    if (loaded) { loaded.edited.add(key); input.closest('.field').classList.add('edited'); srcRender(); }
    renderAll();
  });
  for (const btn of document.querySelectorAll('[data-preset]')) btn.addEventListener('click', () => { upUnload(); applyPreset(btn.dataset.preset); });
  for (const id of ['subTh', 'subSeg']) document.getElementById(id).addEventListener('change', subRender);
  applyPreset('mid');
  const sel = SE && SE['선택'] ? SE['선택'] : null, pick = sel ? sel['앞에서_고른_조합'] : null;
  const c = SB.band.quantiles['0.5'].coef, lc = SB.loss.coef, name = { 확약신청률: '확약 신청률', 밴드상단초과신청비율: '밴드 상단 초과 신청 비율', 공모금액: '공모금액', 청약일분위기: '최근 공모주 분위기(청약일 기준)' };
  document.getElementById('subHow').innerHTML = `
    <p><b>시가 예상(하단·중앙·상단)</b>은 ${SB.band.features.map((f, i) => `${name[f]}(${c[i] > 0 ? '높을수록 ↑' : '클수록 ↓'})`).join(', ')} 세 숫자로 계산합니다. 청약 전에 알 수 있는 숫자 ${sel ? sel['조합수'].toLocaleString('ko-KR') : '2,600여'}가지 조합(1~3개)을 같은 시간순 시험으로 비교했고, ${pick ? `앞 3분기에서 가장 좋았던 조합을 골라 뒤 3분기에 적용해 보니 ${pick['뒤순위']}위였습니다(손실 ${fx(pick['뒤3분기'], 3)}, 과거 분포만 쓰면 ${fx(sel['과거분포']['뒤3분기'], 3)})` : ''}.</p>
    <p><b>손실 확률</b>은 같은 세 숫자에 최근 공모주 분위기를 더한 로지스틱 회귀입니다. 가장 큰 힘은 확약 신청률입니다(1단계 높을 때 영향 ${fx(lc[0])}, 다음 분위기 ${fx(lc[3])}).</p>
    <p><b>균등 배정 주식 수</b>는 공모 주식 수·공모금액·기관 경쟁률·확약·분위기로 어림합니다. 공모 주식이 많을수록 늘고, 인기가 많을수록(기관 경쟁률·분위기) 계좌가 몰려 줄어듭니다.</p>`;
  document.getElementById('subWarn').innerHTML = `<b>주의</b> · ① 밴드 상단 초과 신청 비율은 2024년 11월 이후 공모가를 밴드 위로 정하는 관행이 사라지면서 값이 크게 낮아졌습니다(반기 중앙값 ${sel ? Object.entries(sel['밴드상단초과신청비율_반기중앙값']).filter(([k]) => k >= '2024H1').map(([k, v]) => `${k} ${fx(v, 0)}%`).join(', ') : ''}). 지금 값은 대부분 0~10%입니다. 새 종목이 쌓이면 다시 점검합니다. ② 청약 경쟁률과 첫날 시장 분위기는 청약 전에는 모릅니다. ③ 판단은 "시가에 판다"를 기준으로 합니다.`;
}

// ---------- 상장 예정 목록 · 클릭 자동 입력 ----------
// 목록은 맥미니가 공시(DART)·시세(KRX)로 매일 만든 자료(DATA.upcoming). 없으면 이 영역은 숨는다.
// ---------- 수정 잠금 ----------
// EDIT_LOCK이 있으면 처음에는 보기 전용: 입력칸·예시·청약 기준·가격 구간·CMA·목록 값 지우기 버튼을 잠근다(목록에서 종목 보기는 누구나).
// 비밀번호는 사이트에 없고 PBKDF2-SHA256 결과만 둔다. 화면에서만 잠그는 장치라 마음먹고 우회하면 막을 수 없다(바꿔도 그 사람 화면만 바뀜).
const EDIT_LOCK = { salt: 'b2dbf7bfb6a8ff9d56c31d74b330225c', iter: 600000, hash: 'fb240ac5f3e98cf736247749a861ea817f0bfa930e9cf26ef5f6278f67520fe4' };  // 2026-11-30 사용자가 make_edit_lock.html로 만든 지문(비밀번호 아님). null로 바꾸면 잠금 없음
const LOCK_KEY = 'ipo-edit-unlocked';
let editLocked = false;
try { editLocked = !!EDIT_LOCK && localStorage.getItem(LOCK_KEY) !== EDIT_LOCK.hash; } catch (e) { editLocked = !!EDIT_LOCK; }
const LOCK_SEL = '#form input, #form button, #subTh, #rLo, #rHi, #cmaPanel input, #cmaPanel button, #srcBox button, #feeBrokers input';
function applyLock() {
  for (const node of document.querySelectorAll(LOCK_SEL)) node.disabled = editLocked;
  const btn = document.getElementById('lockBtn');
  btn.hidden = !EDIT_LOCK;
  btn.setAttribute('aria-pressed', String(!editLocked));
  document.getElementById('lockLabel').textContent = editLocked ? '보기 전용 · 잠금 풀기' : '수정 중 · 다시 잠그기';
  document.getElementById('lockShackle').setAttribute('d', editLocked ? 'M8 11V7a4 4 0 0 1 8 0v4' : 'M8 11V7a4 4 0 0 1 7.5-2');
}
const hexOf = buf => [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');
async function lockHash(pw) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(EDIT_LOCK.salt.match(/../g).map(h => parseInt(h, 16)));
  return hexOf(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: EDIT_LOCK.iter, hash: 'SHA-256' }, key, 256));
}
document.getElementById('lockBtn').addEventListener('click', () => {
  if (!editLocked) { editLocked = true; try { localStorage.removeItem(LOCK_KEY); } catch (e) {} applyLock(); return; }
  const bar = document.getElementById('lockBar'); bar.hidden = !bar.hidden;
  if (!bar.hidden) document.getElementById('lockPw').focus();
});
document.getElementById('lockCancel').addEventListener('click', () => { document.getElementById('lockBar').hidden = true; document.getElementById('lockPw').value = ''; });
document.getElementById('lockBar').addEventListener('submit', async event => {
  event.preventDefault();
  const pw = document.getElementById('lockPw').value, msg = document.getElementById('lockMsg');
  if (!pw || !EDIT_LOCK) return;
  let ok = false;
  try { ok = (await lockHash(pw)) === EDIT_LOCK.hash; } catch (e) { msg.textContent = '이 브라우저에서는 잠금을 풀 수 없습니다(https에서 열어 주세요).'; return; }
  if (!ok) { msg.textContent = '비밀번호가 맞지 않습니다.'; return; }
  editLocked = false; try { localStorage.setItem(LOCK_KEY, EDIT_LOCK.hash); } catch (e) {}
  document.getElementById('lockPw').value = ''; document.getElementById('lockBar').hidden = true;
  msg.textContent = '이 기기에서는 다음에 열어도 풀린 상태로 기억합니다.';
  applyLock();
});
function esc(v) { return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
let UP = DATA.upcoming;  // 게시본에서는 upcoming.json(맥미니가 매일 올림)으로 바뀐다
const DOW = '일월화수목금토';
function md(s) {
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  return `${m}/${d}(${DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`;
}
function dartLink(no, text) { return /^\d{14}$/.test(no || '') ? `<a href="https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${no}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text); }
const NOW_STAGES = new Set(['청약 전', '청약 중']);
function upPrice(r) {
  const p = r['공모가'];
  if (p['확정']) return `${won(p['확정'])} <span class="muted">확정</span>`;
  if (p['밴드']) return `${Math.round(p['밴드'][0]).toLocaleString('ko-KR')}~${won(p['밴드'][1])} <span class="muted">희망</span>`;
  return '<span class="muted">공모가 미확인</span>';
}
function upBrokers(r) {
  const lead = r['주관사'].filter(x => x['역할'] !== '인수').map(x => brkName(x['이름'])), other = r['주관사'].filter(x => x['역할'] === '인수').map(x => brkName(x['이름']));
  return lead.length ? esc(lead.join('·')) + (other.length ? ` <span class="muted">+ 인수 ${esc(other.join('·'))}</span>` : '') : '<span class="muted">주관사 미확인</span>';
}
// 청약 기준: 위 ① 콤보박스 값(확정 기준 40%, 2026-12-02 사용자 결정 — 그전 20%. 2026-11-30에도 잠깐 40%였다가 같은 날 되돌렸음). 맥미니가 저장한 판단 대신 저장된 손실 확률을 이 값과 비교한다.
const TH_CONFIRMED = 0.4;
function curTh() { return +document.getElementById('subTh').value; }
function thLabel(th = curTh()) { return th >= 1 ? '기준 없음(전부 청약)' : `손실 확률 ${pct(th)} 이하`; }
function goBy(j, th = curTh()) { return !!j && j['손실확률'] != null && (th >= 1 || j['손실확률'] <= th); }
function upNetWin(r) {  // 상장한 종목: 1계좌 손익(시가 매도, 수수료 뺌)이 0 이상이면 이익. 주식 수·공모가를 모르면 시가 ≥ 공모가
  const res = r['상장결과'], j = r['청약판단'] || {}, price = (r['청약입력'] || {})['공모가'] || (r['공모가'] || {})['확정'];
  if (!res || res['시가배수'] == null) return null;
  const sh = (r['참고'] || {})['실제균등배정근사'] ?? j['예상균등주'];
  return sh != null && price ? sh * price * (res['시가배수'] - 1) - (feeFor(r) ?? FEE_BASE) >= 0 : res['시가배수'] >= 1;
}
function upCall(r) {
  const j = r['청약판단'], res = r['상장결과'];
  if (r['단계'] === '철회') return ['wait', '철회', j ? `사전 판단 ${goBy(j) ? '청약' : '건너뛰기'} · ${pct(j['손실확률'])}` : ''];
  if (res) {
    if (!j) return ['wait', `시가 ${fx(res['시가배수'])}배`, '사전 판단 없음'];
    const go = goBy(j), ok = go === upNetWin(r);  // 맞음 = 초록, 틀림 = 빨강(수수료 뺀 손익 기준)
    return [ok ? 'go' : 'skip', `시가 ${fx(res['시가배수'])}배`, `${go ? '청약' : '건너뛰기'} · ${ok ? '맞음' : '틀림'} · ${pct(j['손실확률'])}`];
  }
  if (r['제외사유']) return ['wait', '모델 대상 아님', r['제외사유']];
  const t = r['상장예측'], price = (r['상장입력'] || {})['공모가'];
  if (t && price && !j) return ['wait', `고가 중앙 ${won(roundTick(price * t['배수']['Q50'], 'near'))}`, `보수 하단 ${won(roundTick(price * t['배수']['보수하단'], 'down'))}`];
  if (j) { const go = goBy(j); return [go ? 'go' : 'skip', go ? '청약' : '건너뛰기', `손실 확률 ${pct(j['손실확률'])}`]; }
  return ['wait', '판단 대기', r['단계'] === '결과 대기' ? '결과 공시 대기' : '수요예측 결과 전'];
}
// 진행 중 목록을 다음 일정(상장 대기는 상장일, 그 밖은 청약 시작일) 기준 이번 주 · 다음 주 · 그 뒤로 묶는다
function upNextDate(r) { return (r['단계'] === '상장 대기' && r['상장예정일']) ? r['상장예정일'] : (r['청약'] || [])[0] || null; }
function upGroupOf(r, base) {
  const d = upNextDate(r); if (!d || !base) return '일정 미정';
  const day = s2 => new Date(s2 + 'T00:00:00Z'), b = day(base), mon = new Date(b); mon.setUTCDate(b.getUTCDate() - ((b.getUTCDay() + 6) % 7));
  const diff = (day(d) - mon) / 86400000;
  return diff < 7 ? '이번 주' : diff < 14 ? '다음 주' : '그 뒤';
}
function upWeekRange(k, base) {  // 묶음 머리에 붙일 날짜 범위(월~일)
  if (!base || k === '일정 미정') return '';
  const b = new Date(base + 'T00:00:00Z'), mon = new Date(b); mon.setUTCDate(b.getUTCDate() - ((b.getUTCDay() + 6) % 7));
  const iso = add => { const d = new Date(mon); d.setUTCDate(d.getUTCDate() + add); return d.toISOString().slice(0, 10); };
  return k === '그 뒤' ? `${md(iso(14))}부터` : k === '다음 주' ? `${md(iso(7))} ~ ${md(iso(13))}` : `${md(iso(0))} ~ ${md(iso(6))}`;
}
function groupHead(tag, name, range, n) {
  const h = document.createElement(tag); h.className = 'upgroup';
  h.innerHTML = `<span class="gname">${esc(name)}</span>${range ? `<span class="grange">${esc(range)}</span>` : ''}<span class="gn">${n}건</span>`;
  return h;
}
let upTab = 'live';
function upShowTab(which) {
  upTab = which;
  for (const [id, key, box] of [['upTabLive', 'live', 'upList'], ['upTabPast', 'past', 'upPast']]) {
    document.getElementById(id).setAttribute('aria-selected', String(key === which));
    document.getElementById(box).hidden = key !== which;
  }
}
document.getElementById('upTabLive').addEventListener('click', () => upShowTab('live'));
document.getElementById('upTabPast').addEventListener('click', () => upShowTab('past'));
function upRow(r) {
  const [cls, call, why] = upCall(r), sub = r['청약'] || [], listing = md(r['상장예정일'] || (r['상장결과'] || {})['상장일']);
  const month = (r['상장예정일사유'] || '').match(/\d{4}\s*년\s*(\d{1,2})\s*월\s*(중|초|말|경)/);
  const today = UP && r['상장예정일'] && r['상장예정일'] === UP['기준일'];
  const d0 = v => v ? md(v).replace(/\(.\)$/, '') : null, ls = d0(r['상장예정일'] || (r['상장결과'] || {})['상장일']);  // 목록에서는 요일 없이
  const subTxt = sub[0] ? `청약 ${d0(sub[0])}${sub[1] && sub[1] !== sub[0] ? '~' + d0(sub[1]).replace(/^\d+\//, '') : ''}` : '청약 미정';
  const when = r['철회일'] ? `철회 ${d0(r['철회일'])} · ${subTxt}` : r['상장결과'] ? `상장 ${listing}` :
    r['단계'] === '상장 대기' && listing ? `상장 ${listing}${today ? ' · 오늘' : ''}` :
    `${subTxt} · 상장 ${ls || (month ? month[1] + '월 ' + month[2] : '미정')}`;
  const lead = (r['주관사'] || []).filter(x => x['역할'] !== '인수').map(x => brkName(x['이름'])).join('·');
  const t = r['상장예측'], tp = (r['상장입력'] || {})['공모가'];
  const goal = t && tp && r['청약판단'] && !r['상장결과'] ? ` · 고가 중앙 ${won(roundTick(tp * t['배수']['Q50'], 'near'))}` : '';
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'uprow'; b.dataset.id = r.id;
  b.innerHTML = `<span class="info"><span><span class="nm">${esc(r['회사명'])}</span><span class="stage ${NOW_STAGES.has(r['단계']) ? 'now' : ''}">${esc(r['단계'])}</span>${!r['상장결과'] && r['단계'] !== '철회' && feeFor(r) === 0 ? '<span class="feetag">수수료 0원</span>' : ''}</span>
      <span class="sm">${esc(when)}</span><span class="sm">${lead ? esc(lead) + ' · ' : ''}${upPrice(r)}${goal}</span></span>
    <span class="call ${cls}">${esc(call)}<span class="sm">${esc(why)}</span></span>`;
  b.addEventListener('click', () => upLoad(r));
  return b;
}
function renderAll() { render(); subRender(); sumRender(); }
// 요약 카드: 청약 판단(손실 확률 vs 청약 기준) · 고가 목표 중앙 · 보수 하단 · 균등 배정 · (상장했으면) 실제 결과
function sumRender() {
  const S = LAST.sub, L = LAST.sell, th = curTh(), r = loaded && loaded.r;
  document.getElementById('sumTitle').textContent = r ? r['회사명'] : '예시 종목';
  document.getElementById('sumSub').textContent = r ? `${r['단계']}${loaded.edited.size ? ' · 직접 고친 값으로 계산 중' : ''}` : '목록에서 종목을 고르면 그 종목으로 바뀝니다. 숫자는 아래 "입력 숫자"에서 바꿀 수 있습니다.';
  const box = document.getElementById('sumVerd');
  if (!S || S.blank) {
    box.className = 'sumverd verdict hold';
    document.getElementById('sumHead').textContent = '판단 보류';
    document.getElementById('sumLoss').textContent = S && S.blank ? `아직 없는 값: ${S.blank.join(', ')}` : '';
  } else {
    const go = th >= 1 || S.o.loss <= th;
    box.className = 'sumverd verdict ' + (go ? 'go' : 'skip');
    document.getElementById('sumHead').textContent = go ? '청약 추천' : '건너뛰기 추천';
    document.getElementById('sumLoss').innerHTML = `상장일 시가가 공모가보다 낮을 확률 <b class="num">${pct(S.o.loss)}</b> ${go ? '≤' : '>'} 기준 ${th >= 1 ? '없음' : pct(th)}`;
  }
  const key = (k, v, sub) => `<div class="sumkey"><span class="k">${k}</span><span class="v">${v}</span><span class="s">${sub}</span></div>`;
  const keys = [];
  if (L && !L.blank && L.price) {
    keys.push(key('고가 목표 · 중앙', won(roundTick(L.price * L.b.Q50, 'near')), `${fx(L.b.Q50)}배 · 넘을 확률 반반`));
    keys.push(key('지정가 참고 · 보수 하단', won(roundTick(L.price * L.b.safe, 'down')), `${fx(L.b.safe)}배 · 열에 여덟아홉은 닿음`));
  } else keys.push(key('상장일 고가 목표', '—', L && L.after ? '청약 결과 공시가 나오면 계산합니다' : '숫자가 모두 있으면 계산합니다'));
  if (S && !S.blank) {
    const sh = S.o.shares;
    keys.push(key('균등 배정 (1계좌)', sh >= 1 ? fx(sh, 1) + '주' : `추첨 ${pct(Math.min(1, sh))}`, S.price ? `공모가 ${won(S.price)}` : ''));
    if (S.price) {
      const F = feeNow(), g = sh * S.price * (S.o.Q50 - 1);
      keys.push(key('예상 이익 · 중앙', `<span class="${Math.round(g - F.pay) === 0 ? '' : g - F.pay > 0 ? 'gain' : 'loss'}">${signWon(g - F.pay)}</span>`, F.pay ? `수수료 ${won(F.pay)} 뺌 · 무료면 ${signWon(g)}` : `수수료 무료(${esc(F.best ? F.best.name : '')}) · ${won(F.paid)}이면 ${signWon(g - F.paid)}`));
    }
  }
  document.getElementById('sumKeys').innerHTML = keys.join('');
  const act = document.getElementById('sumAct'), res = r && r['상장결과'];
  if (res && res['시가배수'] != null) {
    const j = r['청약판단'], go = goBy(j, th), loss = !upNetWin(r);  // 수수료 뺀 손익 기준
    const word = !j ? '' : go ? (loss ? ['skip', '틀림 · 손실'] : ['go', '맞음 · 이익']) : (loss ? ['go', '맞음 · 손실 피함'] : ['skip', '틀림 · 이익 놓침']);
    act.innerHTML = `<b>실제 결과</b><span class="num">시가 ${fx(res['시가배수'])}배</span><span class="num">고가 ${fx(res['고가배수'])}배</span>${word ? `<span class="pill ${word[0]}">사전 판단 ${go ? '청약' : '건너뛰기'} · ${word[1]}</span>` : ''}`;
    act.hidden = false;
  } else act.hidden = true;
}
function applyPreset(kind) {  // 두 모델의 예시를 한 번에: 청약 판단 쪽 분위수 + 상장일 쪽 분위수
  const sub = subPreset(kind), sell = presetRow({ mid: 'median', strong: 'hot', weak: 'cold' }[kind] || 'median');
  for (const f of ALL) putValue(f.key, sub[f.key] !== undefined ? sub[f.key] : sell[f.key]);
  for (const f of ALL) el[f.key].closest('.field').classList.remove('edited');
  for (const b of document.querySelectorAll('[data-preset]')) b.setAttribute('aria-pressed', String(b.dataset.preset === kind));
  const price = val('공모가');
  if (price) { document.getElementById('rLo').value = Math.round(price); document.getElementById('rHi').value = ''; }
  renderAll();
}
function srcRender() {
  const box = document.getElementById('srcBox');
  if (!loaded) { box.hidden = true; return; }
  const r = loaded.r, ev = { ...(r['청약근거'] || {}), ...(r['상장근거'] || {}) }, miss = { ...(r['청약미공개'] || {}), ...(r['상장미공개'] || {}) };
  const moods = { 청약일분위기: r['분위기'], [MOOD]: r['상장분위기'] };
  const shown = (f, v) => f.key === '공모가' ? won(v) : f.key === '공모주식수' ? Math.round(v).toLocaleString('ko-KR') + '주' : `${fx(v)} ${f.unit}`;
  const groups = GROUPS.map(([title, fields]) => `<li class="fgroup" style="list-style:none; margin-left:-18px">${esc(title)}</li>` + fields.map(f => {
    const v = (r['청약입력'] || {})[f.key] ?? (r['상장입력'] || {})[f.key], e = ev[f.key], m = moods[f.key];
    const mark = loaded.edited.has(f.key) ? ' <b style="color:var(--warn)">직접 고침</b>' : '';
    if (v === undefined || v === null) return `<li><b>${esc(f.label)}</b>: <span class="muted">${esc(miss[f.key] || '아직 공개 전')}</span>${mark}</li>`;
    let src = '';
    if (m && m['종목']) src = `직전 3개 ${m['종목'].map(x => `${esc(x['회사명'] || x['종목'])} ${fx(x['고가배수'])}배`).join(' · ')}${m['상태'] === '잠정' ? ` <b style="color:var(--warn)">잠정</b> (${esc(m['사유'] || '')})` : ''}`;
    else if (e && e['접수번호']) src = dartLink(e['접수번호'], `공시 ${e['공개일'] || ''}`);
    return `<li><b>${esc(f.label)}</b> ${shown(f, v)} <span class="muted">· ${src}</span>${mark}</li>`;
  }).join('')).join('');
  const res = r['상장결과'], day = md((res || {})['상장일'] || r['상장예정일']), sub = r['청약'] || [];
  const open = [...box.querySelectorAll('details')].map(d => d.open);  // 다시 그려도 펼친 칸은 그대로
  const filled = ALL.filter(f => ((r['청약입력'] || {})[f.key] ?? (r['상장입력'] || {})[f.key]) != null).length;
  box.hidden = false;
  box.innerHTML = `<div class="seg-ctl" style="justify-content:space-between"><span><span class="tag">목록에서 불러옴</span> <b>${esc(r['회사명'])}</b> · ${esc(r['단계'])}${sub[0] ? ` · 청약 ${md(sub[0])}` : ''}${day ? ` · 상장 ${day}` : ''} · 자료 기준 ${esc(UP['기준시각'].replace('T', ' ').slice(0, 16))}</span>
      <span class="presets">${loaded.edited.size ? '<button type="button" id="srcRestore">원래 값으로</button>' : ''}<button type="button" id="srcClear">목록 값 지우기</button></span></div>
    <p class="why">${esc(r['단계설명'] || '')} 공시에서 숫자 ${filled}/${ALL.length}개를 채웠습니다.${loaded.edited.size ? ' 직접 고친 값으로 계산 중입니다(공시 기록은 바뀌지 않음).' : ''}</p>
    ${res ? `<p><b>실제 결과</b>: 시가 ${fx(res['시가배수'])}배 · 고가 ${fx(res['고가배수'])}배 (공모가 대비)</p>` : ''}
    <details><summary>숫자 출처 (값 옆 링크 = 그 숫자를 읽은 DART 원문)</summary><ul style="margin-top:8px">${groups}</ul></details>${extraHtml(r)}`;
  box.querySelectorAll('details').forEach((d, i) => { if (open[i]) d.open = true; });
  const restore = document.getElementById('srcRestore'); if (restore) restore.addEventListener('click', () => upLoad(r));
  document.getElementById('srcClear').addEventListener('click', () => { upUnload(); applyPreset('mid'); });
  applyLock();
}
function upUnload() {
  loaded = null;
  for (const f of ALL) el[f.key].closest('.field').classList.remove('edited');
  for (const b of document.querySelectorAll('.uprow')) b.removeAttribute('aria-current');
  srcRender();
}
function upLoad(r, scroll = true) {
  loaded = { r, edited: new Set() };
  for (const f of ALL) { putValue(f.key, (r['청약입력'] || {})[f.key] ?? (r['상장입력'] || {})[f.key]); el[f.key].closest('.field').classList.remove('edited'); }
  for (const b of document.querySelectorAll('[data-preset]')) b.setAttribute('aria-pressed', 'false');
  for (const b of document.querySelectorAll('.uprow')) { if (b.dataset.id === r.id) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }
  const price = val('공모가');  // 가격 구간은 공모가 이상일 확률로 맞추고, 공모가가 없으면 비운다
  document.getElementById('rLo').value = price ? Math.round(price) : ''; document.getElementById('rHi').value = '';
  srcRender(); renderAll();
  if (!scroll) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.getElementById('sumCard').scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });  // 결과 맨 위(요약 카드)
}
function upList() {
  if (!UP || !Array.isArray(UP['종목'])) return;
  feeCardRender();
  const panel = document.getElementById('upPanel'), list = document.getElementById('upList'), past = document.getElementById('upPast');
  list.innerHTML = ''; past.innerHTML = '';
  const rows = UP['종목'], done = r => r['단계'] === '상장' || r['단계'] === '철회';
  const live = rows.filter(r => !done(r)), old = rows.filter(done);
  const order = ['이번 주', '다음 주', '그 뒤', '일정 미정'], groups = Object.fromEntries(order.map(k => [k, []]));
  for (const r of live) groups[upGroupOf(r, UP['기준일'])].push(r);
  const wide = window.matchMedia && matchMedia('(min-width: 1000px)').matches, near = groups[order[0]].length + groups[order[1]].length;
  for (const k of order) {
    if (!groups[k].length) continue;
    groups[k].sort((x, y) => String(upNextDate(x) || '9').localeCompare(String(upNextDate(y) || '9')));
    const fold = !wide && near >= 3 && (k === '그 뒤' || k === '일정 미정');
    const h = groupHead(fold ? 'summary' : 'div', k, upWeekRange(k, UP['기준일']), groups[k].length);
    if (fold) {
      h.querySelector('.gn').insertAdjacentHTML('beforebegin', '<span class="more">펼쳐서 보기</span>');
      const box = document.createElement('details'), inner = document.createElement('div');
      box.className = 'upmore'; inner.className = 'uplist';
      box.open = groups[k].some(r => loaded && loaded.r.id === r.id);
      box.append(h, inner); list.appendChild(box);
      for (const r of groups[k]) inner.appendChild(upRow(r));
    } else {
      list.appendChild(h);
      for (const r of groups[k]) list.appendChild(upRow(r));
    }
  }
  if (!live.length) list.innerHTML = '<p class="muted">지금 진행 중인 공모주가 없습니다.</p>';
  const listed = old.filter(r => r['단계'] === '상장'), pulled = old.filter(r => r['단계'] === '철회');
  for (const [k, part] of [['상장 (최근 순)', listed], ['철회', pulled]]) {
    if (!part.length) continue;
    past.appendChild(groupHead('div', k, '', part.length));
    for (const r of part) past.appendChild(upRow(r));
  }
  if (!old.length) past.innerHTML = '<p class="muted">최근 상장·철회 종목이 없습니다.</p>';
  document.getElementById('upLiveN').textContent = live.length;
  document.getElementById('upPastN').textContent = old.length;
  upShowTab(upTab);
  const S = UP['요약'] || {}, krxGap = ((S['원천'] || {})['오류'] || []).some(e => e['원천'] === 'KRX');
  document.getElementById('upMeta').innerHTML = `${esc(UP['기준시각'].replace('T', ' ').slice(5, 16).replace('-', '/'))} 자료 · 청약 기준 <b>${esc(thLabel())}</b>`;
  document.getElementById('upSrc').innerHTML = `자료 기준 ${esc(UP['기준시각'].replace('T', ' ').slice(0, 16))} · DART 공시와 KRX 시세(${esc(S['KRX최신거래일'] || '')}까지${krxGap ? ', 그다음 거래일 시세는 아직 제공 전' : ''}). 청약 기준은 오른쪽 요약 카드의 콤보박스로 바꾸면 목록·성적표도 바로 바뀝니다(확정 기준 ${pct(TH_CONFIRMED)}). 상장 예정일은 KIND 공모기업현황(주관사 제공, 청약일이 최신 공시와 같을 때만)과 청약 뒤 증권발행실적보고서에서 가져옵니다. 개인 연구용 계산 결과이며 투자 권유가 아닙니다.`;
  panel.hidden = false;
  document.getElementById('cardSec').hidden = !(UP['성적표'] && (UP['성적표']['종목'] || []).length);
  renderCard();
  sumRender();
  if (loaded) {  // 새 자료가 와도 보던 종목은 유지하고, 직접 고친 값이 없으면 새 값으로 바꾼다
    const again = rows.find(r => r.id === loaded.r.id);
    if (again && !loaded.edited.size) upLoad(again, false);
    else for (const b of document.querySelectorAll('.uprow')) if (b.dataset.id === loaded.r.id) b.setAttribute('aria-current', 'true');
  }
}
function upAccept(next) {  // 더 새 자료만 받는다
  if (!next || !Array.isArray(next['종목'])) return false;
  if (UP && UP['기준시각'] && String(next['기준시각']) < String(UP['기준시각'])) return false;
  UP = next; upList(); return true;
}
applyLock();
feeCardRender();
upList();
// 청약 기준을 바꾸면 목록·성적표의 사전 판단도 다시 계산한다(① 판단과 과거 성적 표는 subRender가 처리)
document.getElementById('subTh').addEventListener('change', () => { sumRender(); if (UP) upList(); });
// 게시본(GitHub Pages)은 목록을 따로 둔 upcoming.json에서 읽는다. 맥미니가 평일 08:30·18:30에 그 파일을 올린다. 저장소판(파일 하나)에는 없어서 조용히 넘어간다.
if (location.protocol === 'https:') fetch('upcoming.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(upAccept).catch(() => {});

// ---------- 참고 정보(모델 입력 아님) ----------
function extraHtml(r) {
  const x = r['참고'] || {}, rows = [];
  const add = (k, v) => { if (v !== undefined && v !== null && v !== '') rows.push(`<dt>${esc(k)}</dt><dd>${v}</dd>`); };
  const n0 = v => v === undefined || v === null ? null : Math.round(v).toLocaleString('ko-KR');
  add('증거금률', x['증거금률'] != null ? `${fx(x['증거금률'], 0)}%` : null);
  add('납입·환불일', r['납입일'] ? `${md(r['납입일'])} <span class="muted">(보통 환불일과 같음)</span>` : null);
  add('신주 / 구주매출', x['구주매출비율'] != null ? `구주매출 ${fx(x['구주매출비율'], 1)}%` : null);
  add('특례상장', x['특례상장여부'] ? esc(x['특례상장여부']) : null);
  add('벤처캐피털 투자', x['벤처캐피털투자여부'] ? esc(x['벤처캐피털투자여부']) : null);
  add('최대주주 지분율(공모 후)', x['최대주주지분율'] != null ? `${fx(x['최대주주지분율'], 1)}%` : null);
  add('공모가 산정 PER', x['평가주가수익비율'] != null ? `${fx(x['평가주가수익비율'], 1)}배` : null);
  add('수요예측 참여 기관', x['수요예측참여기관수'] != null ? `${n0(x['수요예측참여기관수'])}곳` : null);
  add('가격 미제시 신청', x['가격미제시신청비율'] != null ? `${fx(x['가격미제시신청비율'], 1)}%` : null);
  add('청약 계좌 수', x['청약계좌수'] != null ? `${n0(x['청약계좌수'])}건` : null);
  add('실제 균등 배정(1계좌 근사)', x['실제균등배정근사'] != null ? `${fx(x['실제균등배정근사'], 2)}주` : null);
  add('기관 배정 중 확약 물량', x['최종배정확약률'] != null ? `${fx(x['최종배정확약률'], 1)}%` : null);
  if (x['예정우리사주배정'] != null || x['실제우리사주배정'])
    add('우리사주 배정', `${x['예정우리사주배정'] != null ? `예정 ${n0(x['예정우리사주배정'])}주 · ` : ''}실제 ${n0(x['실제우리사주배정'] || 0)}주${x['우리사주실권'] ? ` <span class="down">(실권 ${n0(x['우리사주실권'])}주)</span>` : ''}`);
  const locks = (x['확약해제'] || []).map(l => `<li>${md(l['해제일'])} · ${esc(l['기간'])} 확약 해제 <b class="num">${n0(l['주식수'])}주</b>${l['상장주식대비'] != null ? ` <span class="muted">(상장 주식의 ${l['상장주식대비'] < 0.01 ? '0.01% 미만' : fx(l['상장주식대비'], 2) + '%'})</span>` : ''}</li>`).join('');
  const src = Object.entries(x['출처'] || {}).map(([k, no]) => dartLink(no, k)).join(' · ');
  if (!rows.length && !locks) return '';
  return `<details><summary>참고 정보 (모델 입력 아님)</summary><div style="display:grid; gap:8px; margin-top:8px">
    <dl class="kv">${rows.join('')}</dl>
    ${locks ? `<div><b>기관 확약 해제 일정</b> <span class="muted">(상장일 기준, 최대주주 등 보호예수 제외)</span><ul>${locks}</ul></div>` : ''}
    ${src ? `<p class="why">원문: ${src}</p>` : ''}</div></details>`;
}

// ---------- 성적표 ----------
function renderCard() {
  const C = UP && UP['성적표'];
  const facts = document.getElementById('cardFacts'), note = document.getElementById('cardNote'), table = document.getElementById('cardTable');
  if (!C || !C['종목'] || !C['종목'].length) { document.getElementById('cardMiss').innerHTML = ''; facts.innerHTML = ''; note.textContent = '아직 상장한 종목 기록이 없습니다.'; table.innerHTML = ''; return; }
  const S = C['요약'], j = S['청약판단'], h = S['상장일고가'], th = curTh();
  document.getElementById('cardTh').textContent = thLabel(th);
  document.getElementById('cardSum').textContent = '';
  const rate = (a, b) => b ? `${Math.round(a / b * 100)}%` : '—';
  const judged = C['종목'].filter(x => x['청약판단']), lossOf = x => x['시가배수'] < 1;  // 기준을 바꾸면 세는 수도 다시
  const goL = judged.filter(x => goBy(x['청약판단'], th)), skipL = judged.filter(x => !goBy(x['청약판단'], th));
  // 돈으로(1계좌 균등, 시가 매도, 수수료 뺌): 주식 수는 실제 배정이 있으면 실제, 없으면 사전 예상(*). 개수만 세면 2천 원 이익과 10만 원 이익이 같은 1건이 된다.
  // 수수료는 맨 위 "수수료 무료 증권사" 카드 기준(주관사를 모르면 2,000원). 손익이 수수료보다 작으면 손실로 센다(예: 시가 +1,500원 − 수수료 2,000원 = −500원).
  const brokersOf = x => x['주관사'] || ((UP['종목'] || []).find(r => r.id === x.id) || {})['주관사'] || null;
  const feeRow = x => { const b = brokersOf(x); return b && b.length ? feeFor({ 주관사: b }) : FEE_BASE; };
  const shOf = x => x['실제균등배정근사'] ?? (x['청약판단'] || {})['예상균등주'];
  const grossOf = x => { const k = shOf(x); return k != null && x['공모가'] ? k * x['공모가'] * (x['시가배수'] - 1) : null; };
  const wonOf = x => { const g = grossOf(x); return g == null ? 0 : g - feeRow(x); };
  const netLoss = x => grossOf(x) == null ? lossOf(x) : wonOf(x) < 0;  // 수수료 뺀 손익 기준 손실
  const n = { 청약: goL.length, 청약중손실: goL.filter(netLoss).length, 건너뜀: skipL.length,
    건너뛴손실: skipL.filter(netLoss).length, 건너뛴이익: skipL.filter(x => !netLoss(x)).length };
  const sumW = xs => xs.reduce((a, x) => a + wonOf(x), 0);
  const gW = sumW(goL), allW = sumW(judged), avoidW = sumW(skipL.filter(x => wonOf(x) < 0)), missW = sumW(skipL.filter(x => wonOf(x) > 0));
  const realN = judged.filter(x => x['실제균등배정근사'] != null).length;
  const toneW = v => Math.round(v) === 0 ? '' : v > 0 ? 'gain' : 'loss';
  document.getElementById('cardSum').textContent = `· ${judged.length}종목 · ${esc(thLabel(th))}: 청약 ${n['청약']}(손실 ${n['청약중손실']}) · 건너뜀 ${n['건너뜀']} · 총이익 ${signWon(gW)}`;
  // 예측한 손실 확률 평균 vs 실제 손실 비율: 지금 기준의 청약 묶음 · 건너뛴 묶음 · 전체(기준과 무관)
  const cal = xs => xs.length ? [xs.reduce((sum, x) => sum + x['청약판단']['손실확률'], 0) / xs.length, xs.filter(lossOf).length / xs.length] : null;
  const cg = cal(goL), cs = cal(skipL), ca = cal(judged) || [0, 0];
  facts.innerHTML = [
    `<div class="fact"><span class="big ${toneW(gW)}">${signWon(gW)}</span><span>"청약" ${n['청약']}종목(그중 손실 ${n['청약중손실']}개)을 1계좌 균등으로 받아 시가에 팔았다면(수수료 뺌). 전부 청약했다면 ${signWon(allW)}${allW > 0 ? ` — 이 기준은 그 ${pct(gW / allW)}` : ''}.</span></div>`,
    skipL.length ? `<div class="fact"><span class="big ${toneW(-avoidW - missW)}">거른 효과 ${signWon(-avoidW - missW)}</span><span>건너뛴 ${n['건너뜀']}종목 중 손실 ${n['건너뛴손실']}개(${signWon(avoidW)})를 피했고, 이익 ${n['건너뛴이익']}개(${signWon(missW)})를 놓쳤습니다.</span></div>`
      : `<div class="fact"><span class="big">0번 건너뜀</span><span>전부 청약 기준이라 거른 종목이 없습니다.</span></div>`,
    `<div class="fact"><span class="big">${cg ? `${pct(cg[0])} vs ${pct(cg[1])}` : '—'}</span><span>"청약" ${goL.length}종목의 예측한 손실 확률 평균 vs 실제로 시가가 공모가 아래였던 비율(수수료와 무관 — 모델이 맞히는 대상)${cs ? ` · "건너뛰기" ${skipL.length}종목 ${pct(cs[0])} vs ${pct(cs[1])}` : ''} · 전체 ${judged.length}종목 ${pct(ca[0])} vs ${pct(ca[1])}(기준과 무관).${goL.length && goL.length < 15 ? ` 청약 종목이 ${goL.length}개뿐이라 한 종목에도 크게 바뀝니다.` : ''}${(cg && cg[1] > cg[0]) || ca[1] > ca[0] ? ' 실제 손실이 예측보다 잦았습니다 — 경계선 근처면 보수적으로.' : ''}</span></div>`,
    `<div class="fact"><span class="big">${rate(h['보수하단도달'], h['종목수'])}</span><span>상장일 고가가 보수 하단 목표가에 닿은 비율(${h['보수하단도달']}/${h['종목수']}). 예측 범위(하단~상단) 안: ${rate(h['Q20_Q80안'], h['종목수'])}, 중앙 예측 오차 중앙값 ${pct(h['중앙오차중앙값'] || 0)}.</span></div>`,
  ].join('');
  // 손실 확률 때문에 놓친 이익 · 피한 손실 · (청약했는데) 손실: 종목과 1계좌 금액, 큰 것부터
  // 색은 판단 기준: 놓친 이익·청약했는데 손실 = 빨강(아쉬움), 피한 손실 = 초록(잘함)
  const missItem = (x, cls) => `<li><span>${esc(x['회사명'])}</span><b class="amt ${Math.round(wonOf(x)) === 0 ? 'muted' : cls}">${signWon(wonOf(x))}${x['실제균등배정근사'] == null ? '*' : ''}</b><span class="pr" title="손실 확률">${pct(x['청약판단']['손실확률'])}</span></li>`;
  const byAmount = xs => xs.slice().sort((a, b) => Math.abs(wonOf(b)) - Math.abs(wonOf(a)));
  const takenLoss = goL.filter(netLoss);
  document.getElementById('cardMiss').innerHTML = [
    ['놓친 이익', '손실 확률이 기준보다 높아 건너뛰었는데 수수료를 빼고도 이익', skipL.filter(x => !netLoss(x)), missW, 'loss'],
    ['피한 손실', '손실 확률이 기준보다 높아 건너뛰었고 실제로 수수료를 빼면 손실', skipL.filter(netLoss), avoidW, 'gain'],
    ['청약했는데 손실', '손실 확률이 기준 이하라 청약했는데 수수료를 빼면 손실', takenLoss, sumW(takenLoss), 'loss'],
  ].map(([title, why, xs, w, cls]) => `<div class="missbox"><div class="misshead"><b>${title}</b><span>${xs.length}종목</span><b class="${Math.round(w) === 0 ? '' : cls}">${signWon(w)}</b><span class="why">${why} · 오른쪽 % = 손실 확률 · 색: 초록 = 잘한 판단, 빨강 = 아쉬운 판단</span></div>${xs.length ? `<ul>${byAmount(xs).map(x => missItem(x, cls)).join('')}</ul>` : '<p class="muted">없음</p>'}</div>`).join('');
  note.innerHTML = `<b>기록 방식</b> · "실시간"은 청약 시작(10시)·상장(9시) 전에 실제로 저장해 둔 예측입니다. "사후 재계산"은 맥미니가 기록을 시작하기 전(2026-11-28) 종목을 <b>그 시점까지 나온 공시만</b> 써서 다시 계산한 값입니다. 지금 실시간 기록: 청약 판단 ${j['실시간']}개, 목표가 ${h['실시간']}개. <b>돈 계산</b>(총이익·거른 효과·1계좌 손익·맞음/틀림·세 목록)은 시가 매도 후 수수료를 뺀 값입니다 — 수수료는 맨 위 "수수료 무료 증권사" 카드 기준이고 주관사를 모르면 2,000원, 손익이 수수료보다 작으면 손실로 셉니다. 균등 주식 수는 실제 배정 자료가 있는 ${realN}종목만 실제, 나머지(*)는 청약 전 예상치입니다.`;
  const verdict = x => {
    const jj = x['청약판단']; if (!jj) return ['muted', '—'];
    const loss = netLoss(x), go = goBy(jj, th);  // 수수료 뺀 손익 기준
    return go ? (loss ? ['badc', '틀림 · 손실'] : ['okc', '맞음 · 이익']) : (loss ? ['okc', '맞음 · 손실 피함'] : ['badc', '틀림 · 이익 놓침']);
  };
  // 좁은 화면에서도 판단 결과·실제 시가가 먼저 보이게 종목 바로 다음에 둔다
  table.innerHTML = `<thead><tr><th>종목 · 상장일</th><th>판단 결과</th><th>실제 시가</th><th>1계좌 손익 <span class="muted">(수수료 뺌)</span></th><th>사전 판단</th><th>고가 예측(중앙·하단)</th><th>실제 고가</th><th>균등 예상→실제</th><th>기록</th></tr></thead><tbody>${C['종목'].map(x => {
    const jj = x['청약판단'], t = x['상장예측'], [cls, word] = verdict(x);
    const reach = t ? (x['고가배수'] >= t['보수하단'] ? ' ✓' : ' ✗') : '';
    return `<tr><td style="white-space:nowrap">${esc(x['회사명'])}<span class="muted num" style="display:block; font-size:.78rem">${md(x['상장일'])}</span></td>
      <td class="${cls}" style="white-space:nowrap">${word}</td>
      <td class="n ${x['시가배수'] < 1 ? 'down' : 'up'}">${fx(x['시가배수'])}배</td>
      <td class="n ${toneW(wonOf(x))}">${shOf(x) != null ? signWon(wonOf(x)) : '—'}${x['실제균등배정근사'] == null && shOf(x) != null ? '<span class="muted">*</span>' : ''}</td>
      <td style="white-space:nowrap">${jj ? `${goBy(jj, th) ? '청약' : '건너뛰기'} <span class="muted">${pct(jj['손실확률'])}</span>` : '—'}</td>
      <td class="n">${t ? `${fx(t['Q50'])} · ${fx(t['보수하단'])}배` : '—'}</td>
      <td class="n">${fx(x['고가배수'])}배<span class="muted">${reach}</span></td>
      <td class="n">${jj && jj['예상균등주'] != null ? fx(jj['예상균등주'], 1) : '—'} → ${x['실제균등배정근사'] != null ? fx(x['실제균등배정근사'], 1) : '—'}주</td>
      <td class="muted" style="white-space:nowrap">${jj ? esc(jj['기록']) : t ? esc(t['기록']) : ''}</td></tr>`;
  }).join('')}</tbody>`;
}


