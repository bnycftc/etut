// The two public pages around the legal texts: the app's landing page (index.html, also the App
// Store support and marketing address) and the YKS net calculator (net-hesaplama.html).
// gen-legal-site.mjs calls these; it passes in the app's own modules, so colours, section names,
// question counts and the net rule come from the app code and are never typed in here.
//
// The pages load nothing from another host: no CDN, font, analytics or cookie.

const SITE = 'https://bnycftc.github.io/etut/';
const APP_ID = '6818980777';
const STORE_URL = `https://apps.apple.com/tr/app/id${APP_ID}`;
const INDEPENDENT = 'Etüt resmî bir uygulama değildir; ÖSYM veya MEB ile bağlantısı yoktur.';

/** Screenshots in store/web/. To replace one, overwrite the PNG under the same name (any size). */
export const SCREENSHOTS = [
  { file: 'ekran-sayac.png', caption: 'Sayaç çalışırken', alt: 'Etüt sayaç ekranı: bugün 2 sa 17 dk çalışılmış, Matematik için pomodoro sayacı açık' },
  { file: 'ekran-net.png', caption: 'Deneme netleri grafikte', alt: 'Etüt denemeler ekranı: dört TYT denemesinin netleri çizgi grafikte 57,25’ten 91,75’e çıkıyor' },
  { file: 'ekran-plan.png', caption: 'Haftalık plan', alt: 'Etüt plan ekranı: her gün için ders, konu ve dakika listesi' },
];

export const escape = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const cssVars = (p) =>
  Object.entries(p)
    .map(([name, value]) => `--${name}: ${value};`)
    .join(' ');

const style = ({ LIGHT, DARK }) => `
:root { color-scheme: light dark; ${cssVars(LIGHT)} }
@media (prefers-color-scheme: dark) { :root { ${cssVars(DARK)} } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--background); color: var(--text); font: 17px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
main, footer { max-width: 960px; margin: 0 auto; padding: 0 16px; }
main { padding-top: 16px; }
footer { padding-top: 24px; padding-bottom: 48px; }
h1, .number { font-family: ui-rounded, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-variant-numeric: tabular-nums; }
h1 { font-size: 34px; line-height: 1.15; margin: 0 0 12px; }
h2 { font-size: 22px; line-height: 1.3; margin: 40px 0 12px; }
h3 { font-size: 18px; line-height: 1.35; margin: 0 0 4px; }
p { margin: 0 0 12px; }
a { color: var(--accent); }
.muted { color: var(--textMuted); font-size: 15px; }
.lead { font-size: 19px; }
.narrow { max-width: 640px; }
.brand { display: inline-flex; align-items: center; gap: 10px; min-height: 44px; margin-bottom: 20px; color: var(--text); font-weight: 700; text-decoration: none; }
.brand img { display: block; width: 40px; height: 40px; border-radius: 9px; }
.button { display: inline-flex; align-items: center; justify-content: center; min-height: 50px; padding: 12px 24px; border-radius: 14px; background: var(--primary); color: var(--onPrimary); font-weight: 600; text-decoration: none; }
.card { background: var(--surface); border-radius: 16px; padding: 20px; }
.card > :last-child { margin-bottom: 0; }
.soft { background: var(--accentSoft); border: 1px solid var(--heroBorder); margin-top: 40px; }
.soft h2 { margin-top: 0; }
.grid { display: grid; gap: 12px; }
.shots { display: flex; gap: 12px; margin: 0 -16px; padding: 0 16px 8px; overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding: 0 16px; }
.shots figure { flex: 0 0 76%; max-width: 320px; margin: 0; scroll-snap-align: start; }
.shots img { display: block; width: 100%; height: auto; border: 1px solid var(--border); border-radius: 16px; }
figcaption { margin-top: 8px; font-size: 15px; color: var(--textMuted); }
footer a, .tap { display: inline-flex; align-items: center; min-height: 44px; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
@media (min-width: 700px) {
  h1 { font-size: 44px; }
  .grid { grid-template-columns: 1fr 1fr; }
  .shots { margin: 0; padding: 0; overflow: visible; }
  .shots figure { flex: 1 1 0; max-width: none; }
}
`;

