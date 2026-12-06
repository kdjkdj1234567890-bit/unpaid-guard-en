/* UnpaidGuard — free diagnosis engine + demand letter preview
 * Written fresh for the English landing page.
 * Jurisdiction-neutral: no country-specific statute, fee or procedure.
 * Everything runs in the browser. Nothing is uploaded.
 */
(function (global) {
  'use strict';

  /* ── Config: change the price here and every price on the page follows ── */
  var CONFIG = {
    PRICE_USD: 24,                 /* one-time price, proposal — not yet confirmed */
    CURRENCY: 'USD',
    PAYMENT_URL: '',               /* Dodo Payments checkout link — placeholder until Dodo signup is done */
    CONTACT_EMAIL: 'ralehdwlsdj1234567890@gmail.com',
    SITE_NAME: 'UnpaidGuard'
  };

  /* ── Scoring weights (generic factors, jurisdiction-neutral) ── */
  var CONTRACT = {
    written:  { score: 30, label: 'Written contract' },
    email:    { score: 26, label: 'Email agreement' },
    chat:     { score: 20, label: 'Chat or text agreement' },
    verbal:   { score: 8,  label: 'Verbal agreement only' }
  };

  var EVIDENCE = {
    commits:  { score: 25, label: 'Code commits or live link' },
    file:     { score: 22, label: 'Email or original files sent' },
    chat:     { score: 15, label: 'Client confirmed delivery in chat' },
    demo:     { score: 12, label: 'Demo or screenshots only' },
    none:     { score: 0,  label: 'No evidence' }
  };

  var COUNTERPARTY = {
    company:  { score: 15, label: 'Company' },
    sole:     { score: 12, label: 'Sole trader / sole proprietor' },
    person:   { score: 7,  label: 'Individual (not a business)' },
    unknown:  { score: 5,  label: 'Unknown / not verified' }
  };

  /* Strict date parsing: only real YYYY-MM-DD dates. Anything else is null,
   * so a bad or missing date can never silently become a valid one. */
  function toDate(v) {
    if (v instanceof Date) return new Date(v.getFullYear(), v.getMonth(), v.getDate());
    if (typeof v === 'string') {
      var s = v.trim();
      if (!s) return null;
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
      if (!m) return null;
      var d = new Date(+m[1], +m[2] - 1, +m[3]);
      if (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return null;
      return d;
    }
    return null;
  }

  function daysBetween(from, to) {
    var a = toDate(from), b = toDate(to);
    if (!a || !b) return 0;
    return Math.floor((b - a) / 86400000);
  }

  function addDays(base, n) {
    var d = toDate(base) || new Date();
    d.setDate(d.getDate() + n);
    return d;
  }

  function fmtDateLong(d) {
    var x = toDate(d);
    if (!x) return '';
    var months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    return months[x.getMonth()] + ' ' + x.getDate() + ', ' + x.getFullYear();
  }

  function fmtDateISO(d) {
    var x = toDate(d);
    if (!x) return '';
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate());
  }

  /* Strict money parsing: commas and spaces are stripped, anything else that
   * is not a plain decimal number fails to 0 instead of silently mangling
   * (old code turned "1e6" into 16 and "-500" into 500). Capped at $10M. */
  function parseMoney(v) {
    if (typeof v === 'number') return isNaN(v) ? 0 : Math.max(0, Math.min(v, 10000000));
    var s = String(v == null ? '' : v).replace(/[,\s]/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return 0;
    var n = parseFloat(s);
    return isNaN(n) ? 0 : Math.max(0, Math.min(n, 10000000));
  }

  function fmtUSD(n, decimals) {
    var d = (decimals == null ? 2 : decimals);
    var x = Math.round((+n || 0) * Math.pow(10, d)) / Math.pow(10, d);
    return '$' + x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtUSD0(n) { return fmtUSD(n, 0); }

  /* Simple interest: principal x annual rate x days / 365. Only from an agreed rate. Rounded to the nearest cent. */
  function interest(principal, annualRate, days) {
    if (!principal || days <= 0 || !annualRate) return 0;
    return Math.round(principal * annualRate * days / 365 * 100) / 100;
  }

  function delayScore(days) {
    if (days == null) return 0;
    if (days <= 30) return 15;
    if (days <= 90) return 13;
    if (days <= 180) return 10;
    if (days <= 365) return 6;
    if (days <= 730) return 3;
    return 0;
  }

  function band(score) {
    if (score >= 80) return { key: 'very-high', label: 'Very high', tone: 'good' };
    if (score >= 65) return { key: 'high', label: 'High', tone: 'good' };
    if (score >= 50) return { key: 'moderate', label: 'Moderate', tone: 'warn' };
    if (score >= 35) return { key: 'low', label: 'Low', tone: 'bad' };
    return { key: 'very-low', label: 'Very low', tone: 'bad' };
  }

  function verdictOf(score, delayDays, principal) {
    if (principal != null && principal <= 0) return 'The numbers show nothing unpaid — check the amounts you entered.';
    if (delayDays == null) return 'Enter the payment due date to complete the diagnosis — the score above is partial without it.';
    if (delayDays === 0) return 'The payment date has not passed yet. Send the demand letter the day after the due date — that is when it has the most effect.';
    if (score >= 80) return 'Send the demand letter now. Your evidence is solid.';
    if (score >= 65) return 'Start with the demand letter. A little more evidence would make it stronger.';
    if (score >= 50) return 'Organize your evidence first, then send the demand letter.';
    return 'Strengthen your records first. Once the evidence is in order, send the demand letter.';
  }

  /* ── Diagnosis ── */
  function diagnose(input, today) {
    today = toDate(today || new Date());
    var amount = Math.round(parseMoney(input.amount) * 100) / 100;
    var paid = Math.round(parseMoney(input.paid) * 100) / 100;
    var principal = Math.max(0, Math.round((amount - paid) * 100) / 100);
    var contract = CONTRACT[input.contract] || CONTRACT.verbal;
    var evidence = EVIDENCE[input.evidence] || EVIDENCE.none;
    var counterparty = COUNTERPARTY[input.counterparty] || COUNTERPARTY.unknown;
    var clarityScore = input.clarity === 'yes' ? 15 : 4;

    var due = toDate(input.dueDate);
    /* No due date means the delay is unknown — it must not score as
     * "0 days overdue" (the old code gave that the maximum delay points). */
    var delayDays = due ? Math.max(0, daysBetween(due, today)) : null;

    var agreedRate = Math.max(0, Math.min(30, parseFloat(input.rate) || 0)) / 100;
    var interestNow = interest(principal, agreedRate, delayDays);
    var claim = Math.round((principal + interestNow) * 100) / 100;
    var rateLabel = agreedRate > 0
      ? 'Agreed late interest rate: ' + (agreedRate * 100) + '% per year'
      : 'No agreed rate entered — interest depends on your contract and local law.';

    var score = contract.score + evidence.score + counterparty.score + clarityScore + delayScore(delayDays);
    score = Math.max(0, Math.min(100, score));
    var level = band(score);
    /* No unpaid balance means there is nothing to recover — the score must
     * never read "High" for a $0 claim. */
    if (principal <= 0) {
      score = Math.min(score, 49);
      level = band(score);
    }

    var reasons = [
      { key: 'contract', label: 'Contract form', value: contract.score, max: 30, note: contract.label },
      { key: 'evidence', label: 'Delivery evidence', value: evidence.score, max: 25, note: evidence.label },
      { key: 'counterparty', label: 'Client', value: counterparty.score, max: 15, note: counterparty.label },
      { key: 'clarity', label: 'Amount and date in writing', value: clarityScore, max: 15, note: clarityScore === 15 ? 'In writing' : 'Verbal only' },
      { key: 'delay', label: 'Overdue period', value: delayScore(delayDays), max: 15, note: delayDays == null ? 'No due date entered' : delayDays + ' days overdue' }
    ];

    var flags = [];
    if (contract.score <= 8) flags.push({ tone: 'warn', text: 'No written contract — chat and email records are your only basis.' });
    if (evidence.score <= 12) flags.push({ tone: 'warn', text: 'Weak delivery proof — gather commit logs, live links or delivery emails.' });
    if (clarityScore < 15) flags.push({ tone: 'warn', text: 'Amount and due date are hard to pin down.' });
    if (counterparty.score <= 5) flags.push({ tone: 'warn', text: 'Client name and address not verified — the letter may not reach them.' });
    if (delayDays == null) flags.push({ tone: 'warn', text: 'No due date entered — the score is incomplete without it.' });
    if (delayDays === 0) flags.push({ tone: 'info', text: 'The payment date has not passed yet.' });
    if (principal <= 0) flags.push({ tone: 'info', text: 'Nothing is unpaid in the numbers entered — there is no balance to collect.' });
    if (delayDays > 365) flags.push({ tone: 'bad', text: 'Over a year overdue — time limits for claims vary by jurisdiction. Check your local deadline.' });

    var tips = [];
    if (contract.score <= 8) tips.push('Even without a written contract, save every chat and email where the amount, deadline and payment were discussed — in time order. That is the core evidence.');
    if (evidence.score <= 15) tips.push('Your delivery proof is thin. Collect commit logs, a live link, delivery emails, and any message where the client said the work was received.');
    if (clarityScore < 15) tips.push('Find the message where the amount and the due date are written down. If the amount is not pinned down, the claim is shaky.');
    if (counterparty.score <= 7) tips.push('Confirm the client\u2019s exact legal name and address. A demand letter needs a real address to reach.');
    if (delayDays === 0) tips.push('The due date has not passed. Late interest starts after the due date, so the day after is the best time to send the letter.');
    if (delayDays > 365) tips.push('Time limits for claims vary by jurisdiction and can be short. Check your local deadline before you wait any longer.');
    if (!tips.length) tips.push('Your evidence looks solid. A demand letter is the fastest next step for most cases like this.');
    tips.push('Send the letter with proof of delivery if your postal service offers it — keep the receipt.');

    return {
      amount: amount, paid: paid, principal: principal,
      delayDays: delayDays, dueDate: due,
      rate: agreedRate, rateLabel: rateLabel,
      interest: interestNow, claim: claim,
      score: score, level: level,
      verdict: verdictOf(score, delayDays, principal),
      reasons: reasons, flags: flags, tips: tips,
      contract: contract, evidence: evidence, counterparty: counterparty,
      clarity: clarityScore
    };
  }

  /* ── Generic next-steps timeline ── */
  function timeline(result, today) {
    var base = toDate(today || new Date());
    /* The letter goes out the day after the due date. If the due date is
     * still ahead, the whole timeline shifts to it instead of "tomorrow". */
    var sendDate = addDays(base, 1);
    var sendBody = 'State the balance of ' + fmtUSD(result.principal) + ' and give a 7-day payment deadline. Keep proof of sending.';
    if (result.delayDays == null) {
      sendDate = base;
      sendBody = 'Enter the payment due date first — the letter is most effective the day after the due date.';
    } else if (result.delayDays === 0 && result.dueDate && toDate(result.dueDate) > base) {
      sendDate = addDays(result.dueDate, 1);
      sendBody = 'The due date has not passed yet. Send the letter the day after it, stating the balance of ' + fmtUSD(result.principal) + ' and giving a 7-day payment deadline. Keep proof of sending.';
    }
    return [
      { when: fmtDateLong(base), title: 'Organize your evidence',
        body: 'Put the contract, chat logs, emails, delivery proof and payment records in time order, in one file. This file is the basis for everything that follows.' },
      { when: fmtDateLong(sendDate), title: 'Send the demand letter',
        body: sendBody },
      { when: fmtDateLong(addDays(sendDate, 7)), title: 'Deadline reached',
        body: 'If nothing arrived, send a firm written follow-up and restate the deadline. Do not agree to a new vague date — ask for a payment plan with dates and amounts in writing.' },
      { when: fmtDateLong(addDays(sendDate, 14)), title: 'Consider the next step',
        body: 'Options to weigh: filing a low-value claim, a collection service, or local legal advice. Rules, costs and limits differ by jurisdiction.' },
      { when: fmtDateLong(addDays(sendDate, 29)), title: 'Review and decide',
        body: 'If it is still unpaid, weigh the claim size against the cost of the next step. A filed claim also creates a record the other side has to answer.' }
    ];
  }

  /* ── Demand letter template (general, jurisdiction-neutral) ── */
  function buildLetter(d) {
    var lines = [];
    lines.push(fmtDateLong(d.letterDate || new Date()));
    lines.push('');
    lines.push(d.creditorName || '[Your name]');
    lines.push(d.creditorAddress || '[Your address]');
    lines.push(d.creditorContact || '[Your email]');
    lines.push('');
    lines.push(d.debtorName || '[Client name]');
    lines.push(d.debtorAddress || '[Client address]');
    lines.push('');
    lines.push('Re: Demand for payment — ' + (d.projectName || '[Project name]'));
    lines.push('');
    lines.push('Dear ' + (d.debtorName || '[Client name]') + ',');
    lines.push('');
    lines.push('I am writing about unpaid fees for ' + (d.projectName || '[the project]') + '.');
    lines.push('');
    lines.push('We agreed' + (d.contractDate ? ' on ' + fmtDateLong(d.contractDate) : '') +
      ' that I would carry out this work. I delivered it' +
      (d.deliveryDate ? ' on ' + fmtDateLong(d.deliveryDate) : '') + '.');
    lines.push('');
    lines.push('The total agreed fee was ' + fmtUSD(d.amount) + '. I have received ' +
      fmtUSD(d.paid) + ', leaving a balance of ' + fmtUSD(d.principal) +
      ' due' + (d.dueDate ? ' on ' + fmtDateLong(d.dueDate) : '') + '.');
    if (d.rate > 0 && d.interest > 0) {
      lines.push('');
      lines.push('Late interest at the rate of ' + (d.rate * 100) +
        '% per year agreed in writing has accrued to ' + fmtUSD(d.interest) + ' as of ' +
        fmtDateLong(d.letterDate || new Date()) + ', bringing the total due to ' + fmtUSD(d.claim) + '.');
    }
    lines.push('');
    lines.push('Please pay the balance of ' + fmtUSD(d.claim) + ' within 7 days of the date of this letter' +
      (d.bankAccount ? ', using these payment details: ' + d.bankAccount : '') + '.');
    lines.push('');
    lines.push('If I do not receive payment by ' + fmtDateLong(addDays(d.letterDate || new Date(), 7)) +
      ', I will consider further steps, which may include filing a claim in the appropriate forum.');
    lines.push('');
    lines.push('Please contact me at ' + (d.creditorContact || '[your email]') +
      ' if you need anything to process this payment.');
    lines.push('');
    lines.push('Yours sincerely,');
    lines.push('');
    lines.push(d.creditorName || '[Your name]');
    lines.push('');
    lines.push('—');
    lines.push('This is a general template, not legal advice. Laws, deadlines and procedures differ by jurisdiction.');
    return lines.join('\n');
  }

  /* Mask personal fields in the free preview. Word boundaries only, longest
   * secret first — a short name must never eat part of another word. */
  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  function maskLetter(text, secrets) {
    var out = text;
    var list = (secrets || []).filter(function (s) { return s && s.length > 1; });
    list.sort(function (a, b) { return b.length - a.length; });
    list.forEach(function (s) {
      var re = new RegExp('\\b' + escapeRegExp(s) + '\\b', 'g');
      out = out.replace(re, '\u2022\u2022\u2022\u2022\u2022\u2022');
    });
    return out;
  }

  /* ── Share link: encode diagnosis inputs in the URL hash ── */
  var CODES = {
    contract: { written: 'w', email: 'e', chat: 'c', verbal: 'v' },
    counterparty: { company: 'c', sole: 's', person: 'p', unknown: 'u' },
    evidence: { commits: 'g', file: 'f', chat: 'c', demo: 'd', none: 'n' }
  };

  function encodeInput(input) {
    return [
      'a=' + encodeURIComponent(parseMoney(input.amount)),
      'p=' + encodeURIComponent(parseMoney(input.paid)),
      'd=' + encodeURIComponent(input.dueDate || ''),
      'c=' + encodeURIComponent(CODES.contract[input.contract] || 'c'),
      'o=' + encodeURIComponent(CODES.counterparty[input.counterparty] || 's'),
      'e=' + encodeURIComponent(CODES.evidence[input.evidence] || 'f'),
      'k=' + (input.clarity === 'yes' ? '1' : '0'),
      'r=' + encodeURIComponent(parseMoney(input.rate) || 0)
    ].join('&');
  }

  function decodeInput(hash) {
    var q = String(hash || '').replace(/^#/, '');
    if (!q) return null;
    var map = {};
    try {
      q.split('&').forEach(function (kv) {
        var i = kv.indexOf('=');
        if (i > 0) map[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1));
      });
    } catch (e) { return null; }
    if (!map.a) return null;
    function keyFrom(obj, code) {
      for (var k in obj) if (obj[k] === code) return k;
      return null;
    }
    var contract = keyFrom(CODES.contract, map.c);
    var counterparty = keyFrom(CODES.counterparty, map.o);
    var evidence = keyFrom(CODES.evidence, map.e);
    if ((map.c && !contract) || (map.o && !counterparty) || (map.e && !evidence)) return null;
    return {
      amount: parseMoney(map.a),
      paid: parseMoney(map.p),
      dueDate: map.d || '',
      contract: contract || 'chat',
      counterparty: counterparty || 'sole',
      evidence: evidence || 'file',
      clarity: map.k === '1' ? 'yes' : 'no',
      rate: parseMoney(map.r)
    };
  }

  /* ── Order flow: payment link when configured, email order until then ── */
  function orderMailto(context) {
    var lines = [];
    lines.push('Hello, I would like to order the UnpaidGuard Demand Letter Pack ($' + CONFIG.PRICE_USD + ', one-time).');
    lines.push('');
    lines.push('Product: Demand Letter Pack ($' + CONFIG.PRICE_USD + ' one-time)');
    lines.push('');
    if (context) {
      lines.push('My case (from the free diagnosis):');
      lines.push('- Total contract amount: ' + fmtUSD(context.amount));
      lines.push('- Already received: ' + fmtUSD(context.paid));
      lines.push('- Unpaid balance: ' + fmtUSD(context.principal));
      lines.push('- Payment due date: ' + (context.dueDate ? fmtDateLong(context.dueDate) : '-'));
      lines.push('- Days overdue: ' + (context.delayDays || 0));
      lines.push('- Contract form: ' + (context.contract || '-'));
      lines.push('- Delivery evidence: ' + (context.evidence || '-'));
      lines.push('- Client type: ' + (context.counterparty || '-'));
      lines.push('- Diagnosis score: ' + (context.score != null ? context.score + ' / 100' : '-'));
      lines.push('');
    }
    lines.push('Please send me the payment link and the download.');
    lines.push('');
    lines.push('Name:');
    lines.push('Email for delivery:');
    return 'mailto:' + CONFIG.CONTACT_EMAIL +
      '?subject=' + encodeURIComponent('Order: UnpaidGuard Demand Letter Pack ($' + CONFIG.PRICE_USD + ')') +
      '&body=' + encodeURIComponent(lines.join('\n'));
  }

  function orderPack(context) {
    if (CONFIG.PAYMENT_URL && /^https:\/\//.test(CONFIG.PAYMENT_URL)) {
      global.open(CONFIG.PAYMENT_URL, '_blank', 'noopener');
    } else {
      global.location.href = orderMailto(context);
    }
  }

  /* ── Browser UI wiring ── */
  function $(id) { return document.getElementById(id); }

  function readDiagnosisForm() {
    return {
      amount: $('amount').value,
      paid: $('paid').value,
      dueDate: $('dueDate').value,
      contract: $('contract').value,
      counterparty: $('counterparty').value,
      evidence: $('evidence').value,
      clarity: $('clarity').value,
      rate: $('rate').value
    };
  }

  function fillDiagnosisForm(input) {
    if (input.amount != null) $('amount').value = Number(input.amount).toLocaleString('en-US');
    if (input.paid != null) $('paid').value = Number(input.paid).toLocaleString('en-US');
    if (input.dueDate != null) $('dueDate').value = input.dueDate;
    if (input.contract) $('contract').value = input.contract;
    if (input.counterparty) $('counterparty').value = input.counterparty;
    if (input.evidence) $('evidence').value = input.evidence;
    if (input.clarity) $('clarity').value = input.clarity;
    if (input.rate != null) $('rate').value = input.rate;
  }

  var lastResult = null;
  var lastInput = null;

  function runDiagnosis() {
    var input = readDiagnosisForm();
    var err = $('formError');
    function fail(msg) {
      if (err) { err.textContent = msg; err.hidden = false; err.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      $('result').hidden = true;
      lastResult = null; lastInput = null;
      return true;
    }
    var amount = parseMoney(input.amount);
    var paid = parseMoney(input.paid);
    if (!(amount > 0)) return fail('Enter the total contract amount — it must be more than $0.');
    if (paid > amount) return fail('The amount already received cannot be more than the total contract amount.');
    if (!input.dueDate) return fail('Enter the payment due date — the diagnosis needs it to score the delay.');
    if (err) err.hidden = true;
    lastInput = input;
    var r = diagnose(input);
    lastResult = r;

    $('result').hidden = false;
    $('scoreRing').style.setProperty('--p', r.score);
    $('scoreValue').textContent = r.score;
    $('scoreLabel').textContent = r.level.label;
    $('scoreSub').textContent = r.contract.label + ' · ' + r.evidence.label;
    $('resultVerdict').textContent = r.verdict;
    $('chipDelay').textContent = r.delayDays + ' days overdue';
    $('chipPath').textContent = r.score >= 50 ? 'Send a demand letter first' : 'Strengthen records first';

    var reasons = $('reasonList');
    reasons.innerHTML = '';
    r.reasons.forEach(function (x) {
      var li = document.createElement('li');
      var a = document.createElement('span');
      a.textContent = x.label + ' — ' + x.note;
      var b = document.createElement('span');
      b.textContent = x.value + ' / ' + x.max;
      li.appendChild(a); li.appendChild(b);
      reasons.appendChild(li);
    });

    $('rClaim').textContent = fmtUSD(r.claim);
    $('rPrincipal').textContent = fmtUSD(r.principal);
    $('rInterest').textContent = fmtUSD(r.interest);
    $('rDelayDays').textContent = '(' + r.delayDays + ' days)';
    $('rRateLabel').textContent = r.rateLabel;

    var flags = $('flagList');
    flags.innerHTML = '';
    if (r.flags.length) {
      flags.hidden = false;
      r.flags.forEach(function (f) {
        var div = document.createElement('div');
        div.className = 'flag ' + f.tone;
        div.textContent = f.text;
        flags.appendChild(div);
      });
    } else { flags.hidden = true; }

    var tl = $('timelineList');
    tl.innerHTML = '';
    timeline(r).forEach(function (s) {
      var li = document.createElement('li');
      var b = document.createElement('b');
      b.textContent = s.title + ' — ' + s.when;
      var p = document.createElement('p');
      p.textContent = s.body;
      li.appendChild(b); li.appendChild(p);
      tl.appendChild(li);
    });

    var tips = $('tipList');
    tips.innerHTML = '';
    r.tips.forEach(function (t) {
      var li = document.createElement('li');
      li.textContent = t;
      tips.appendChild(li);
    });

    $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function dueDaysAgo(n) {
    var d = new Date();
    d.setDate(d.getDate() - n);
    return fmtDateISO(d);
  }

  var SAMPLES = {
    1: { amount: 4000, paid: 2000, dueDate: 'D-90', contract: 'written', counterparty: 'company', evidence: 'file', clarity: 'yes', rate: 5 },
    2: { amount: 4000, paid: 0, dueDate: 'D-90', contract: 'verbal', counterparty: 'sole', evidence: 'chat', clarity: 'no', rate: '' },
    3: { amount: 800, paid: 0, dueDate: 'D-30', contract: 'verbal', counterparty: 'sole', evidence: 'chat', clarity: 'no', rate: '' },
    4: { amount: 12000, paid: 9000, dueDate: 'D-400', contract: 'written', counterparty: 'company', evidence: 'commits', clarity: 'yes', rate: 8 }
  };

  var PRESETS = {
    1: { amount: 4000, paid: 2000, dueDate: 'D-90', contract: 'chat', counterparty: 'company', evidence: 'chat', clarity: 'yes', rate: '' },
    2: { amount: 3000, paid: 0, dueDate: 'D-60', contract: 'email', counterparty: 'sole', evidence: 'file', clarity: 'yes', rate: '' },
    3: { amount: 1500, paid: 0, dueDate: 'D-180', contract: 'chat', counterparty: 'unknown', evidence: 'demo', clarity: 'no', rate: '' },
    4: { amount: 2500, paid: 1250, dueDate: 'D-45', contract: 'written', counterparty: 'company', evidence: 'commits', clarity: 'yes', rate: '' },
    5: { amount: 5000, paid: 0, dueDate: 'D-30', contract: 'email', counterparty: 'company', evidence: 'file', clarity: 'yes', rate: '' },
    6: { amount: 6000, paid: 0, dueDate: 'D-400', contract: 'verbal', counterparty: 'unknown', evidence: 'none', clarity: 'no', rate: '' }
  };

  function applyPreset(p) {
    var input = {
      amount: p.amount,
      paid: p.paid,
      dueDate: p.dueDate.indexOf('D-') === 0 ? dueDaysAgo(parseInt(p.dueDate.slice(2), 10)) : p.dueDate,
      contract: p.contract,
      counterparty: p.counterparty,
      evidence: p.evidence,
      clarity: p.clarity,
      rate: p.rate
    };
    fillDiagnosisForm(input);
    runDiagnosis();
  }

  function readDocForm() {
    var d = readDiagnosisForm();
    var r = lastResult || diagnose(d);
    return {
      creditorName: $('creditorName').value.trim(),
      creditorContact: $('creditorContact').value.trim(),
      creditorAddress: $('creditorAddress').value.trim(),
      debtorName: $('debtorName').value.trim(),
      debtorAddress: $('debtorAddress').value.trim(),
      projectName: $('projectName').value.trim(),
      contractDate: $('contractDate').value,
      deliveryDate: $('deliveryDate').value,
      amount: parseMoney($('docAmount').value),
      paid: parseMoney($('docPaid').value),
      dueDate: $('docDueDate').value,
      bankAccount: $('bankAccount').value.trim(),
      letterDate: new Date(),
      principal: Math.max(0, parseMoney($('docAmount').value) - parseMoney($('docPaid').value)),
      rate: Math.max(0, Math.min(30, parseFloat(d.rate) || 0)) / 100, /* percent typed in the form -> decimal, same as diagnose() */
      interest: 0,
      claim: 0
    };
  }

  function genPreview() {
    var d = readDocForm();
    var due = toDate(d.dueDate);
    var delayDays = due ? Math.max(0, daysBetween(due, new Date())) : 0;
    d.interest = interest(d.principal, d.rate, delayDays);
    d.claim = Math.round((d.principal + d.interest) * 100) / 100;
    var full = buildLetter(d);
    var masked = maskLetter(full, [d.creditorName, d.creditorAddress, d.creditorContact, d.debtorName, d.debtorAddress, d.bankAccount]);
    $('docPreview').textContent = masked;
    $('docLock').hidden = false;
    $('docState').textContent = 'Preview ready — names masked';
    $('docMeta').textContent = 'Free preview with names, addresses and payment details masked. Copy, download and print are included in the Demand Letter Pack ($' + CONFIG.PRICE_USD + ').';
  }

  function fillDocFromDiagnosis() {
    var d = readDiagnosisForm();
    $('docAmount').value = d.amount;
    $('docPaid').value = d.paid;
    $('docDueDate').value = d.dueDate;
  }

  function orderContext() {
    if (!lastResult) return null;
    return {
      amount: lastResult.amount, paid: lastResult.paid, principal: lastResult.principal,
      dueDate: lastResult.dueDate, delayDays: lastResult.delayDays,
      contract: lastResult.contract.label, evidence: lastResult.evidence.label,
      counterparty: lastResult.counterparty.label, score: lastResult.score
    };
  }

  function init() {
    if (typeof document === 'undefined') return;

    /* Price is a single constant — stamp it everywhere */
    Array.prototype.forEach.call(document.querySelectorAll('[data-price]'), function (el) {
      el.textContent = '$' + CONFIG.PRICE_USD;
    });

    var form = $('diagnoseForm');
    if (form) {
      form.addEventListener('submit', function (e) { e.preventDefault(); runDiagnosis(); });
      $('resetForm').addEventListener('click', function () {
        form.reset();
        $('result').hidden = true;
        lastResult = null; lastInput = null;
      });
    }

    Array.prototype.forEach.call(document.querySelectorAll('[data-sample]'), function (btn) {
      btn.addEventListener('click', function () { applyPreset(SAMPLES[btn.getAttribute('data-sample')]); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-case]'), function (btn) {
      btn.addEventListener('click', function () {
        applyPreset(PRESETS[btn.getAttribute('data-case')]);
      });
    });

    var docForm = $('docForm');
    if (docForm) {
      docForm.addEventListener('submit', function (e) { e.preventDefault(); genPreview(); });
      $('fillFromDiagnosis').addEventListener('click', fillDocFromDiagnosis);
    }

    ['ctaPack', 'ctaPackTop', 'buyPack', 'buyPack2', 'buyPack3', 'unlockDemo', 'docPackBtn', 'ctaPackExample'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('click', function () { orderPack(orderContext()); });
    });

    var shareBtn = $('shareResult');
    if (shareBtn) {
      shareBtn.addEventListener('click', function () {
        var input = lastInput || readDiagnosisForm();
        var url = location.origin + location.pathname + '#' + encodeInput(input);
        var done = function () { shareBtn.textContent = 'Link copied'; setTimeout(function () { shareBtn.textContent = 'Copy result link'; }, 2000); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(done, function () { prompt('Copy this link:', url); });
        } else { prompt('Copy this link:', url); }
      });
    }

    /* Copy the order email — fallback when the mail app does not open */
    var copyEmailBtn = $('copyEmail');
    if (copyEmailBtn) {
      copyEmailBtn.addEventListener('click', function () {
        var done = function () { copyEmailBtn.textContent = 'Email copied'; setTimeout(function () { copyEmailBtn.textContent = 'Copy email address'; }, 2000); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(CONFIG.CONTACT_EMAIL).then(done, function () { prompt('Copy this email address:', CONFIG.CONTACT_EMAIL); });
        } else { prompt('Copy this email address:', CONFIG.CONTACT_EMAIL); }
      });
    }

    /* Auto-run from a shared link */
    var shared = decodeInput(location.hash);
    if (shared) {
      fillDiagnosisForm(shared);
      runDiagnosis();
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  var api = {
    CONFIG: CONFIG,
    diagnose: diagnose,
    timeline: timeline,
    buildLetter: buildLetter,
    maskLetter: maskLetter,
    interest: interest,
    parseMoney: parseMoney,
    fmtUSD: fmtUSD,
    encodeInput: encodeInput,
    decodeInput: decodeInput,
    orderMailto: orderMailto,
    daysBetween: daysBetween,
    toDate: toDate
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.UnpaidGuardEN = api;
})(typeof window !== 'undefined' ? window : globalThis);
