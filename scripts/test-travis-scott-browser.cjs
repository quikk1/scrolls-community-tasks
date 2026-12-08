// Offline integration tests: the real Scrolls graph runtime and browser nodes,
// with a synthetic storefront and an in-memory inventory sink. No live entries.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = path.resolve(process.env.SCROLLS_APP_DIR || path.join(__dirname, '../../scrolls-app/app'));
const { chromium } = require(path.join(app, 'node_modules/playwright-core'));
const { runGraph, registerNode, validateGraph, requiredPermissions } = require(path.join(app, 'dist-electron/graph-runtime'));
require(path.join(app, 'dist-electron/graph-nodes-core'));
const recorded = [];
const { solveSuperswipeTurnstile } = require(path.join(app, 'dist-electron/browser-turnstile'));
let solverCalls = [];
let currentOptions = {};
let currentController;
registerNode({ kind: 'captcha.solveTurnstile', permissions: ['captcha', 'browser'], execute: async ({ config, resolve, task }) => {
  const c = resolve(config);
  const result = await solveSuperswipeTurnstile({ page: task.page, frameSelector: c.frameSelector, timeoutMs: 1500, signal: task.signal,
    solve: async challenge => {
      solverCalls.push(challenge);
      assert.equal(challenge.siteKey, '0xOFFLINE_TEST_SITEKEY');
      assert.equal(challenge.url, 'https://captcha.superswipe.com/?o=' + encodeURIComponent(new URL(currentOptions.url || 'https://shop.travisscott.com/').origin));
      if (currentOptions.providerFailure) throw new Error('Mock provider failure');
      if (currentOptions.cancel) {
        currentController.abort();
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      if (currentOptions.replaceFrame) await task.page.locator(c.frameSelector).evaluate(el => el.replaceWith(el.cloneNode()));
      return { token: 'offline-test-token-not-real', provider: 'capsolver', elapsedMs: 1 };
    },
  });
  return { setVars: { [c.into]: result } };
} });
registerNode({ kind: 'vault.pick', permissions: ['vault'], execute: async ({ config, resolve }) => {
  const c = resolve(config);
  if (currentOptions.noCard) throw new Error(c.source === 'address' ? "vault.pick: the run's address record has no saved card" : 'vault.pick: no card found');
  // currentOptions.oldApp: an app before 1.10.53 ignores source and returns the vault card (no source marker).
  const source = c.source === 'address' && !currentOptions.oldApp ? { source: 'address' } : {};
  return { setVars: { [c.into]: { id: 'card-1', number: '4242424242424242', cvv: '123', cardholderName: currentOptions.cardName ?? "Jane O'Neil", expMonth: 3, expYear: 2030, ...source } } };
} });
registerNode({ kind: 'inventory.record', permissions: ['inventory'], execute: async ({ config, resolve }) => {
  recorded.push(resolve(config)); return {};
} });
const graph = JSON.parse(fs.readFileSync(path.join(__dirname, '../tasks/travis-scott-browser.arcana-task.json'))).graph;
assert.deepEqual(validateGraph(graph), []);
assert.deepEqual(requiredPermissions(graph), [...graph.permissions].sort());
const product = "AIR FORCE 1 '07 LOW CACTUS JACK";
const shopifyTitle = "AIR FORCE 1 '07 RS";
const SHOPIFY_SUBMIT = 'https://fixture123.execute-api.us-east-1.amazonaws.com/raffle/entry';
const SHOPIFY_SITEKEY = '0x4AAAAAAAFIXTURE';
let shopifySubmissions = [];
function shopifyFixture({ shopifyClosed, shopifyStale, submitUrl = SHOPIFY_SUBMIT, noEnterAll } = {}) {
  const cards = ['GRADIENT CAMO', 'WHITE', 'BLACK'].map(colorway => {
    const id = 'fixture-' + colorway.toLowerCase().replace(' ', '-');
    const config = { rafId: id, raffleStatus: shopifyClosed ? 'closed' : 'open', raffleSubmitUrl: submitUrl,
      raffleHideExtraFields: true, raffleUsOnly: true, raffleEntrySubmittedText: 'Thank you', raffleCaptchaType: 'joyride',
      raffleCaptchaTurnstileKey: SHOPIFY_SITEKEY, raffleShowEnterNextRaffle: !noEnterAll,
      product: { variants: ['9', '10.5', '16', '18'].map(public_title => ({ public_title, available: false })) } };
    return `<section class="RaffleMulti__item js-raffle" data-raffle-id="${id}">
      <script type="application/json" data-raffle-data>${JSON.stringify(config)}</script>
      <h2 class="js-product-title">${shopifyTitle}</h2>
      <div class="js-add-description"><p>${colorway}</p></div>
      <button data-raffle-signup="signup">Enter Draw</button>
      <div data-signup-status>${shopifyStale && colorway === 'WHITE' ? 'Thank you' : ''}</div>
    </section>`;
  }).join('');
  return `<!doctype html><style>body{min-height:900px}</style>${cards}`;
}
const cpfmTitle = 'NIKE CPFM AIR FLEA 1 (BARLEY)';
// Cactus Plant Flea Market theme (captured 8 Dec 2026): draw JSON in <script class="raffle-data"> before .raffle-trigger.
// The open draw is rendered twice (one hidden copy); a second, closed draw shares the page.
function cpfmFixture({ cpfmHideExtra = false, cpfmSms = false, cpfmEnterAll = false, cpfmOneSize = false, submitUrl = SHOPIFY_SUBMIT } = {}) {
  const draw = (title, rafId, status) => ({ rafId, raffleStatus: status, buttonLabel: 'sign up', raffleSubmitUrl: submitUrl,
    raffleCaptchaTurnstileKey: SHOPIFY_SITEKEY, raffleShowSmsTerms: cpfmSms, showEnterNextRaffleCheckbox: cpfmEnterAll,
    raffleCaptchaType: 'jigsaw', raffleHideExtraFields: cpfmHideExtra, raffleUsOnly: true, raffleCountries: '',
    product: { id: 1, title, variants: (cpfmOneSize ? ['One Size'] : ['4.5', '10.5', '15']).map((public_title, i) => ({ id: 100 + i, public_title })) } });
  const article = (config, hidden) => `<article${hidden ? ' style="display:none"' : ''}><div class="product-item">
    <script type="application/json" class="raffle-data">${JSON.stringify(config)}</script>
    <div class="raffle-trigger"><button type="button" class="button small"><span>sign up</span></button></div></div></article>`;
  const open = draw(cpfmTitle, 'cpfm-barley', 'open');
  return `<!doctype html><main>${article(open, true)}${article(open)}${article(draw('NIKE CPFM AIR FLEA 1 (BLACK)', 'cpfm-black', 'closed'))}</main>`;
}
// Stand-in for Cloudflare's api.js: implicit rendering into .cf-turnstile with a hidden response input.
function turnstileScript(mode) {
  return `(() => {
    for (const el of document.querySelectorAll('.cf-turnstile')) {
      document.body.dataset.turnstileSitekey = el.dataset.sitekey;
      el.style.cssText = 'display:block;width:300px;height:65px;background:#eee';
      const input = document.createElement('input');
      input.type = 'hidden'; input.name = 'cf-turnstile-response'; el.append(input);
      const solve = () => { input.value = 'fixture-turnstile-token'; };
      if (${JSON.stringify(mode)} === 'auto') setTimeout(solve, 100);
      if (${JSON.stringify(mode)} === 'interactive') el.addEventListener('click', e => {
        document.body.dataset.turnstileClicked = String(e.isTrusted);
        if (e.isTrusted && e.offsetX < 70) solve();
      });
    }
  })();`;
}
const VARIANT_SETS = {
  shoe: i => [{ id: 101 + i * 100, title: '9' }, { id: 102 + i * 100, title: '10.5' }, { id: 103 + i * 100, title: '13.5' }],
  apparel: i => [{ id: 101 + i * 100, title: 'Small' }, { id: 102 + i * 100, title: 'Medium' }, { id: 103 + i * 100, title: 'X-Large' }],
  oneSize: i => [{ id: 102 + i * 100, title: 'Default Title' }],
  options: i => [['Black', 'S'], ['Black', 'M'], ['Black', 'L']].map((options, v) => ({ id: 101 + i * 100 + v, title: options.join(' / '), options })),
  colours: i => [['Black', 'M'], ['White', 'M']].map((options, v) => ({ id: 101 + i * 100 + v, title: options.join(' / '), options })),
};
function fixture({ variantSet = 'shoe', optionNames, oneDraw = false, duplicate = false, consentmo = false, klaviyo = false, pickup = false, mode = 'pay_after', stale = false, hiddenRegion = false, closed = false, statusDelay = 0, hiddenButton = false, noSuccess = false, rejectEntry = false, unavailableNine = false, termsCount = 5, precheckedTerms = false, disabledTerms = false, rejectTerms = false, stateSelect = false, phonePrefix = false, cookie = '', rejectField = false } = {}) {
  const draws = [['OTHER PRODUCT', 0, false], ...(duplicate ? [[product, 1, true]] : []), [product, 1, false]].filter(([, i]) => !oneDraw || i === 1);
  const blocks = draws.map(([title, i, hiddenCopy]) => `
    <section class="superswipe-block" ${hiddenCopy ? 'hidden' : ''} data-index="${i}" data-release-mode="${mode}" data-superswipe-launch-id="release-${i}">
      <script type="application/json" data-superswipe-config>${JSON.stringify({ title, ...(optionNames ? { optionNames } : {}) })}</script>
      <script type="application/json" data-superswipe-variants>${JSON.stringify(VARIANT_SETS[variantSet](i).map(v => ({ ...v, available: !(unavailableNine && v.title === '9') })))}</script>
      <button class="superswipe-button" ${(closed || statusDelay) && i === 1 ? 'disabled' : ''} ${hiddenButton && i === 1 ? 'hidden' : ''}>${title}</button>
    </section>`).join('');
  return `<!doctype html><style>[hidden]{display:none!important} .superswipe-modal{border:1px solid;padding:15px}input,select{display:block;margin:4px}</style>${blocks}
  <script>
    function showCookie() {
      const banner = document.createElement('div');banner.id='cookiebanner';
      banner.style='position:fixed;inset:0;z-index:9999;background:#3338';
      banner.innerHTML='<a class="c-button" href="#">OK</a>';
      banner.querySelector('a').onclick=e=>{e.preventDefault();banner.remove();document.body.dataset.cookieAccepted='true'};
      document.body.append(banner);
    }
    if (${JSON.stringify(cookie)} === 'early') showCookie();
    if (${consentmo}) {
      const host = document.createElement('csm-cookie-consent');
      host.attachShadow({ mode: 'open' }).innerHTML = '<div style="position:fixed;inset:0;z-index:9999;background:#3338"><button>Decline</button><button>Accept</button></div>';
      host.shadowRoot.querySelectorAll('button')[1].onclick = () => { host.remove(); document.body.dataset.cookieAccepted = 'true'; };
      document.body.append(host);
    }
    function showPopup() {
      const popup = document.createElement('div'); popup.setAttribute('role', 'dialog'); popup.style = 'position:fixed;inset:0;z-index:9999;background:#fff8';
      popup.innerHTML = '<button class="klaviyo-close-form" aria-label="Close dialog">x</button>';
      popup.querySelector('button').onclick = () => { popup.remove(); document.body.dataset.popupClosed = 'true'; };
      document.body.append(popup);
    }
    for (const block of document.querySelectorAll('.superswipe-block')) {
      const i = Number(block.dataset.index);
      const variants = JSON.parse(block.querySelector('[data-superswipe-variants]').textContent);
      const names = JSON.parse(block.querySelector('[data-superswipe-config]').textContent).optionNames || [];
      const picker = variants.length === 1 ? '' : names.length > 1
        ? '<select class="superswipe-size" name="superswipe-size" hidden>' + variants.map(v => '<option value="' + v.id + '">' + v.title + '</option>').join('') + '</select>' +
          names.map((name, n) => [...new Set(variants.map(v => v.options[n]))].map(value => '<button class="superswipe-option-chip" data-option-index="' + n + '" data-option-value="' + value + '" aria-checked="false">' + value + '</button>').join('')).join('')
        : variants.map((v, n) => '<button class="superswipe-size-chip" data-variant-id="' + v.id + '" aria-checked="' + (n === 0) + '">' + v.title + '</button>').join('');
      const modal = document.createElement('div'); modal.className='superswipe-modal'; modal.hidden=true; modal.setAttribute('aria-hidden','true');
      modal.innerHTML = '<div class="superswipe-product"></div>' + '<div class="superswipe-pickup-main-wrap" ' + (${pickup} ? '' : 'hidden') + '>Pickup location</div>' + picker +
        '<div class="superswipe-terms-accept">' + Array.from({length:${termsCount}}, (_, t) => '<label><input type="checkbox" class="superswipe-checkbox" '+(${precheckedTerms} && t % 2 === 0 ? 'checked' : '')+' '+(${disabledTerms} && t === 4 ? 'disabled' : '')+'>Acknowledgment '+t+'</label>').join('') + '</div><button class="superswipe-continue-button" disabled>Continue</button>' +
        '<div class="superswipe-entry-form" hidden>' +
        ['first_name','last_name','email','phone','address1','address2','city','state','zip'].map(name => '<label '+(${hiddenRegion} && ['state','zip'].includes(name)?'hidden':'')+'>'+name+'<input name="'+name+'"></label>').join('') +
        '<select name="country"><option value="US">United States</option><option value="HK">Hong Kong</option></select><div class="superswipe-turnstile"></div><button class="superswipe-entry-submit">Enter draw</button></div>' +
        '<div class="superswipe-entry-success" hidden>You&#39;re entered!</div><div class="superswipe-message"></div>';
      modal.querySelector('.superswipe-product').textContent = JSON.parse(block.querySelector('[data-superswipe-config]').textContent).title;
      document.body.append(modal); // The real site also detaches dialogs from blocks.
      if (${stateSelect}) {
        const select=document.createElement('select');select.name='state';select.innerHTML='<option value="">Select</option><option value="AZ">Arizona</option>';
        modal.querySelector('input[name="state"]').replaceWith(select);
      }
      if (${phonePrefix}) {
        const prefix=document.createElement('span');prefix.setAttribute('data-pa-phone-prefix','');prefix.textContent='+1';modal.querySelector('input[name="phone"]').before(prefix);
      }
      if (${rejectField}) modal.querySelector('input[name="address1"]').oninput=e=>{e.target.value=''};
      if (${stale}) modal.querySelector('.superswipe-entry-success').hidden=false;
      block.querySelector('button').onclick=()=>{modal.hidden=false;modal.setAttribute('aria-hidden','false')};
      if (i === 1 && ${statusDelay} && !${closed}) setTimeout(() => {
        block.querySelector('button').disabled=false;
        block.querySelector('button').hidden=false;
      }, ${statusDelay});
      modal.querySelectorAll('.superswipe-size-chip').forEach(chip=>chip.onclick=()=>modal.querySelectorAll('.superswipe-size-chip').forEach(c=>c.setAttribute('aria-checked',String(c===chip))));
      // Like the widget: an option chip resolves the variant and reflects it on every group.
      const select = modal.querySelector('select.superswipe-size');
      modal.querySelectorAll('.superswipe-option-chip').forEach(chip => chip.onclick = () => {
        const current = variants.find(v => String(v.id) === select.value) || variants[0];
        const desired = current.options.slice(); desired[Number(chip.dataset.optionIndex)] = chip.dataset.optionValue;
        const next = variants.find(v => v.options.every((value, n) => value === desired[n]));
        if (next) select.value = String(next.id);
        const chosen = variants.find(v => String(v.id) === select.value);
        modal.querySelectorAll('.superswipe-option-chip').forEach(c => c.setAttribute('aria-checked', String(chosen.options[Number(c.dataset.optionIndex)] === c.dataset.optionValue)));
      });
      modal.querySelectorAll('.superswipe-checkbox').forEach(box => box.onchange=e=>{
        modal.dataset.termTimes=JSON.stringify([...JSON.parse(modal.dataset.termTimes || '[]'),performance.now()]);
        if (${rejectTerms}) e.target.checked=false;
        modal.querySelector('.superswipe-continue-button').disabled=![...modal.querySelectorAll('.superswipe-checkbox')].every(cb=>cb.checked);
      });
      let token=''; let frame;
      modal.querySelector('.superswipe-continue-button').onclick=()=>{
        if (${JSON.stringify(mode)} === 'standard') { location.href = '/checkouts/cn/TEST/en-us'; return; }
        if (${JSON.stringify(cookie)} === 'late') showCookie();
        if (${klaviyo}) showPopup();
        modal.querySelector('.superswipe-entry-form').hidden=false;
        frame=document.createElement('iframe');frame.src='https://captcha.superswipe.com/?o='+encodeURIComponent(location.origin);modal.querySelector('.superswipe-turnstile').append(frame);
      };
      window.addEventListener('message',e=>{if(e.origin==='https://captcha.superswipe.com' && e.source===frame?.contentWindow && e.data?.source==='superswipe-turnstile' && e.data.type==='token') token=e.data.token;});
      modal.querySelector('.superswipe-entry-submit').onclick=()=>{
        if (${rejectEntry}) { const message=modal.querySelector('.superswipe-message');message.className+=' is-visible is-error';message.textContent='Verification failed. Please retry the challenge.';return; }
        if(token==='offline-test-token-not-real' && !${noSuccess}) {modal.querySelector('.superswipe-entry-form').hidden=true;modal.querySelector('.superswipe-entry-success').hidden=false}
      };
    }
  </script>`;
}
const PCI = 'https://checkout.pci.shopifyinc.com';
function cardFrame(field) {
  return '<input name="' + field + '" id="' + field + '"><script>document.querySelector("input").addEventListener("input", e => parent.postMessage({ cardField: "' + field + '", value: e.target.value }, "*"));<\/script>';
}
function checkoutPage({ dueToday = '0.00', decline = false, noShipping = false } = {}) {
  const field = (name, label, extra = '') => '<label>' + label + '<input name="' + name + '" id="f-' + name + '" ' + extra + '></label>';
  return `<!doctype html><title>Checkout</title><style>[hidden]{display:none!important} input,select{display:block;margin:3px}</style>
  <main>
  <div role="alert"></div>
  <section id="decoys" style="position:absolute;left:-9999px">${['firstName','lastName','address1','address2','city','postalCode'].map(n => '<input name="' + n + '" id="autofill_' + n + '">').join('')}</section>
  <input name="email" id="email" type="email"><input type="checkbox" name="marketing_opt_in" checked>
  <select name="countryCode"><option value="US">United States</option><option value="HK">Hong Kong</option></select>
  ${field('firstName', 'First name')}${field('lastName', 'Last name')}${field('address1', 'Address')}${field('address2', 'Apartment')}${field('city', 'City')}
  <select name="zone"><option value="AK">Alaska</option><option value="AZ">Arizona</option></select>${field('postalCode', 'ZIP code')}${field('phone', 'Phone', 'type="tel"')}
  <p id="shipping">Enter your shipping address to view available shipping methods.</p>
  <input type="radio" name="payment-tiles" id="payment-tiles-creditCards" checked>
  ${['number', 'expiry', 'verification_value', 'name'].map(n => '<iframe name="card-fields-' + n + '-abc123" src="' + PCI + '/' + n + '.html" style="height:40px"></iframe>').join('')}
  <p>${product}</p><p>Subtotal $150.00</p><p>Due today</p><p>USD ${dueToday}</p><p>Due Oct 22, 2027</p><p>$158.40</p>
  <button type="submit" id="checkout-pay-button">Pay now$158.40</button>
  </main>
  <script>
    const card = {};
    window.addEventListener('message', e => { if (e.origin === '${PCI}' && e.data?.cardField) card[e.data.cardField] = e.data.value; });
    document.querySelector('[name="postalCode"]:not([id^="autofill_"])').addEventListener('change', () => setTimeout(() => {
      document.querySelector('#shipping').textContent = ${noShipping} ? 'No shipping options are available for this address.' : 'Standard shipping $8.00';
    }, 200));
    document.querySelector('#checkout-pay-button').onclick = () => {
      const v = n => document.querySelector('[name="' + n + '"]:not([id^="autofill_"])').value;
      const decoyFilled = [...document.querySelectorAll('[id^="autofill_"]')].some(el => el.value);
      const ok = v('email') === 'jane@example.com' && v('firstName') === 'Jane' && v('lastName') === "O'Neil" && v('address1') === '123 Example St' &&
        v('city') === 'Test City' && document.querySelector('[name="zone"]').value === 'AZ' && v('postalCode') === '85001' && v('phone') === '6025550123' &&
        card.number === '4242424242424242' && card.expiry === '03 / 30' && card.verification_value === '123' && card.name === "Jane O'Neil" && !decoyFilled;
      document.body.dataset.payAttempted = 'true';
      if (!ok) { document.querySelector('[role="alert"]').textContent = 'Fixture rejected checkout values: ' + JSON.stringify({ card, decoyFilled }); return; }
      if (${decline}) { document.querySelector('[role="alert"]').textContent = 'Your card was declined.'; return; }
      location.href = location.pathname.replace(/[/]$/, '') + '/thank-you';
    };
  </script>`;
}
async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    async function scenario(name, options = {}) {
      if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
      recorded.length = 0;
      solverCalls = [];
      shopifySubmissions = [];
      currentOptions = options;
      currentController = new AbortController();
      const context = await browser.newContext();
      const storeUrl = options.url || (options.cpfm ? 'https://cactusplantfleamarket.com/' : 'https://shop.travisscott.com/');
      const origin = new URL(storeUrl).origin;
      // Last-registered routes win: offline by default, then specific pages.
      await context.route("**/*", route => route.abort());
      await context.route(origin + '/checkouts/**', route => {
        const url = route.request().url();
        if (url.endsWith('/thank-you')) return route.fulfill({ contentType: 'text/html', body: '<main><h2>Thank you, Jane!</h2><p>Confirmation #VV12345</p></main>' });
        if (url.endsWith('/throttle')) return route.fulfill({ contentType: 'text/html', body: '<p>You are in line to check out</p><script>setTimeout(() => location.href = "/checkouts/cn/TEST/en-us/", 300)</script>' });
        if (url.endsWith('/en-us')) return route.fulfill({ contentType: 'text/html', body: '<script>location.replace("/checkouts/cn/TEST/en-us/throttle")</script>' });
        return route.fulfill({ contentType: 'text/html', body: checkoutPage(options) });
      });
      await context.route('https://challenges.cloudflare.com/turnstile/v0/api.js', route =>
        route.fulfill({ contentType: 'text/javascript', body: turnstileScript(options.turnstile || 'auto') }));
      await context.route(SHOPIFY_SUBMIT, route => {
        const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'Content-Type', 'access-control-allow-methods': 'OPTIONS,POST' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors, body: '' });
        shopifySubmissions.push({ body: route.request().postDataJSON(), origin: route.request().headers().origin, at: Date.now() });
        const [status, message] = options.entryResponse || [200, 'success'];
        return route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify({ message }) });
      });
      await context.route(PCI + '/**', route => route.fulfill({ contentType: 'text/html', body: cardFrame(route.request().url().split('/').pop().replace('.html', '')) }));
      await context.route('**/*', route => route.request().url() === storeUrl
        ? route.fulfill({ contentType: 'text/html', body: options.cpfm ? cpfmFixture(options) : options.shopify ? shopifyFixture(options) : fixture(options) })
        : route.request().url() === new URL('/password', storeUrl).href ? route.fulfill({ contentType: 'text/html', body: '<form action="/password"><input name="password"></form>' })
        : route.request().url().startsWith('https://captcha.superswipe.com/')
          ? route.fulfill({ contentType: 'text/html', body: '<div>Offline verification</div>' + (options.noSiteKey ? '' : '<script type="text/plain">turnstile.render("#w",{sitekey:"0xOFFLINE_TEST_SITEKEY"})</script>') }) : route.fallback());
      const page = await context.newPage();
      const g = structuredClone(graph);
      for (const n of g.nodes) {
        if (['click', 'fill', 'mouse.click'].includes(n.kind) && !options.naturalInput) n.config.instant = true;
        if (n.kind === 'dwell' && !options.naturalInput) n.config = { ms: 1 };
        if (n.id === 'n_cookies_before_draw' && !options.naturalInput) n.config.script = n.config.script.replace('const timeoutMs = 4500;', 'const timeoutMs = 20;');
        if (n.config.timeoutMs) n.config.timeoutMs = 1500;
      }
      const address = { isDefault: true, firstName: 'Jane', lastName: "O'Neil", country: options.hiddenRegion ? 'HK' : options.country || 'US', street1: '123 Example St', street2: options.street2 || '', city: 'Test City', state: options.hiddenRegion ? '' : options.stateName || 'AZ', postalCode: options.hiddenRegion ? '' : '85001', phone: options.phone || '+16025550123' };
      const vars = new Map();
      const actions = [];
      const ctx = { page, context, profile: { id: 'offline-profile', name: 'Offline', persona: {
        identity: { email: 'jane@example.com', firstName: 'Jane', lastName: "O'Neil", phone: address.phone },
        addresses: options.noAddress ? [] : [address],
      } }, inputs: { url: storeUrl, product: options.product ?? product, size: options.size || '10.5', sizeMode: options.sizeMode || 'Single size', sizeMinimum: options.sizeMinimum || '8', sizeMaximum: options.sizeMaximum || '12', cardDraws: options.cardDraws ?? false, enterAllDraws: options.enterAllDraws ?? false, cardSource: options.cardSource ?? 'address', cardId: '' }, vars, signal: currentController.signal,
        log: () => {}, onNodeEnter: (id) => {
          const active = '[data-scrolls-travis-dialog="active"]';
          // Simulates SuperSwipe re-rendering its dialog just before Continue (seen live).
          if (id === 'n_continue' && options.rebind) actions.push(page.evaluate(() => document.querySelector('[data-scrolls-travis-dialog]')?.removeAttribute('data-scrolls-travis-dialog')));
          if (id === 'n_wait_terms') actions.push((async () => {
            assert.equal(await page.locator(active + ' .superswipe-checkbox:checked').count(), 5);
            if (!options.oneDraw) assert.equal(await page.locator('.superswipe-modal').first().locator('.superswipe-checkbox:checked').count(), options.precheckedTerms ? 3 : 0);
            if (options.naturalInput) {
              const times=JSON.parse(await page.locator(active).getAttribute('data-term-times'));
              assert.equal(times.length, 5);
              assert.ok(times.slice(1).every((time,i)=>time-times[i]>=30), 'Each checkbox must have its own pause');
            }
          })());
          if (id === 'n_solve_turnstile') actions.push((async () => {
            assert.equal(await page.locator(active + ' input[name="last_name"]').inputValue(), "O'Neil");
            assert.equal(await page.locator(active + ' input[name="address2"]').inputValue(), '');
            assert.equal(await page.locator(active + ' select[name="country"]').inputValue(), address.country);
            if (options.stateSelect) assert.equal(await page.locator(active + ' select[name="state"]').inputValue(), 'AZ');
            if (options.phonePrefix) assert.equal(await page.locator(active + ' input[name="phone"]').inputValue(), '6025550123');
            if (options.cookie || options.consentmo) assert.equal(await page.locator('body').getAttribute('data-cookie-accepted'), 'true');
            if (options.klaviyo) assert.equal(await page.locator('body').getAttribute('data-popup-closed'), 'true');
            if (!options.oneDraw) assert.equal(await page.locator('.superswipe-modal').first().getAttribute('aria-hidden'), 'true');
          })());
        },
      };
      try {
        let error;
        try { await runGraph(g, ctx); } catch (e) { error = e; }
        await Promise.all(actions);
        if (options.error) {
          assert.ok(error, name + ' must fail'); assert.match(error.message, options.error); assert.equal(recorded.length, 0);
        } else if (options.cpfm) {
          if (error) throw error;
          assert.equal(recorded.length, 1);
          assert.equal(recorded[0].productLabel, cpfmTitle + (options.enterAllDraws ? ' (+ other open draws)' : ''));
          assert.equal(recorded[0].site, 'cactusplantfleamarket.com');
          assert.equal(recorded[0].metadata.releaseId, 'cpfm-barley');
          assert.equal(vars.get('_result').summary, 'Entered ' + recorded[0].productLabel + ' · size ' + recorded[0].metadata.size);
          assert.ok((options.expectedSizes || ['10.5']).includes(recorded[0].metadata.size));
          assert.ok(!JSON.stringify([...vars.values(), recorded]).includes('fixture-turnstile-token'), 'the token must not reach graph variables or inventory');
          assert.equal(shopifySubmissions.length, 1);
          const { body, origin, at } = shopifySubmissions[0];
          assert.equal(origin, 'https://cactusplantfleamarket.com');
          // Same keys and order as the CPFM form: address unless hidden, SMS terms and enter-all only when shown.
          const keys = ['id', 'firstName', 'lastName', 'email', 'countryCode', 'tel', 'size'];
          if (!options.cpfmHideExtra) keys.push('address');
          keys.push('captcha', 'agreeTerms');
          if (options.cpfmSms) keys.push('agreeSmsTerms');
          if (options.cpfmEnterAll) keys.push('enterNextRaffle');
          keys.push('ref');
          assert.deepEqual(Object.keys(body), keys);
          assert.deepEqual({ id: body.id, firstName: body.firstName, lastName: body.lastName, email: body.email, countryCode: body.countryCode, tel: body.tel, size: body.size, captcha: body.captcha, agreeTerms: body.agreeTerms },
            { id: 'cpfm-barley', firstName: 'Jane', lastName: "O'Neil", email: 'jane@example.com', countryCode: 'US', tel: '(602) 555-0123', size: recorded[0].metadata.size, captcha: 'fixture-turnstile-token', agreeTerms: true });
          if (!options.cpfmHideExtra) assert.deepEqual(body.address, { address1: '123 Example St', city: 'Test City', region: 'AZ', zip: '85001', ...(options.street2 ? { address2: options.street2 } : {}) });
          if (options.cpfmSms) assert.equal(body.agreeSmsTerms, true);
          if (options.cpfmEnterAll) assert.equal(body.enterNextRaffle, !!options.enterAllDraws);
          const refFor = ms => require('node:crypto').createHash('sha256').update(new Date(ms).toISOString().substring(0, 16).split('').reverse().join('')).digest('hex');
          assert.ok([refFor(at), refFor(at - 60000)].includes(body.ref), 'ref must be SHA-256 of the reversed UTC minute');
          assert.equal(await page.locator('body').getAttribute('data-turnstile-sitekey'), SHOPIFY_SITEKEY);
          assert.equal(await page.locator('#scrolls-shopify-turnstile').isVisible(), false);
        } else if (options.shopify) {
          if (error) throw error;
          assert.equal(recorded.length, 1);
          assert.equal(recorded[0].productLabel, shopifyTitle + ' — WHITE' + (options.enterAllDraws ? ' (+ other open draws)' : ''));
          assert.equal(recorded[0].site, 'shop.travisscott.com');
          assert.equal(recorded[0].email, 'jane@example.com');
          assert.equal(recorded[0].metadata.releaseId, 'fixture-white');
          assert.equal(vars.get('_result').summary, 'Entered ' + recorded[0].productLabel + ' · size ' + recorded[0].metadata.size);
          assert.ok((options.expectedSizes || ['10.5']).includes(recorded[0].metadata.size));
          assert.equal(vars.get('_result').status, 'entered');
          assert.ok(!JSON.stringify([...vars.values(), recorded]).includes('fixture-turnstile-token'), 'the token must not reach graph variables or inventory');
          // One request, shaped exactly like the storefront's own (key order included).
          assert.equal(shopifySubmissions.length, 1);
          const { body, origin, at } = shopifySubmissions[0];
          assert.equal(origin, 'https://shop.travisscott.com');
          assert.deepEqual(Object.keys(body), ['id', 'firstName', 'lastName', 'email', 'countryCode', 'tel', 'size', 'agreeTerms', 'enterNextRaffle', 'captcha', 'ref']);
          assert.deepEqual({ ...body, ref: undefined }, { id: 'fixture-white', firstName: 'Jane', lastName: "O'Neil", email: 'jane@example.com', countryCode: 'US',
            tel: '+1 602-555-0123', size: recorded[0].metadata.size, agreeTerms: true, enterNextRaffle: !!options.enterAllDraws, captcha: 'fixture-turnstile-token', ref: undefined });
          const refFor = ms => require('node:crypto').createHash('sha256').update(new Date(ms).toISOString().substring(0, 16).split('').reverse().join('')).digest('hex');
          assert.ok([refFor(at), refFor(at - 60000)].includes(body.ref), 'ref must be SHA-256 of the reversed UTC minute');
          assert.equal(await page.locator('body').getAttribute('data-turnstile-sitekey'), SHOPIFY_SITEKEY);
          if (options.turnstile === 'interactive') assert.equal(await page.locator('body').getAttribute('data-turnstile-clicked'), 'true');
          assert.equal(await page.locator('#scrolls-shopify-turnstile').isVisible(), false);
        } else {
          if (error) throw error;
          assert.equal(recorded.length, 1); assert.equal(recorded[0].productLabel, product);
          assert.equal(recorded[0].site, options.site || 'shop.travisscott.com');
          assert.equal(recorded[0].email, 'jane@example.com');
          assert.ok((options.expectedVariants || ['202']).includes(recorded[0].metadata.variantId)); assert.equal(recorded[0].metadata.releaseId, 'release-1');
          assert.equal(vars.get('_result').status, 'entered');
          if (options.mode === 'standard') {
            assert.equal(solverCalls.length, 0);
            assert.equal(recorded[0].metadata.entry, 'card-on-file');
            assert.equal(recorded[0].metadata.confirmation, 'VV12345');
            assert.match(recorded[0].metadata.dueLater, /Due Oct 22, 2027/);
            assert.ok(!JSON.stringify(recorded[0]).includes('4242424242424242'), 'card number must not reach inventory');
          } else {
            assert.equal(solverCalls.length, 1);
            assert.deepEqual(vars.get('travisTurnstile'), { provider: 'capsolver', elapsedMs: 1 });
          }
        }
        if (options.shopify || options.cpfm) assert.equal(solverCalls.length, 0);
        if ((options.shopify || options.cpfm) && options.error) assert.equal(shopifySubmissions.length, options.submits ?? 0);
        console.log('PASS ' + name);
      } finally { await context.close(); }
    }
    const shopify = { shopify: true, noAddress: true, product: 'WHITE' };
    await scenario('Shopify draw passes verification and submits the storefront request', shopify);
    await scenario('Shopify draw matches exact title and colorway and offers size 16', { ...shopify, product: shopifyTitle + ' — WHITE', size: '16', expectedSizes: ['16'] });
    await scenario('Shopify draw uses the draw sizes for ranges', { ...shopify, sizeMode: 'Size range', sizeMinimum: '10.5', sizeMaximum: '18', expectedSizes: ['10.5', '16', '18'] });
    await scenario('Shopify draw random size', { ...shopify, sizeMode: 'Random', expectedSizes: ['9', '10.5', '16', '18'] });
    await scenario('Shopify draw clicks an interactive verification box', { ...shopify, turnstile: 'interactive' });
    await scenario('Shopify draw can enter all open draws', { ...shopify, enterAllDraws: true });
    await scenario('Shopify draw refuses enter-all when the draw does not offer it', { ...shopify, enterAllDraws: true, noEnterAll: true, error: /does not offer entering the other draws/ });
    await scenario('Shopify draw rejects an ambiguous title', { ...shopify, product: shopifyTitle, error: /exact title and colorway/ });
    await scenario('Shopify draw refuses a size it does not offer', { ...shopify, size: '12', error: /No sizes match the selection\. Available: 9, 10\.5, 16, 18/ });
    await scenario('Shopify draw refuses a closed draw', { ...shopify, shopifyClosed: true, error: /closed or unavailable/ });
    await scenario('Shopify draw ignores a prior confirmation', { ...shopify, shopifyStale: true, error: /already shows a signup status/ });
    await scenario('Shopify draw refuses an invalid phone number', { ...shopify, phone: '+11235550123', error: /valid 10-digit U\.S\. phone/ });
    await scenario('Shopify draw never sends contact details to an unknown endpoint', { ...shopify, submitUrl: 'https://collector.example.com/raffle/entry', error: /unrecognized address/ });
    await scenario('Shopify draw stops when verification never completes', { ...shopify, turnstile: 'never', error: /Timeout/ });
    await scenario('Shopify draw reports a store rejection and records nothing', { ...shopify, entryResponse: [400, 'Invalid captcha'], submits: 1, error: /rejected the entry \(HTTP 400: Invalid captcha\)/ });
    await scenario('Shopify draw needs the store confirmation', { ...shopify, entryResponse: [200, 'pending'], submits: 1, error: /did not confirm the entry: pending/ });
    const cpfm = { cpfm: true, product: '' };
    await scenario('CPFM blank title enters the only open draw with the shipping address', cpfm);
    await scenario('CPFM colorway in brackets and full state name', { ...cpfm, product: 'barley', stateName: 'Arizona', size: '15', expectedSizes: ['15'] });
    await scenario('CPFM full title, address line 2 and size range', { ...cpfm, product: cpfmTitle, street2: 'Apt 4', sizeMode: 'Size range', sizeMinimum: '4', sizeMaximum: '11', expectedSizes: ['4.5', '10.5'] });
    await scenario('CPFM interactive verification box', { ...cpfm, turnstile: 'interactive' });
    await scenario('CPFM hidden extra fields send no address', { ...cpfm, cpfmHideExtra: true, noAddress: true });
    await scenario('CPFM SMS terms and enter-all when the draw shows them', { ...cpfm, cpfmSms: true, cpfmEnterAll: true, enterAllDraws: true });
    await scenario('CPFM enter-all off is sent when the draw shows it', { ...cpfm, cpfmEnterAll: true });
    await scenario('CPFM one-size draw needs no size match', { ...cpfm, cpfmOneSize: true, size: '9', expectedSizes: ['One Size'] });
    await scenario('CPFM refuses enter-all when the draw does not offer it', { ...cpfm, enterAllDraws: true, error: /does not offer entering the other draws/ });
    await scenario('CPFM closed draw by name', { ...cpfm, product: 'BLACK', error: /closed or unavailable/ });
    await scenario('CPFM unknown title lists the draws', { ...cpfm, product: 'RED', error: /Choose one Cactus Plant Flea Market draw.*AIR FLEA 1 \(BARLEY\), NIKE CPFM AIR FLEA 1 \(BLACK\)/ });
    await scenario('CPFM needs a shipping address', { ...cpfm, noAddress: true, error: /Add a U\.S\. shipping address/ });
    await scenario('CPFM refuses a non-U.S. address', { ...cpfm, country: 'CA', error: /U\.S\. addresses only; this profile ships to CA/ });
    await scenario('CPFM refuses an unknown state', { ...cpfm, stateName: 'Ontario', error: /not a U\.S\. state: Ontario/ });
    await scenario('CPFM refuses a size it does not offer', { ...cpfm, size: '12', error: /No sizes match the selection\. Available: 4\.5, 10\.5, 15/ });
    await scenario('CPFM never sends details to an unknown endpoint', { ...cpfm, submitUrl: 'https://collector.example.com/raffle/entry', error: /unrecognized address/ });
    await scenario('CPFM store rejection records nothing', { ...cpfm, entryResponse: [400, 'Invalid captcha'], submits: 1, error: /rejected the entry \(HTTP 400: Invalid captcha\)/ });
    await scenario('CPFM unexpected reply message records nothing', { ...cpfm, entryResponse: [200, 'pending'], submits: 1, error: /did not confirm the entry: pending/ });
    await scenario('Correct detached dialog, exact size, quoted name, blank optional address and confirmed inventory');
    await scenario('State dropdown and separate phone prefix', { stateSelect: true, phonePrefix: true });
    await scenario('State dropdown matches full state name', { stateSelect: true, stateName: 'Arizona' });
    await scenario('Invalid state fails before solving', { stateSelect: true, stateName: 'Invalid', error: /does not match an available option/ });
    assert.equal(solverCalls.length, 0);
    await scenario('Cookie banner before opening the draw', { cookie: 'early' });
    await scenario('Cookie banner appearing on the address page', { cookie: 'late' });
    await scenario('Blank rejected field prevents CAPTCHA and submission', { rejectField: true, error: /not filled correctly: address1/ });
    assert.equal(solverCalls.length, 0);
    await scenario('Production input settings and individually delayed boxes', { naturalInput: true, stateSelect: true, phonePrefix: true, cookie: 'late' });
    await scenario('Already checked acknowledgments stay checked', { precheckedTerms: true });
    await scenario('Missing acknowledgment fails before solving', { termsCount: 4, error: /Expected five draw acknowledgment boxes/ });
    assert.equal(solverCalls.length, 0);
    await scenario('Disabled acknowledgment fails before solving', { disabledTerms: true, error: /disabled the draw acknowledgment/ });
    assert.equal(solverCalls.length, 0);
    await scenario('Rejected checkbox change fails before solving', { rejectTerms: true, error: /did not keep all draw acknowledgment/ });
    assert.equal(solverCalls.length, 0);
    await scenario('Hidden country-specific state/postal fields', { hiddenRegion: true });
    await scenario('Missing size never falls back', { size: '15', error: /size is missing/ });
    await scenario('Delayed status check waits for selected product despite another enabled draw', { statusDelay: 500 });
    await scenario('Initially hidden button becomes visible after status check', { statusDelay: 500, hiddenButton: true });
    await scenario('Closed selected draw times out despite another enabled draw', { closed: true, error: /Timeout/ });
    assert.equal(solverCalls.length, 0);
    await scenario('Status check that never finishes times out without solving', { statusDelay: 10000, error: /Timeout/ });
    assert.equal(solverCalls.length, 0);
    await scenario('Payment-required draw', { mode: 'pay_now', error: /no-payment/ });
    await scenario('Missing shipping profile', { noAddress: true, error: /shipping address/ });
    await scenario('Stale prior entry never records a new entry', { stale: true, error: /already shows an entry/ });
    await scenario('No confirmed submission never records inventory', { noSuccess: true, error: /Timeout/ });
    await scenario('Unexpected store URL', { url: 'https://example.com/', error: /HTTPS URL/ });
    await scenario('Missing widget key avoids a paid solver call', { noSiteKey: true, error: /one Turnstile site key/ });
    assert.equal(solverCalls.length, 0);
    await scenario('Provider error prevents submission', { providerFailure: true, error: /Mock provider failure/ });
    await scenario('Cancellation discards late solver tokens', { cancel: true, error: /aborted/ });
    await scenario('Replaced verification frame rejects the token', { replaceFrame: true, error: /Verification frame changed/ });
    await scenario('Site rejection is reported and not recorded', { rejectEntry: true, error: /Entry rejected by the site: Verification failed/ });
    await scenario('Individual size 9', { size: '9', expectedVariants: ['201'] });
    await scenario('Range picks only sizes inside inclusive bounds', { sizeMode: 'Size range', sizeMinimum: '10', sizeMaximum: '11' });
    await scenario('Range includes both endpoints', { sizeMode: 'Size range', sizeMinimum: '9', sizeMaximum: '10.5', expectedVariants: ['201', '202'] });
    await scenario('Random picks from the supported available sizes', { sizeMode: 'Random', expectedVariants: ['201', '202'] });
    await scenario('Random excludes unavailable and unsupported sizes', { sizeMode: 'Random', unavailableNine: true });
    await scenario('Reversed range fails before entry', { sizeMode: 'Size range', sizeMinimum: '12', sizeMaximum: '8', error: /valid size range/ });
    await scenario('Empty available range fails without fallback', { sizeMode: 'Size range', sizeMinimum: '14', sizeMaximum: '15', error: /no sizes match/ });
    const vv = { url: 'https://victorvictor.com/', site: 'victorvictor.com' };
    await scenario('Victor Victor store records its own site', { ...vv, consentmo: true });
    await scenario('Victor Victor www host', { ...vv, url: 'https://www.victorvictor.com/' });
    await scenario('Consentmo banner and Klaviyo popup are dismissed', { ...vv, consentmo: true, klaviyo: true, naturalInput: true });
    await scenario('Blank title enters the only draw on the page', { ...vv, product: '', oneDraw: true });
    await scenario('Blank title with several draws asks for one', { ...vv, product: '', error: /enter the exact product title\. Draws on this page: OTHER PRODUCT; AIR FORCE/ });
    await scenario('Unknown title lists the draws found', { ...vv, product: 'NOT A DRAW', error: /found 0\. Check the product title\. Draws on this page/ });
    await scenario('Curly apostrophe matches the title', { product: 'AIR FORCE 1 \u201907 LOW CACTUS JACK' });
    await scenario('Hidden duplicate layout of the same draw', { ...vv, duplicate: true, statusDelay: 300 });
    await scenario('Locked store fails before waiting for draws', { ...vv, url: 'https://victorvictor.com/password', error: /password-protected/ });
    assert.equal(solverCalls.length, 0);
    await scenario('One-size drop needs no size picker', { ...vv, variantSet: 'oneSize' });
    await scenario('Apparel label Medium matches size M', { ...vv, variantSet: 'apparel', size: 'M' });
    await scenario('Apparel range S to M', { ...vv, variantSet: 'apparel', sizeMode: 'Size range', sizeMinimum: 'S', sizeMaximum: 'M', expectedVariants: ['201', '202'] });
    await scenario('Apparel size missing lists available sizes', { ...vv, variantSet: 'apparel', size: 'L', error: /no sizes match the selection\. Available: Small, Medium, X-Large/ });
    await scenario('Mixed shoe/apparel range fails before entry', { ...vv, sizeMode: 'Size range', sizeMinimum: '10', sizeMaximum: 'L', error: /two shoe sizes or two apparel sizes/ });
    await scenario('Colour / Size options pick the size chip', { ...vv, variantSet: 'options', optionNames: ['Color', 'Size'], size: 'M', expectedVariants: ['202'] });
    await scenario('Several colours are not guessed', { ...vv, variantSet: 'colours', optionNames: ['Color', 'Size'], size: 'M', error: /also asks for Color/ });
    await scenario('Pickup-only draw fails before solving', { ...vv, pickup: true, error: /pickup-only/ });
    assert.equal(solverCalls.length, 0);
    await scenario('Other Shopify store is rejected', { url: 'https://victorvictor.example.com/', error: /HTTPS URL on shop\.travisscott\.com or victorvictor\.com/ });
    const card = { url: 'https://victorvictor.com/', site: 'victorvictor.com', mode: 'standard', cardDraws: true, stateSelect: true };
    await scenario('Card draw needs the opt-in', { ...card, cardDraws: false, error: /Turn on Card draws/ });
    await scenario('Card draw: queue, checkout, card frames and confirmation', card);
    await scenario('Card draw with human typing into card frames', { ...card, naturalInput: true });
    await scenario('Card draw without a cardholder name uses the profile name', { ...card, cardName: '' });
    await scenario('Card draw stops when money is due today', { ...card, dueToday: '158.40', error: /does not show \$0\.00 due today/ });
    await scenario('Declined card is reported and not recorded', { ...card, decline: true, error: /Checkout was not completed: Your card was declined/ });
    await scenario('No shipping option stops before payment', { ...card, noShipping: true, error: /no shipping option/ });
    await scenario('Dialog re-rendered after acknowledgments still continues', { ...card, rebind: true });
    await scenario('No-payment draw continues after a dialog re-render', { rebind: true });
    await scenario('Missing Key Vault card fails before checkout', { ...card, cardSource: 'vault', noCard: true, error: /no card found/ });
    await scenario('Address record without a card fails before checkout', { ...card, noCard: true, error: /no saved card/ });
    await scenario('Key Vault card source still enters', { ...card, cardSource: 'vault' });
    await scenario('Older app ignoring the address source stops before checkout', { ...card, oldApp: true, error: /need Scrolls 1\.10\.53/ });
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