const NET_STYLE = `
fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
legend { padding: 0; }
.kinds { display: flex; flex-wrap: wrap; gap: 8px; margin: 20px 0 12px; }
.kinds label { position: relative; }
.kinds input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.kinds span { display: flex; align-items: center; min-height: 44px; padding: 8px 16px; border: 1px solid var(--controlBorder); border-radius: 22px; background: var(--surface); }
.kinds input:checked + span { background: var(--primary); border-color: var(--primary); color: var(--onPrimary); font-weight: 600; }
.kinds input:focus-visible + span { outline: 3px solid var(--accent); outline-offset: 2px; }
html { scroll-padding-bottom: 96px; }
.paper legend { float: left; width: 100%; font-size: 22px; font-weight: 700; margin-bottom: 4px; }
.paper legend + p { clear: both; }
.section { padding: 14px 0; border-top: 1px solid var(--border); }
.section-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 6px; font-weight: 600; }
.section-head .muted { font-weight: 400; white-space: nowrap; }
.counts { display: grid; grid-template-columns: 1fr 1fr minmax(76px, 0.8fr); gap: 12px; align-items: end; }
.counts label { display: block; font-size: 15px; color: var(--textMuted); }
.counts input { display: block; width: 100%; min-height: 48px; margin-top: 4px; padding: 8px 12px; border: 1px solid var(--controlBorder); border-radius: 12px; background: var(--background); color: var(--text); font: inherit; font-size: 18px; }
.counts input[aria-invalid="true"] { border: 2px solid var(--danger); }
.section-net { min-height: 48px; display: flex; align-items: center; justify-content: flex-end; gap: 5px; }
.section-net .number { font-size: 22px; font-weight: 700; }
.error { margin: 8px 0 0; color: var(--danger); font-size: 15px; font-weight: 600; }
.total { position: sticky; bottom: 0; display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 12px 0; padding: 12px 20px; border: 1px solid var(--heroBorder); border-radius: 16px; background: var(--accentSoft); }
.total .number { font-size: 34px; line-height: 1.2; font-weight: 800; }
`;

const faqHtml = (faq) => faq.map(({ q, a }) => `<div class="card">\n<h3>${escape(q)}</h3>\n<p>${escape(a)}</p>\n</div>`).join('\n');

const faqLd = (faq) => ({
  '@type': 'FAQPage',
  mainEntity: faq.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
});

const FREE = { '@type': 'Offer', price: '0', priceCurrency: 'TRY' };

function shell({ palette, file, title, description, css = '', ld, body, footer }) {
  const url = SITE + file;
  // "<" is escaped so no text can close the script element.
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': ld }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<meta name="description" content="${escape(description)}">
<link rel="canonical" href="${url}">
<meta name="apple-itunes-app" content="app-id=${APP_ID}">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="${palette.LIGHT.background}">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${palette.DARK.background}">
<meta property="og:type" content="website">
<meta property="og:locale" content="tr_TR">
<meta property="og:site_name" content="Etüt">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}icon.png">
<meta property="og:image:width" content="1024">
<meta property="og:image:height" content="1024">
<meta property="og:image:alt" content="Etüt uygulama simgesi">
<link rel="icon" href="favicon.png">
<link rel="apple-touch-icon" href="icon.png">
<style>${style(palette)}${css}</style>
<script type="application/ld+json">${json}</script>
</head>
<body>
<main>
<a class="brand" href="./"><img src="icon.png" alt="" width="40" height="40">Etüt</a>
${body}
</main>
<footer>
${footer}
<p class="muted">${INDEPENDENT}</p>
</footer>
</body>
</html>
`;
}

const storeButton = `<p><a class="button" href="${STORE_URL}">App Store'dan indir</a></p>
<p class="muted">Ücretsiz. iPhone ve iPad, iOS 16.4 ve üstü. Türkiye App Store'da.</p>`;

/** `footer`: the legal links and the data controller line; `shots`: SCREENSHOTS with their sizes. */
export function homePage({ palette, footer, shots, contact }) {
  const description =
    'Sınava hazırlanan öğrenciler için çalışma sayacı, haftalık plan ve deneme net takibi. Ücretsiz, reklamsız, hesapsız. iPhone ve iPad için.';
  const features = [
    ['Bugün ne çalışacağın belli', 'Haftalık planın sınava kalan süreye, konu işaretlerine ve denemelerde yanlış yaptığın konulara göre kurulur. Derse dokun, sayaç başlasın.'],
    ['Telefon kilitliyken de sayar', 'Kronometre ya da pomodoro seç, telefonu bırak. Süreyi iPhone’unun kilit ekranında, varsa Dynamic Island’da görürsün.'],
    ['Netlerin grafikte', 'Genel ve branş denemelerini gir, netinin nasıl değiştiğini izle. Derslere hedef net koy, ne kadar kaldığını gör.'],
    ['Hangi konuyu kaçırdığını bilirsin', 'Yanlış ve boş soruların konusunu işaretle. En çok yanlış yaptığın konular ortaya çıkar, tekrar listene de girer.'],
  ];
  const faq = [
    { q: 'Etüt ücretli mi?', a: 'Hayır, ücretsiz. Reklam da yok. Bugün ücretsiz olan hiçbir özellik sonradan ücretli olmayacak.' },
    { q: 'Hangi sınavlar için kullanabilirim?', a: 'YKS (TYT ve AYT; sayısal, eşit ağırlık, sözel, dil) ve KPSS için ders ve konu listeleri hazır gelir. Başka bir sınava hazırlanıyorsan sayacı ve hedefleri yine kullanabilirsin.' },
    { q: 'Kayıtlarım nerede duruyor?', a: 'Telefonunda. Hesap açmazsın, uygulama internete bağlanmaz ve bize hiçbir şey göndermez. iPhone yedeğin açıksa kayıtların o yedekte de bulunur.' },
    { q: 'Telefonu kilitlersem sayaç durur mu?', a: 'Hayır, saymaya devam eder. 3 saatten uzun dışarıda kalırsan fazlası mola sayılır; çalışıyorduysan “Çalışıyordum” ile süreye eklersin.' },
    { q: 'Android sürümü var mı?', a: 'Hayır. Etüt yalnız iPhone ve iPad’de çalışır.' },
  ];
  const body = `<h1>Çalışmanı ve netlerini tek yerde gör</h1>
<p class="lead narrow">Etüt sınava hazırlanırken çalışma süreni tutar, haftanı planlar ve deneme netlerini grafikte gösterir.</p>
${storeButton}

<h2>Etüt ile neler yaparsın?</h2>
<div class="grid">
${features.map(([h, p]) => `<div class="card">\n<h3>${escape(h)}</h3>\n<p>${escape(p)}</p>\n</div>`).join('\n')}
</div>

<h2>Uygulamanın içi</h2>
<div class="shots" tabindex="0" role="region" aria-label="Ekran görüntüleri">
${shots.map((s) => `<figure><img src="${s.file}" alt="${escape(s.alt)}" width="${s.width}" height="${s.height}" loading="lazy"><figcaption>${escape(s.caption)}</figcaption></figure>`).join('\n')}
</div>
<p class="muted">Görüntülerdeki kayıtlar örnek veridir.</p>

<div class="card soft">
<h2>Denemeden yeni mi çıktın?</h2>
<p>TYT ya da AYT netini uygulamayı indirmeden de hesaplayabilirsin.</p>
<p><a class="tap" href="net-hesaplama.html">YKS net hesaplama sayfasını aç</a></p>
</div>

<h2>Sık sorulanlar</h2>
<div class="grid">
${faqHtml(faq)}
</div>

<h2>Destek</h2>
<p>Bir şey çalışmıyorsa, sorun ya da önerin varsa bize yaz.</p>
<p><a class="tap" href="mailto:${escape(contact)}">${escape(contact)}</a></p>`;
  const app = {
    '@type': 'SoftwareApplication',
    name: 'Etüt',
    description,
    url: SITE,
    downloadUrl: STORE_URL,
    image: `${SITE}icon.png`,
    screenshot: shots.map((s) => SITE + s.file),
    applicationCategory: 'EducationalApplication',
    operatingSystem: 'iOS 16.4+, iPadOS 16.4+',
    inLanguage: 'tr',
    offers: FREE,
  };
  return shell({ palette, file: '', title: 'Etüt: YKS çalışma sayacı, plan ve deneme net takibi', description, ld: [app, faqLd(faq)], body, footer });
}

/**
 * The calculator's rule as browser code: the app's own functions (src/domain/net.ts, net-calc.ts)
 * printed as they are, so the page cannot disagree with the app. They may only call each other;
 * src/domain/__tests__/net-site.test.ts runs the printed code against the originals.
 */
function ruleScript({ net, netCalc, tr }) {
  const functions = [net.wrongsPerCorrect, net.net, net.validateScore, net.totalNet, net.roundNet, net.formatNet, netCalc.parseCount];
  const errors = Object.fromEntries(['not_integer', 'negative', 'too_many'].map((e) => [e, tr.scoreError(e)]));
  return `${functions.map(String).join('\n')}\nconst ERRORS = ${JSON.stringify(errors)};`;
}

const PAGE_SCRIPT = `
const form = document.getElementById('net-form');
function update() {
  const kind = form.elements.kind.value;
  for (const paper of form.querySelectorAll('.paper')) paper.hidden = paper.dataset.kind !== kind;
  const scores = [];
  let hasErrors = false;
  for (const section of form.querySelectorAll('.paper[data-kind="' + kind + '"] .section')) {
    const inputs = section.querySelectorAll('input');
    const score = { questions: Number(section.dataset.questions), correct: parseCount(inputs[0].value), wrong: parseCount(inputs[1].value) };
    const error = validateScore(score);
    scores.push(score);
    if (error) hasErrors = true;
    for (const input of inputs) input.setAttribute('aria-invalid', String(error !== null));
    section.querySelector('.error').textContent = error ? ERRORS[error] : '';
    section.querySelector('.error').hidden = !error;
    section.querySelector('.number').textContent = error ? '–' : formatNet(net(score.correct, score.wrong, kind));
  }
  document.getElementById('total').textContent = hasErrors ? '–' : formatNet(totalNet(scores, kind));
}
form.addEventListener('input', update);
form.addEventListener('submit', (event) => event.preventDefault());
update();
`;

export function netPage({ palette, footer, net, netCalc, tr }) {
  const kinds = net.YKS_EXAM_KINDS;
  const questions = (kind) => net.EXAM_SECTIONS[kind].reduce((sum, s) => sum + s.questions, 0);
  const example = { correct: 30, wrong: 8, questions: 40 };
  const per = net.wrongsPerCorrect('TYT');
  const lost = example.wrong / per;
  const lowest = net.formatNet(net.net(0, 40, 'TYT'));
  const description = 'TYT ve AYT (sayısal, eşit ağırlık, sözel, dil) netini ders ders hesapla. Doğru ve yanlış sayını yaz, netin anında çıksın. Ücretsiz, üyelik yok.';

  const paper = (kind) => `<fieldset class="paper card" data-kind="${kind}"${kind === kinds[0] ? '' : ' hidden'}>
<legend>${escape(tr.examKind(kind))}</legend>
<p class="muted">${questions(kind)} soru</p>
${net.EXAM_SECTIONS[kind]
  .map((s) => {
    const id = `${kind}-${s.id}`;
    const name = tr.subject(s.id);
    const field = (what, label) =>
      `<label>${label}<input id="${id}-${what}" type="text" inputmode="numeric" maxlength="3" placeholder="0" autocomplete="off" aria-label="${escape(tr.netCalc.countLabel(name, label))}" aria-describedby="${id}-error"></label>`;
    return `<div class="section" data-questions="${s.questions}">
<div class="section-head"><span>${escape(name)}</span><span class="muted">${escape(tr.exams.questions(s.questions))}</span></div>
<div class="counts">
${field('correct', tr.netCalc.correct)}
${field('wrong', tr.netCalc.wrong)}
<div class="section-net"><span class="number">0</span> <span class="muted">${tr.netCalc.net}</span></div>
</div>
<p class="error" id="${id}-error" role="alert" hidden></p>
</div>`;
  })
  .join('\n')}
</fieldset>`;

  const faq = [
    { q: 'Net eksi çıkar mı?', a: `Evet. Yanlışların doğrularının ${per} katından fazlaysa net eksiye düşer. Örneğin 40 soruda hiç doğrun yoksa ve hepsi yanlışsa netin ${lowest} olur.` },
    { q: 'Boş bırakmak netimi düşürür mü?', a: 'Hayır. Boş sorunun nete etkisi yoktur, bu yüzden burada boş sayısını yazmana gerek yok.' },
    { q: 'TYT ve AYT’de kaç soru üzerinden hesaplıyorum?', a: `TYT’de ${questions('TYT')} soru var. AYT’de sayısal için ${questions('AYT_SAY')}, eşit ağırlık için ${questions('AYT_EA')}, sözel için ${questions('AYT_SOZ')}, dil (YDT) için ${questions('YDT')} soru üzerinden hesaplarsın. Geometri soruları matematiğin içindedir.` },
    { q: 'Bu sayfa puanımı ya da sıralamamı gösterir mi?', a: 'Hayır, yalnız netini hesaplar.' },
  ];
  const body = `<div class="narrow">
<h1>YKS net hesaplama</h1>
<p class="lead">Doğru ve yanlış sayını yaz, TYT ya da AYT netin anında çıksın.</p>
<p class="muted">Hesap telefonunda ya da bilgisayarında yapılır. Yazdıkların kaydedilmez, hiçbir yere gönderilmez.</p>
<noscript><p class="card">Hesaplama için tarayıcında JavaScript açık olmalı.</p></noscript>
<form id="net-form" autocomplete="off">
<fieldset class="kinds" aria-label="${escape(tr.netCalc.kind)}">
${kinds.map((k, i) => `<label><input type="radio" name="kind" value="${k}"${i === 0 ? ' checked' : ''}><span>${escape(tr.examKind(k))}</span></label>`).join('\n')}
</fieldset>
${kinds.map(paper).join('\n')}
<div class="total"><span>${escape(tr.netCalc.total)}</span><output class="number" id="total">0</output></div>
</form>

<h2>Net nasıl hesaplanır?</h2>
<p>${per} yanlış 1 doğruyu götürür. Yanlış sayını ${per}’e böl, çıkan sayıyı doğrularından çıkar: <strong style="white-space: nowrap">net = doğru − yanlış/${per}</strong></p>
<p><strong>Örnek:</strong> ${example.questions} soruluk TYT Matematik testinde ${example.correct} doğru, ${example.wrong} yanlış yaptın, ${example.questions - example.correct - example.wrong} soruyu boş bıraktın. ${example.wrong}/${per} = ${lost}, ${example.correct} − ${lost} = ${net.formatNet(net.net(example.correct, example.wrong, 'TYT'))}. Netin ${net.formatNet(net.net(example.correct, example.wrong, 'TYT'))}.</p>

<div class="card soft">
<h2>Netlerini grafikte takip et</h2>
<p>Etüt’te denemelerini kaydeder, netlerinin nasıl değiştiğini grafikte görürsün. Yanlış yaptığın konuları da işaretleyebilirsin.</p>
${storeButton}
<p><a class="tap" href="./">Etüt’ü tanı</a></p>
</div>

<h2>Sık sorulanlar</h2>
<div class="grid" style="grid-template-columns: 1fr">
${faqHtml(faq)}
</div>
</div>
<script id="net-kurali">
${ruleScript({ net, netCalc, tr })}
</script>
<script>${PAGE_SCRIPT}</script>`;
  const calculator = {
    '@type': 'WebApplication',
    name: 'YKS net hesaplama',
    description,
    url: `${SITE}net-hesaplama.html`,
    applicationCategory: 'EducationalApplication',
    operatingSystem: 'Web',
    browserRequirements: 'JavaScript',
    inLanguage: 'tr',
    offers: FREE,
  };
  return shell({ palette, file: 'net-hesaplama.html', title: 'YKS Net Hesaplama: TYT ve AYT neti, ders ders | Etüt', description, css: NET_STYLE, ld: [calculator, faqLd(faq)], body, footer });
}

export const sitemap = (files) => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${files.map((f) => `<url><loc>${SITE}${f}</loc></url>`).join('\n')}
</urlset>
`;
