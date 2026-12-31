/* Hares incident desk: a small single-page app over the JSON API. */
(function () {
  const { t, num, pct, dateTime, date, duration, setLang, getLang } = window.HaresI18n;

  const state = {
    user: null,
    services: [],
    users: [],
    demo: null,
    route: null
  };

  const root = document.getElementById('root');
  const toastRoot = document.getElementById('toasts');
  const modalRoot = document.getElementById('modal-root');

  // ---------- helpers ----------
  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function attr(value) {
    return esc(value);
  }

  function sevPill(severity) {
    const key = String(severity || '').toLowerCase();
    return `<span class="pill ${key}">${esc(severity)} · ${esc(t(`severity.${severity}`))}</span>`;
  }

  function statusPill(status) {
    return `<span class="pill status ${attr(status)}">${esc(t(`status.${status}`))}</span>`;
  }

  function slaChip(incident) {
    const sla = incident.sla || {};
    if (sla.ackBreached) return `<span class="pill sla late">${esc(t('inc.sla_ack_late', { value: duration(sla.ackOverdueMinutes) }))}</span>`;
    if (sla.resolveBreached) return `<span class="pill sla late">${esc(t('inc.sla_resolve_late', { value: duration(sla.resolveOverdueMinutes) }))}</span>`;
    if (sla.ackRemainingMinutes !== null && sla.ackRemainingMinutes !== undefined) {
      return `<span class="pill sla ok">${esc(t('inc.sla_ack_left', { value: duration(Math.max(0, sla.ackRemainingMinutes)) }))}</span>`;
    }
    if (sla.resolveRemainingMinutes !== null && sla.resolveRemainingMinutes !== undefined) {
      return `<span class="pill sla ok">${esc(t('inc.sla_resolve_left', { value: duration(Math.max(0, sla.resolveRemainingMinutes)) }))}</span>`;
    }
    return `<span class="pill sla met">${esc(t('inc.sla_met'))}</span>`;
  }

  function toast(message, bad) {
    const node = document.createElement('div');
    node.className = `toast${bad ? ' bad' : ''}`;
    node.textContent = message;
    toastRoot.appendChild(node);
    setTimeout(() => node.remove(), 4200);
  }

  class ApiError extends Error {
    constructor(status, body) {
      super(body?.error?.message || 'Request failed');
      this.status = status;
      this.code = body?.error?.code;
      this.body = body;
    }
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      method: options.method || 'GET',
      headers: options.body ? { 'content-type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      credentials: 'same-origin'
    });
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch (_) { body = null; }
    if (!response.ok) {
      if (response.status === 401 && !path.includes('/auth/')) {
        state.user = null;
        navigate('/login');
      }
      throw new ApiError(response.status, body);
    }
    return body;
  }

  function errorText(error) {
    if (!error) return t('common.error');
    const mapped = window.HaresI18n.API_CODES[error.code];
    if (mapped) return t(mapped);
    return error.message || t('common.error');
  }

  function can(action) {
    const role = state.user?.role;
    if (!role) return false;
    const matrix = {
      'incident.create': ['admin', 'responder'],
      'incident.ack': ['admin', 'responder'],
      'incident.assign': ['admin', 'responder'],
      'incident.status': ['admin', 'responder'],
      'incident.close': ['admin'],
      'incident.severity': ['admin'],
      'incident.comment': ['admin', 'responder'],
      'incident.escalate': ['admin', 'responder'],
      'postmortem.write': ['admin', 'responder'],
      'postmortem.publish': ['admin'],
      'action.write': ['admin', 'responder'],
      'oncall.page': ['admin', 'responder'],
      'audit.read': ['admin']
    };
    return (matrix[action] || []).includes(role);
  }

  // ---------- shell ----------
  function header(active) {
    const links = [
      ['/dashboard', 'nav.dashboard'],
      ['/incidents', 'nav.incidents'],
      ['/oncall', 'nav.oncall'],
      ['/status', 'nav.status'],
      ['/docs', 'nav.docs']
    ];
    if (can('audit.read')) links.splice(3, 0, ['/audit', 'nav.audit']);
    const lang = getLang();
    return `
      <header class="app-header">
        <div class="inner">
          <a class="brand" href="/dashboard" data-link>
            <span class="mark">ح</span>
            <span>
              <span class="name">${esc(t('app.name'))}</span>
              <span class="sub">${esc(t('app.subtitle'))}</span>
            </span>
          </a>
          <nav class="nav">
            ${links.map(([href, key]) => `<a href="${href}" data-link class="${active === href ? 'active' : ''}">${esc(t(key))}</a>`).join('')}
          </nav>
          <div class="header-right">
            <div class="lang-switch" role="group" aria-label="Language">
              <button type="button" data-lang="en" aria-pressed="${lang === 'en'}">EN</button>
              <button type="button" data-lang="ar" aria-pressed="${lang === 'ar'}">ع</button>
            </div>
            ${state.user ? `
              <div class="who">
                <strong>${esc(state.user.name)}</strong>
                ${esc(t(`role.${state.user.role}`))} · ${esc(state.user.team)}
              </div>
              <button class="btn small" type="button" data-action="signout">${esc(t('nav.signout'))}</button>
            ` : `<a class="btn small" href="/login" data-link>${esc(t('nav.signin'))}</a>`}
          </div>
        </div>
      </header>`;
  }

  function footer() {
    return `
      <div class="site-foot">
        <span>${esc(t('footer.built', { version: '1.0.0', tests: num(52) }))}</span>
        <span><a href="/status" data-link>${esc(t('footer.health'))}</a> · <a href="/docs" data-link>API</a></span>
      </div>`;
  }

  function shell(active, body) {
    root.innerHTML = `${header(active)}<main>${body}</main>${footer()}`;
    bindChrome();
  }

  function bindChrome() {
    root.querySelectorAll('[data-lang]').forEach((button) => {
      button.addEventListener('click', () => {
        setLang(button.dataset.lang);
        render(state.route);
      });
    });
    const signout = root.querySelector('[data-action="signout"]');
    if (signout) {
      signout.addEventListener('click', async () => {
        await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
        state.user = null;
        navigate('/login');
      });
    }
  }

  function loading() {
    root.innerHTML = `<div class="loading-block"><span class="spinner"></span></div>`;
  }

  // ---------- router ----------
  function navigate(path, replace) {
    if (replace) history.replaceState({}, '', path);
    else history.pushState({}, '', path);
    render(path);
  }

  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[data-link]');
    if (!link) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || link.target === '_blank') return;
    const href = link.getAttribute('href');
    if (!href || href.startsWith('http')) return;
    event.preventDefault();
    navigate(href);
  });

  window.addEventListener('popstate', () => render(location.pathname));

  async function render(path) {
    state.route = path;
    const route = path.replace(/\/+$/, '') || '/';
    const publicRoutes = ['/login', '/report', '/status', '/docs'];

    if (!state.user && !publicRoutes.includes(route) && !route.startsWith('/incidents/')) {
      return navigate('/login', true);
    }
    if (state.user && route === '/login') return navigate('/dashboard', true);

    try {
      if (route === '/login') return await viewLogin();
      if (route === '/report') return await viewReport();
      if (route === '/status') return await viewStatus();
      if (route === '/docs') return await viewDocs();
      if (route === '/dashboard' || route === '/') return await viewDashboard();
      if (route === '/incidents') return await viewIncidents();
      const detail = route.match(/^\/incidents\/([^/]+)$/);
      if (detail) return await viewIncidentDetail(decodeURIComponent(detail[1]));
      if (route === '/oncall') return await viewOncall();
      if (route === '/audit') return await viewAudit();
      root.innerHTML = `${header('')}<main><div class="card"><div class="card-body"><h1>404</h1><p class="muted">${esc(route)}</p></div></div></main>`;
    } catch (error) {
      if (error.status === 401) return;
      root.innerHTML = `${header('')}<main>
        <div class="card"><div class="card-body">
          <h2>${esc(t('common.error'))}</h2>
          <p class="muted">${esc(errorText(error))}</p>
          <button class="btn" type="button" onclick="location.reload()">${esc(t('common.retry'))}</button>
        </div></div></main>`;
    }
  }

  // ---------- login ----------
  async function viewLogin() {
    const demo = await api('/api/auth/demo-accounts').catch(() => ({ accounts: [], password: '' }));
    state.demo = demo;
    const lang = getLang();
    root.innerHTML = `
      <div class="login-wrap">
        <aside class="login-side">
          <div>
            <div class="brand" style="margin-bottom:26px">
              <span class="mark">ح</span>
              <span><span class="name">${esc(t('app.name'))}</span><span class="sub">${esc(t('app.subtitle'))}</span></span>
            </div>
            <h1>${esc(t('login.subtitle'))}</h1>
            <ul>
              <li>${esc(t('report.intro'))}</li>
              <li>SLA · SEV1 → ${esc(duration(15))} / ${esc(duration(240))}</li>
              <li>${esc(t('audit.subtitle'))}</li>
            </ul>
          </div>
          <p class="small" style="color:#9fc4c0">${esc(t('footer.built', { version: '1.0.0', tests: num(52) }))}</p>
        </aside>
        <div class="login-main">
          <div class="login-card">
            <div class="card">
              <div class="card-body">
                <div class="spread" style="margin-bottom:14px">
                  <h1 style="font-size:1.2rem">${esc(t('login.title'))}</h1>
                  <div class="lang-switch" role="group" aria-label="Language">
                    <button type="button" data-lang="en" aria-pressed="${lang === 'en'}">EN</button>
                    <button type="button" data-lang="ar" aria-pressed="${lang === 'ar'}">ع</button>
                  </div>
                </div>
                <form id="login-form">
                  <div class="field">
                    <label for="email">${esc(t('login.email'))}</label>
                    <input id="email" name="email" type="email" autocomplete="username" required value="${attr(demo.accounts?.[0]?.email || '')}">
                  </div>
                  <div class="field">
                    <label for="password">${esc(t('login.password'))}</label>
                    <input id="password" name="password" type="password" autocomplete="current-password" required value="${attr(demo.password || '')}">
                  </div>
                  <button class="btn primary block" type="submit">${esc(t('login.submit'))}</button>
                </form>
                <p class="small muted" style="margin-top:14px">
                  <a href="/report" data-link>${esc(t('login.report_link'))}</a>
                </p>
              </div>
            </div>
            <div class="card" style="margin-top:14px">
              <div class="card-body">
                <h2 style="font-size:.95rem">${esc(t('login.demo_title'))}</h2>
                <p class="small muted">${esc(t('login.demo_hint', { password: demo.password || '' }))}</p>
                <div class="demo-list">
                  ${(demo.accounts || []).map((account) => `
                    <div class="demo-row">
                      <span class="who-line">
                        <span class="pill role">${esc(t(`role.${account.role}`))}</span>
                        <span>
                          <strong>${esc(account.name)}</strong>
                          <span class="email">${esc(account.email)}</span>
                        </span>
                      </span>
                      <button class="btn small" type="button" data-use="${attr(account.email)}">${esc(t('login.use'))}</button>
                    </div>`).join('')}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>`;

    root.querySelectorAll('[data-lang]').forEach((button) => {
      button.addEventListener('click', () => { setLang(button.dataset.lang); render('/login'); });
    });
    root.querySelectorAll('[data-use]').forEach((button) => {
      button.addEventListener('click', () => {
        root.querySelector('#email').value = button.dataset.use;
        root.querySelector('#password').value = demo.password || '';
        root.querySelector('#password').focus();
      });
    });
    root.querySelector('#login-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const email = root.querySelector('#email').value.trim();
      const password = root.querySelector('#password').value;
      const submit = event.target.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        const result = await api('/api/auth/login', { method: 'POST', body: { email, password } });
        state.user = result.user;
        await boot();
        navigate('/dashboard');
      } catch (error) {
        toast(errorText(error), true);
        submit.disabled = false;
      }
    });
  }

  // ---------- dashboard ----------
  function trendChart(trend) {
    const width = 640;
    const height = 150;
    const pad = { top: 10, right: 6, bottom: 20, left: 6 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const max = Math.max(1, ...trend.map((day) => Math.max(day.opened, day.resolved, day.breached)));
    const slot = innerW / trend.length;
    const barW = Math.max(2, slot / 4.2);
    const bars = trend.map((day, index) => {
      const x = pad.left + index * slot + slot / 2;
      const mk = (value, offset, cls) => {
        const h = Math.round((value / max) * innerH);
        return `<rect class="${cls}" x="${(x + offset).toFixed(1)}" y="${(pad.top + innerH - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, h)}" rx="2"></rect>`;
      };
      return `${mk(day.opened, -barW - 1.5, 'opened')}${mk(day.resolved, 0, 'resolved')}${mk(day.breached, barW + 1.5, 'breached')}`;
    }).join('');
    const labels = trend.map((day, index) => {
      if (index % 2 !== 0 && index !== trend.length - 1) return '';
      const x = pad.left + index * slot + slot / 2;
      return `<text x="${x.toFixed(1)}" y="${height - 5}" text-anchor="middle">${esc(date(day.day))}</text>`;
    }).join('');
    return `<svg class="chart" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${attr(t('dash.trend'))}">
      <g fill="var(--brand)">${bars}</g>${labels}
    </svg>`;
  }

  function severityBars(bySeverity) {
    const order = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];
    // Bars scale to the largest severity, not to the total, so a single SEV1 is
    // still visible next to ten SEV3s.
    const peak = Math.max(1, ...order.map((severity) => bySeverity[severity] || 0));
    return `<div class="sev-bars">${order.map((severity) => {
      const count = bySeverity[severity] || 0;
      const width = count ? Math.max(6, Math.round((count / peak) * 100)) : 0;
      const color = { SEV1: 'var(--sev1)', SEV2: 'var(--sev2)', SEV3: 'var(--sev3)', SEV4: 'var(--sev4)' }[severity];
      return `<div class="row-item">
        <span>${sevPill(severity)}</span>
        <span class="track"><span class="fill" style="width:${width}%;background:${color}"></span></span>
        <span class="count">${esc(num(count))}</span>
      </div>`;
    }).join('')}</div>`;
  }

  async function viewDashboard() {
    shell('/dashboard', `<div class="loading-block"><span class="spinner"></span></div>`);
    const [dashboard, overdue] = await Promise.all([
      api('/api/dashboard'),
      api('/api/incidents?overdue=1&limit=5').catch(() => ({ items: [] }))
    ]);
    const totals = dashboard.totals;
    const metrics = dashboard.metrics;

    const kpi = (label, value, hint, tone) => `
      <div class="card kpi ${tone || ''}">
        <div class="label">${esc(label)}</div>
        <div class="value">${value}</div>
        ${hint ? `<div class="hint">${hint}</div>` : ''}
      </div>`;

    shell('/dashboard', `
      <div class="page-head">
        <div>
          <h1>${esc(t('dash.title'))}</h1>
          <p>${esc(t('dash.subtitle'))}</p>
        </div>
        <div class="row">
          <a class="btn" href="/report" data-link>${esc(t('nav.report'))}</a>
          <a class="btn primary" href="/incidents?new=1" data-link>${esc(t('inc.new'))}</a>
        </div>
      </div>

      <div class="grid cols-4" style="margin-bottom:16px">
        ${kpi(t('dash.kpi.open'), esc(num(totals.open)), `${esc(t('status.open', { count: num(totals.open) }))}`, '')}
        ${kpi(t('dash.kpi.high'), esc(num((totals.by_severity.SEV1 || 0) + (totals.by_severity.SEV2 || 0))), esc(t('dash.last30')), '')}
        ${kpi(t('dash.kpi.ack_overdue'), esc(num(totals.ack_overdue)), esc(t('dash.overdue_hint')), totals.ack_overdue ? 'alert' : 'good')}
        ${kpi(t('dash.kpi.resolve_overdue'), esc(num(totals.resolve_overdue)), esc(t('dash.overdue_hint')), totals.resolve_overdue ? 'alert' : 'good')}
      </div>

      <div class="grid cols-4" style="margin-bottom:16px">
        ${kpi(t('dash.kpi.mtta'), esc(duration(metrics.p50_ack_minutes)), `p90 ${esc(duration(metrics.p90_ack_minutes))}`, '')}
        ${kpi(t('dash.kpi.mttr'), esc(duration(metrics.p50_resolve_minutes)), `${esc(num(metrics.resolved))} / ${esc(num(metrics.total))}`, '')}
        ${kpi(t('dash.kpi.ack_compliance'), esc(pct(metrics.ack_compliance)), `${esc(num(metrics.acked))} ${esc(t('status.ok')).toLowerCase()}`, Number(metrics.ack_compliance) >= 85 ? 'good' : 'alert')}
        ${kpi(t('dash.kpi.actions_open'), esc(num(totals.action_items_open)), `${esc(num(totals.action_items_overdue))} ${esc(t('dash.kpi.resolve_overdue')).toLowerCase()}`, totals.action_items_overdue ? 'alert' : '')}
      </div>

      <div class="grid sidebar" style="margin-bottom:16px">
        <div class="card">
          <div class="card-head">
            <h2>${esc(t('dash.trend'))}</h2>
            <span class="small muted">${esc(t('dash.trend_hint'))}</span>
          </div>
          <div class="card-body">
            ${trendChart(dashboard.trend)}
            <div class="legend">
              <span class="opened">${esc(t('dash.legend_opened'))}</span>
              <span class="resolved">${esc(t('dash.legend_resolved'))}</span>
              <span class="breached">${esc(t('dash.legend_breached'))}</span>
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>${esc(t('dash.severity_split'))}</h2></div>
          <div class="card-body">${severityBars(totals.by_severity)}</div>
        </div>
      </div>

      <div class="grid sidebar">
        <div class="stack">
          <div class="card">
            <div class="card-head">
              <h2>${esc(t('dash.overdue'))}</h2>
              <a class="small" href="/incidents?overdue=1" data-link>${esc(t('dash.view_all'))}</a>
            </div>
            <div class="card-body flush">
              ${(overdue.items || []).length ? `
                <div class="table-wrap"><table class="data">
                  <thead><tr>
                    <th>${esc(t('inc.col_ref'))}</th>
                    <th>${esc(t('inc.col_title'))}</th>
                    <th>${esc(t('inc.col_status'))}</th>
                    <th>${esc(t('inc.col_sla'))}</th>
                  </tr></thead>
                  <tbody>
                    ${overdue.items.map((incident) => `
                      <tr>
                        <td class="ref">${esc(incident.ref)}</td>
                        <td class="title-cell">
                          <a href="/incidents/${encodeURIComponent(incident.ref)}" data-link>${esc(incident.title)}</a>
                          <div class="sub">${sevPill(incident.severity)} · ${esc(incident.service.name)}</div>
                        </td>
                        <td>${statusPill(incident.status)}</td>
                        <td>${slaChip(incident)}</td>
                      </tr>`).join('')}
                  </tbody>
                </table></div>` : `<div class="empty">${esc(t('dash.no_overdue'))}</div>`}
            </div>
          </div>

          <div class="card">
            <div class="card-head"><h2>${esc(t('dash.recent'))}</h2></div>
            <div class="card-body">
              <ul class="feed">
                ${dashboard.recent_events.map((event) => `
                  <li>
                    <div class="row" style="gap:6px">
                      ${sevPill(event.incident.severity)}
                      <a href="/incidents/${encodeURIComponent(event.incident.ref)}" data-link>${esc(event.incident.ref)}</a>
                      <span class="when">${esc(dateTime(event.at))}</span>
                    </div>
                    <div>${esc(event.body || '')}</div>
                    <div class="when">${esc(event.actor)} · ${esc(t(`status.${event.kind}`) === `status.${event.kind}` ? event.kind.replace(/_/g, ' ') : t(`status.${event.kind}`))}</div>
                  </li>`).join('')}
              </ul>
            </div>
          </div>
        </div>

        <div class="stack">
          <div class="card">
            <div class="card-head">
              <h2>${esc(t('dash.oncall_now'))}</h2>
              <a class="small" href="/oncall" data-link>${esc(t('dash.view_all'))}</a>
            </div>
            <div class="card-body">
              ${dashboard.oncall.map((team) => `
                <div class="oncall-card">
                  <span class="avatar">${esc((team.primary?.name || '?').slice(0, 2).toUpperCase())}</span>
                  <div style="min-width:0">
                    <strong>${esc(team.primary?.name || t('common.na'))}</strong>
                    <div class="small muted">${esc(team.team)} · ${esc(t('oncall.until', { time: dateTime(team.primary?.until) }))}</div>
                  </div>
                </div>`).join('')}
            </div>
          </div>

          <div class="card">
            <div class="card-head"><h2>${esc(t('dash.alerts'))}</h2></div>
            <div class="card-body">
              <ul class="feed">
                ${dashboard.alerts.map((alert) => `
                  <li>
                    <div class="row" style="gap:6px">
                      <span class="pill role">${esc(alert.kind.replace(/_/g, ' '))}</span>
                      <span class="when">${esc(dateTime(alert.at))}</span>
                    </div>
                    <div>${esc(alert.message)}</div>
                  </li>`).join('') || `<li class="muted">${esc(t('common.none'))}</li>`}
              </ul>
            </div>
          </div>

          <div class="card">
            <div class="card-head"><h2>${esc(t('dash.services'))}</h2></div>
            <div class="card-body flush">
              <div class="table-wrap"><table class="data">
                <tbody>
                  ${dashboard.services.map((service) => `
                    <tr>
                      <td>${esc(service.name)}<div class="sub">${esc(service.tier)}</div></td>
                      <td class="num">${esc(num(service.open_incidents))}</td>
                    </tr>`).join('')}
                </tbody>
              </table></div>
            </div>
          </div>
        </div>
      </div>
    `);
  }

  // ---------- incident list ----------
  async function viewIncidents() {
    const params = new URLSearchParams(location.search);
    const query = {
      status: params.get('status') || '',
      severity: params.get('severity') || '',
      service: params.get('service') || '',
      q: params.get('q') || '',
      open: params.get('open') || '',
      overdue: params.get('overdue') || '',
      offset: Number(params.get('offset') || 0)
    };
    shell('/incidents', `<div class="loading-block"><span class="spinner"></span></div>`);

    if (!state.services.length) {
      state.services = (await api('/api/services')).services;
    }

    const search = new URLSearchParams();
    if (query.status) search.set('status', query.status);
    if (query.severity) search.set('severity', query.severity);
    if (query.service) search.set('service', query.service);
    if (query.q) search.set('q', query.q);
    if (query.open) search.set('open', '1');
    if (query.overdue) search.set('overdue', '1');
    search.set('limit', '25');
    search.set('offset', String(query.offset));

    const data = await api(`/api/incidents?${search.toString()}`);
    const statuses = ['new', 'acknowledged', 'mitigated', 'resolved', 'closed'];
    const severities = ['SEV1', 'SEV2', 'SEV3', 'SEV4'];

    shell('/incidents', `
      <div class="page-head">
        <div>
          <h1>${esc(t('inc.title'))}</h1>
          <p>${esc(t('inc.subtitle'))}</p>
        </div>
        <div class="row">
          <span class="small muted">${esc(t('common.showing', { shown: num(data.items.length), total: num(data.total) }))}</span>
          ${can('incident.create') ? `<a class="btn primary" href="/incidents?new=1" data-link>${esc(t('inc.new'))}</a>` : ''}
        </div>
      </div>

      <div class="card" style="margin-bottom:14px">
        <div class="card-body">
          <form id="filters" class="row" style="gap:10px;align-items:flex-end">
            <div class="field" style="margin:0;min-width:180px;flex:1">
              <label for="q">${esc(t('common.search'))}</label>
              <input id="q" name="q" type="text" value="${attr(query.q)}" placeholder="${attr(t('inc.filter_search'))}">
            </div>
            <div class="field" style="margin:0;min-width:130px">
              <label for="status">${esc(t('inc.filter_status'))}</label>
              <select id="status" name="status">
                <option value="">${esc(t('common.all'))}</option>
                ${statuses.map((status) => `<option value="${status}" ${query.status === status ? 'selected' : ''}>${esc(t(`status.${status}`))}</option>`).join('')}
              </select>
            </div>
            <div class="field" style="margin:0;min-width:130px">
              <label for="severity">${esc(t('inc.filter_severity'))}</label>
              <select id="severity" name="severity">
                <option value="">${esc(t('common.all'))}</option>
                ${severities.map((severity) => `<option value="${severity}" ${query.severity === severity ? 'selected' : ''}>${esc(severity)} · ${esc(t(`severity.${severity}`))}</option>`).join('')}
              </select>
            </div>
            <div class="field" style="margin:0;min-width:150px">
              <label for="service">${esc(t('inc.filter_service'))}</label>
              <select id="service" name="service">
                <option value="">${esc(t('common.all'))}</option>
                ${state.services.map((service) => `<option value="${attr(service.slug)}" ${query.service === service.slug ? 'selected' : ''}>${esc(service.name)}</option>`).join('')}
              </select>
            </div>
            <label class="choice" style="width:auto"><input type="checkbox" name="overdue" ${query.overdue ? 'checked' : ''}> ${esc(t('inc.filter_overdue'))}</label>
            <button class="btn" type="submit">${esc(t('common.search'))}</button>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-body flush">
          ${data.items.length ? `
          <div class="table-wrap"><table class="data">
            <thead><tr>
              <th>${esc(t('inc.col_ref'))}</th>
              <th>${esc(t('inc.col_title'))}</th>
              <th>${esc(t('inc.col_service'))}</th>
              <th>${esc(t('inc.col_assignee'))}</th>
              <th>${esc(t('inc.col_status'))}</th>
              <th>${esc(t('inc.col_sla'))}</th>
              <th>${esc(t('inc.col_detected'))}</th>
            </tr></thead>
            <tbody>
              ${data.items.map((incident) => `
                <tr>
                  <td class="ref">${esc(incident.ref)}</td>
                  <td class="title-cell">
                    <a href="/incidents/${encodeURIComponent(incident.ref)}" data-link>${esc(incident.title)}</a>
                    <div class="sub">${sevPill(incident.severity)} <span class="muted">${esc(t(`category.${incident.category}`))}</span></div>
                  </td>
                  <td>${esc(incident.service.name)}</td>
                  <td>${incident.assignee ? esc(incident.assignee.name) : `<span class="muted">${esc(t('inc.unassigned'))}</span>`}</td>
                  <td>${statusPill(incident.status)}</td>
                  <td>${slaChip(incident)}</td>
                  <td class="small muted">${esc(dateTime(incident.detected_at))}</td>
                </tr>`).join('')}
            </tbody>
          </table></div>` : `<div class="empty">${esc(t('inc.empty'))}</div>`}
        </div>
        <div class="card-foot spread">
          <span class="small muted">${esc(t('common.showing', { shown: num(data.items.length), total: num(data.total) }))}</span>
          <div class="row">
            <button class="btn small" type="button" id="prev" ${query.offset <= 0 ? 'disabled' : ''}>${esc(t('common.prev'))}</button>
            <button class="btn small" type="button" id="next" ${query.offset + data.items.length >= data.total ? 'disabled' : ''}>${esc(t('common.next'))}</button>
          </div>
        </div>
      </div>
    `);

    root.querySelector('#filters').addEventListener('submit', (event) => {
      event.preventDefault();
      const form = new FormData(event.target);
      const next = new URLSearchParams();
      for (const key of ['q', 'status', 'severity', 'service']) {
        const value = String(form.get(key) || '').trim();
        if (value) next.set(key, value);
      }
      if (form.get('overdue')) next.set('overdue', '1');
      navigate(`/incidents${next.toString() ? `?${next.toString()}` : ''}`);
    });
    root.querySelector('#prev').addEventListener('click', () => {
      const next = new URLSearchParams(location.search);
      next.set('offset', String(Math.max(0, query.offset - 25)));
      navigate(`/incidents?${next.toString()}`);
    });
    root.querySelector('#next').addEventListener('click', () => {
      const next = new URLSearchParams(location.search);
      next.set('offset', String(query.offset + 25));
      navigate(`/incidents?${next.toString()}`);
    });

    if (params.get('new') === '1' && can('incident.create')) openNewIncidentModal();
  }

  // ---------- modal ----------
  function openModal({ title, body, footer }) {
    modalRoot.innerHTML = `
      <div class="modal-backdrop" data-close-backdrop>
        <div class="modal" role="dialog" aria-modal="true" aria-label="${attr(title)}">
          <div class="modal-head">
            <h2>${esc(title)}</h2>
            <button class="btn ghost small" type="button" data-close>${esc(t('common.close'))}</button>
          </div>
          <div class="modal-body">${body}</div>
          <div class="modal-foot">${footer || ''}</div>
        </div>
      </div>`;
    const close = () => { modalRoot.innerHTML = ''; };
    modalRoot.querySelector('[data-close]').addEventListener('click', close);
    modalRoot.querySelector('[data-close-backdrop]').addEventListener('click', (event) => {
      if (event.target === event.currentTarget) close();
    });
    document.addEventListener('keydown', function onKey(event) {
      if (event.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); }
    });
    return { close, root: modalRoot };
  }

  function openNewIncidentModal() {
    const modal = openModal({
      title: t('inc.new'),
      body: `
        <form id="new-incident">
          <div class="field">
            <label for="ni-title">${esc(t('report.title_field'))}</label>
            <input id="ni-title" name="title" required minlength="6" maxlength="200">
          </div>
          <div class="field">
            <label for="ni-desc">${esc(t('report.description'))}</label>
            <textarea id="ni-desc" name="description" required minlength="10" maxlength="5000"></textarea>
          </div>
          <div class="form-row">
            <div class="field">
              <label for="ni-service">${esc(t('report.service'))}</label>
              <select id="ni-service" name="service">${state.services.map((service) => `<option value="${attr(service.slug)}">${esc(service.name)}</option>`).join('')}</select>
            </div>
            <div class="field">
              <label for="ni-category">${esc(t('report.category'))}</label>
              <select id="ni-category" name="category">
                ${['phishing', 'credential_compromise', 'data_exposure', 'malware', 'unauthorized_access', 'denial_of_service', 'misconfiguration', 'lost_device', 'insider_threat', 'other']
                  .map((category) => `<option value="${category}">${esc(t(`category.${category}`))}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="field">
            <label for="ni-impact">${esc(t('report.impact'))}</label>
            <select id="ni-impact" name="impact">
              ${['all_customers', 'many_customers', 'some_customers', 'internal_only'].map((impact) => `<option value="${impact}">${esc(t(`impact.${impact}`))}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="ni-risk">${esc(t('report.data_risk'))}</label>
            <select id="ni-risk" name="data_risk">
              ${['no_data_risk', 'suspected_exposure', 'confirmed_exposure'].map((risk) => `<option value="${risk}">${esc(t(`data_risk.${risk}`))}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="ni-reporter">${esc(t('report.reporter'))}</label>
            <input id="ni-reporter" name="reporter_name" required value="${attr(state.user?.name || '')}">
          </div>
          <p class="small muted">${esc(t('report.triage_note'))}</p>
        </form>`,
      footer: `<button class="btn" type="button" data-close>${esc(t('common.cancel'))}</button>
               <button class="btn primary" type="button" id="ni-save">${esc(t('common.save'))}</button>`
    });
    modal.root.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', modal.close));
    modal.root.querySelector('#ni-save').addEventListener('click', async () => {
      const form = modal.root.querySelector('#new-incident');
      if (!form.reportValidity()) return;
      const data = Object.fromEntries(new FormData(form).entries());
      try {
        const result = await api('/api/incidents', { method: 'POST', body: data });
        modal.close();
        toast(t('toast.saved'));
        navigate(`/incidents/${encodeURIComponent(result.incident.ref)}`);
      } catch (error) {
        toast(errorText(error), true);
      }
    });
  }

  // ---------- incident detail ----------
  async function viewIncidentDetail(ref) {
    shell('/incidents', `<div class="loading-block"><span class="spinner"></span></div>`);
    const data = await api(`/api/incidents/${encodeURIComponent(ref)}`);
    const incident = data.incident;
    const sla = incident.sla;

    if (!state.users.length && (can('incident.assign') || can('action.write'))) {
      state.users = (await api('/api/users').catch(() => ({ users: [] }))).users;
    }

    const ackPct = sla.ackBreached ? 100 : Math.min(100, Math.max(4, Math.round(((sla.ack_minutes - Math.max(0, sla.ackRemainingMinutes ?? 0)) / sla.ack_minutes) * 100)));
    const resolvePct = sla.resolveBreached ? 100 : Math.min(100, Math.max(4, Math.round(((sla.resolve_minutes - Math.max(0, sla.resolveRemainingMinutes ?? 0)) / sla.resolve_minutes) * 100)));

    const respondPanel = can('incident.ack') || can('incident.comment') ? `
      <div class="card">
        <div class="card-head"><h2>${esc(t('detail.actions_panel'))}</h2></div>
        <div class="card-body stack">
          <div class="row">
            ${!incident.acked_at && can('incident.ack') ? `<button class="btn primary" type="button" id="ack">${esc(t('detail.ack_button'))}</button>` : ''}
            ${['acknowledged', 'mitigated', 'reopened'].includes(incident.status) && can('incident.status') ? `<button class="btn" type="button" id="resolve">${esc(t('detail.resolve_button'))}</button>` : ''}
            ${incident.status === 'resolved' && can('incident.close') ? `<button class="btn" type="button" id="close">${esc(t('detail.close_button'))}</button>` : ''}
            ${can('incident.escalate') ? `<button class="btn danger" type="button" id="escalate">${esc(t('detail.escalate_button'))}</button>` : ''}
          </div>
          ${can('incident.assign') ? `
          <div class="field" style="margin:0">
            <label for="assignee">${esc(t('detail.assignee'))}</label>
            <div class="row">
              <select id="assignee" style="flex:1">
                <option value="">${esc(t('inc.unassigned'))}</option>
                ${state.users.map((user) => `<option value="${attr(user.id)}" ${incident.assignee?.id === user.id ? 'selected' : ''}>${esc(user.name)} · ${esc(user.team)}</option>`).join('')}
              </select>
              <button class="btn" type="button" id="assign">${esc(t('detail.assign_button'))}</button>
            </div>
          </div>` : ''}
          ${can('incident.severity') ? `
          <div class="field" style="margin:0">
            <label for="severity">${esc(t('detail.severity_button'))}</label>
            <div class="row">
              <select id="severity" style="flex:1">
                ${['SEV1', 'SEV2', 'SEV3', 'SEV4'].map((severity) => `<option value="${severity}" ${incident.severity === severity ? 'selected' : ''}>${esc(severity)} · ${esc(t(`severity.${severity}`))}</option>`).join('')}
              </select>
              <button class="btn" type="button" id="set-severity">${esc(t('common.save'))}</button>
            </div>
          </div>` : ''}
          ${can('incident.comment') ? `
          <div class="field" style="margin:0">
            <label for="comment">${esc(t('detail.timeline'))}</label>
            <textarea id="comment" placeholder="${attr(t('detail.comment_placeholder'))}"></textarea>
            <button class="btn primary" type="button" id="add-comment" style="margin-top:8px">${esc(t('detail.comment_button'))}</button>
          </div>` : ''}
        </div>
      </div>` : '';

    const postmortem = data.postmortem;
    const postmortemPanel = `
      <div class="card">
        <div class="card-head">
          <h2>${esc(t('detail.postmortem'))}</h2>
          ${postmortem ? `<span class="pill ${postmortem.status === 'published' ? 'sla ok' : 'role'}">${esc(postmortem.status === 'published' ? t('detail.pm_published', { time: dateTime(postmortem.published_at) }) : t('detail.pm_save'))}</span>` : (incident.postmortem_required ? `<span class="pill sla late">${esc(t('detail.postmortem_required'))}</span>` : '')}
        </div>
        <div class="card-body">
          ${postmortem?.status === 'published' ? `
            <div class="stack">
              <div><h3>${esc(t('detail.pm_summary'))}</h3><p>${esc(postmortem.summary)}</p></div>
              <div><h3>${esc(t('detail.pm_impact'))}</h3><p>${esc(postmortem.impact)}</p></div>
              <div><h3>${esc(t('detail.pm_root'))}</h3><p>${esc(postmortem.root_cause)}</p></div>
              ${postmortem.detection ? `<div><h3>${esc(t('detail.pm_detection'))}</h3><p>${esc(postmortem.detection)}</p></div>` : ''}
              ${postmortem.response ? `<div><h3>${esc(t('detail.pm_response'))}</h3><p>${esc(postmortem.response)}</p></div>` : ''}
              ${postmortem.prevention ? `<div><h3>${esc(t('detail.pm_prevention'))}</h3><p>${esc(postmortem.prevention)}</p></div>` : ''}
              <p class="small muted">${esc(t('detail.pm_final'))}</p>
            </div>` : (can('postmortem.write') ? `
            <form id="postmortem-form" class="stack">
              <div class="field"><label>${esc(t('detail.pm_summary'))}</label><textarea name="summary" required minlength="10">${esc(postmortem?.summary || '')}</textarea></div>
              <div class="field"><label>${esc(t('detail.pm_impact'))}</label><textarea name="impact" required minlength="5">${esc(postmortem?.impact || '')}</textarea></div>
              <div class="field"><label>${esc(t('detail.pm_root'))}</label><textarea name="root_cause" required minlength="10">${esc(postmortem?.root_cause || '')}</textarea></div>
              <div class="field"><label>${esc(t('detail.pm_detection'))}</label><textarea name="detection">${esc(postmortem?.detection || '')}</textarea></div>
              <div class="field"><label>${esc(t('detail.pm_response'))}</label><textarea name="response">${esc(postmortem?.response || '')}</textarea></div>
              <div class="field"><label>${esc(t('detail.pm_prevention'))}</label><textarea name="prevention">${esc(postmortem?.prevention || '')}</textarea></div>
              <div class="row">
                <button class="btn" type="submit">${esc(t('detail.pm_save'))}</button>
                ${can('postmortem.publish') ? `<button class="btn primary" type="button" id="publish">${esc(t('detail.pm_publish'))}</button>` : ''}
              </div>
            </form>` : `<p class="muted">${esc(t('detail.postmortem_missing'))}</p>`)}
        </div>
      </div>`;

    shell('/incidents', `
      <div class="page-head">
        <div>
          <div class="row" style="margin-bottom:6px">
            <a class="small" href="/incidents" data-link>← ${esc(t('inc.title'))}</a>
            <span class="ref mono">${esc(incident.ref)}</span>
            ${sevPill(incident.severity)} ${statusPill(incident.status)}
          </div>
          <h1>${esc(incident.title)}</h1>
          <p>${esc(incident.service.name)} · ${esc(t(`category.${incident.category}`))} · ${esc(t('detail.detected'))} ${esc(dateTime(incident.detected_at))}</p>
        </div>
      </div>

      <div class="grid sidebar">
        <div class="stack">
          <div class="card">
            <div class="card-head"><h2>${esc(t('detail.overview'))}</h2></div>
            <div class="card-body">
              <p>${esc(incident.description)}</p>
              ${incident.impact_summary ? `<p class="muted small">${esc(incident.impact_summary)}</p>` : ''}
              <div class="grid cols-2" style="gap:10px;margin-top:12px">
                <div><div class="small muted">${esc(t('detail.reported_by'))}</div><div>${esc(incident.reporter.name)}</div></div>
                <div><div class="small muted">${esc(t('detail.assignee'))}</div><div>${esc(incident.assignee?.name || t('inc.unassigned'))}</div></div>
                <div><div class="small muted">${esc(t('detail.commander'))}</div><div>${esc(incident.commander?.name || t('common.na'))}</div></div>
                <div><div class="small muted">${esc(t('detail.channel'))}</div><div>${esc(incident.channel)}</div></div>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-head"><h2>${esc(t('detail.timeline'))}</h2></div>
            <div class="card-body">
              ${data.timeline.length ? `
              <ul class="timeline">
                ${data.timeline.map((event) => `
                  <li class="kind-${attr(event.kind)}">
                    <div class="meta">
                      <span class="kind">${esc(event.kind.replace(/_/g, ' '))}</span>
                      <span>${esc(event.actor?.name || '')}</span>
                      <span>${esc(dateTime(event.at))}</span>
                    </div>
                    <div class="body">${esc(event.body || '')}</div>
                  </li>`).join('')}
              </ul>` : `<p class="muted">${esc(t('detail.no_timeline'))}</p>`}
            </div>
          </div>

          ${postmortemPanel}

          <div class="card">
            <div class="card-head">
              <h2>${esc(t('detail.actions_items'))}</h2>
              ${can('action.write') ? `<button class="btn small" type="button" id="add-action">${esc(t('detail.action_add'))}</button>` : ''}
            </div>
            <div class="card-body flush">
              ${data.action_items.length ? `
              <div class="table-wrap"><table class="data">
                <thead><tr><th>${esc(t('detail.action_title'))}</th><th>${esc(t('detail.action_owner'))}</th><th>${esc(t('detail.action_due'))}</th><th>${esc(t('inc.col_status'))}</th></tr></thead>
                <tbody>
                  ${data.action_items.map((item) => `
                    <tr>
                      <td>${esc(item.title)}</td>
                      <td>${esc(item.owner_name || t('common.na'))}</td>
                      <td class="small muted">${esc(date(item.due_at))}</td>
                      <td>
                        ${can('action.write') ? `
                        <select data-action-status="${attr(item.id)}" class="small">
                          ${['open', 'in_progress', 'done', 'dropped'].map((status) => `<option value="${status}" ${item.status === status ? 'selected' : ''}>${esc(status.replace('_', ' '))}</option>`).join('')}
                        </select>` : esc(item.status)}
                      </td>
                    </tr>`).join('')}
                </tbody>
              </table></div>` : `<div class="empty">${esc(t('detail.no_actions'))}</div>`}
            </div>
          </div>
        </div>

        <div class="stack">
          <div class="card">
            <div class="card-head"><h2>${esc(t('detail.sla'))}</h2></div>
            <div class="card-body stack">
              <div>
                <div class="spread"><span class="small">${esc(t('detail.sla_ack'))} · ${esc(duration(sla.ack_minutes))}</span>${slaChip(incident)}</div>
                <div class="sev-bars" style="margin-top:6px">
                  <span class="track"><span class="fill" style="width:${ackPct}%;background:${sla.ackBreached ? 'var(--danger)' : 'var(--brand)'}"></span></span>
                </div>
                <div class="small muted" style="margin-top:4px">${esc(t('detail.due', { time: dateTime(sla.ack_due_at) }))}</div>
              </div>
              <div>
                <div class="spread"><span class="small">${esc(t('detail.sla_resolve'))} · ${esc(duration(sla.resolve_minutes))}</span></div>
                <div class="sev-bars" style="margin-top:6px">
                  <span class="track"><span class="fill" style="width:${resolvePct}%;background:${sla.resolveBreached ? 'var(--danger)' : 'var(--brand)'}"></span></span>
                </div>
                <div class="small muted" style="margin-top:4px">${esc(t('detail.due', { time: dateTime(sla.resolve_due_at) }))}</div>
              </div>
              <div class="small muted">${esc(t('detail.postmortem'))}: ${incident.postmortem_required ? `<strong>${esc(t('detail.postmortem_required'))}</strong>` : esc(t('common.optional'))}</div>
            </div>
          </div>

          ${respondPanel}

          ${data.alerts.length ? `
          <div class="card">
            <div class="card-head"><h2>${esc(t('detail.alerts'))}</h2></div>
            <div class="card-body">
              <ul class="feed">
                ${data.alerts.map((alert) => `<li><div class="when">${esc(alert.kind.replace(/_/g, ' '))} · ${esc(dateTime(alert.created_at))}</div><div>${esc(alert.message)}</div></li>`).join('')}
              </ul>
            </div>
          </div>` : ''}
        </div>
      </div>
    `);

    const bind = (id, handler) => {
      const node = root.querySelector(`#${id}`);
      if (node) node.addEventListener('click', handler);
    };
    const reload = () => viewIncidentDetail(incident.ref);
    const act = async (path, body, message) => {
      try {
        await api(path, { method: 'POST', body });
        toast(message);
        await reload();
      } catch (error) {
        toast(errorText(error), true);
      }
    };

    bind('ack', () => act(`/api/incidents/${encodeURIComponent(incident.ref)}/ack`, {}, t('toast.acked')));
    bind('resolve', () => act(`/api/incidents/${encodeURIComponent(incident.ref)}/status`, { status: 'resolved' }, t('toast.resolved')));
    bind('close', () => act(`/api/incidents/${encodeURIComponent(incident.ref)}/status`, { status: 'closed' }, t('toast.closed')));
    bind('escalate', () => {
      const reason = prompt(t('detail.escalate_button'));
      if (!reason || reason.trim().length < 5) return;
      act(`/api/incidents/${encodeURIComponent(incident.ref)}/escalate`, { reason: reason.trim() }, t('toast.escalated'));
    });
    bind('assign', () => {
      const value = root.querySelector('#assignee').value || null;
      act(`/api/incidents/${encodeURIComponent(incident.ref)}/assign`, { assignee_id: value }, t('toast.assigned'));
    });
    bind('set-severity', () => {
      const severity = root.querySelector('#severity').value;
      const reason = prompt(t('detail.severity_button'));
      if (!reason || reason.trim().length < 5) return;
      act(`/api/incidents/${encodeURIComponent(incident.ref)}/severity`, { severity, reason: reason.trim() }, t('toast.severity'));
    });
    bind('add-comment', () => {
      const box = root.querySelector('#comment');
      const body = box.value.trim();
      if (body.length < 1) return;
      act(`/api/incidents/${encodeURIComponent(incident.ref)}/comments`, { body }, t('toast.comment'));
    });
    bind('add-action', () => {
      const modal = openModal({
        title: t('detail.action_add'),
        body: `
          <div class="field"><label>${esc(t('detail.action_title'))}</label><input id="ai-title" minlength="5"></div>
          <div class="field"><label>${esc(t('detail.action_owner'))}</label>
            <select id="ai-owner">${state.users.map((user) => `<option value="${attr(user.id)}">${esc(user.name)}</option>`).join('')}</select>
          </div>
          <div class="field"><label>${esc(t('detail.action_due'))}</label><input id="ai-due" type="date"></div>`,
        footer: `<button class="btn" type="button" data-close>${esc(t('common.cancel'))}</button><button class="btn primary" type="button" id="ai-save">${esc(t('common.save'))}</button>`
      });
      modal.root.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', modal.close));
      modal.root.querySelector('#ai-save').addEventListener('click', async () => {
        const title = modal.root.querySelector('#ai-title').value.trim();
        const owner = modal.root.querySelector('#ai-owner').value || null;
        const due = modal.root.querySelector('#ai-due').value;
        if (title.length < 5) return;
        try {
          await api(`/api/incidents/${encodeURIComponent(incident.ref)}/actions`, {
            method: 'POST',
            body: { title, owner_id: owner, due_at: due ? new Date(due).toISOString() : null }
          });
          modal.close();
          toast(t('toast.action'));
          await reload();
        } catch (error) {
          toast(errorText(error), true);
        }
      });
    });

    root.querySelectorAll('[data-action-status]').forEach((select) => {
      select.addEventListener('change', async () => {
        try {
          await api(`/api/actions/${select.dataset.actionStatus}`, { method: 'PATCH', body: { status: select.value } });
          toast(t('toast.action'));
        } catch (error) {
          toast(errorText(error), true);
        }
      });
    });

    const pmForm = root.querySelector('#postmortem-form');
    if (pmForm) {
      pmForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const payload = Object.fromEntries(new FormData(pmForm).entries());
        try {
          await api(`/api/incidents/${encodeURIComponent(incident.ref)}/postmortem`, { method: 'PUT', body: payload });
          toast(t('common.saved'));
          await reload();
        } catch (error) {
          toast(errorText(error), true);
        }
      });
    }
    bind('publish', async () => {
      try {
        await api(`/api/incidents/${encodeURIComponent(incident.ref)}/postmortem/publish`, { method: 'POST' });
        toast(t('toast.published'));
        await reload();
      } catch (error) {
        toast(errorText(error), true);
      }
    });
  }

  // ---------- on-call ----------
  async function viewOncall() {
    shell('/oncall', `<div class="loading-block"><span class="spinner"></span></div>`);
    const data = await api('/api/oncall');
    shell('/oncall', `
      <div class="page-head">
        <div><h1>${esc(t('oncall.title'))}</h1><p>${esc(t('oncall.subtitle'))}</p></div>
        ${can('oncall.page') ? `<button class="btn primary" type="button" id="page">${esc(t('oncall.page'))}</button>` : ''}
      </div>
      <div class="grid cols-3" style="margin-bottom:16px">
        ${data.now.map((team) => `
          <div class="card">
            <div class="card-body">
              <div class="small muted">${esc(team.team)}</div>
              <div class="oncall-card">
                <span class="avatar">${esc((team.primary?.name || '?').slice(0, 2).toUpperCase())}</span>
                <div>
                  <strong>${esc(team.primary?.name || t('common.na'))}</strong>
                  <div class="small muted">${esc(t('oncall.primary'))} · ${esc(team.primary?.job_title || '')}</div>
                  <div class="small muted">${esc(t('oncall.until', { time: dateTime(team.primary?.until) }))}</div>
                </div>
              </div>
              ${team.secondary ? `<div class="small muted">${esc(t('oncall.secondary'))}: ${esc(team.secondary.name)}</div>` : ''}
            </div>
          </div>`).join('')}
      </div>
      <div class="card">
        <div class="card-head"><h2>${esc(t('oncall.upcoming'))}</h2></div>
        <div class="card-body flush">
          <div class="table-wrap"><table class="data">
            <thead><tr><th>${esc(t('oncall.team'))}</th><th>${esc(t('oncall.level'))}</th><th>${esc(t('detail.assignee'))}</th><th>${esc(t('oncall.window'))}</th></tr></thead>
            <tbody>
              ${data.upcoming.map((shift) => `
                <tr>
                  <td>${esc(shift.team)}</td>
                  <td><span class="pill role">${esc(t(`oncall.${shift.level}`))}</span></td>
                  <td>${esc(shift.name)}</td>
                  <td class="small muted">${esc(dateTime(shift.starts_at))} → ${esc(dateTime(shift.ends_at))}</td>
                </tr>`).join('')}
            </tbody>
          </table></div>
        </div>
      </div>
    `);

    const page = root.querySelector('#page');
    if (page) {
      page.addEventListener('click', () => {
        const modal = openModal({
          title: t('oncall.page_title'),
          body: `
            <div class="field"><label>${esc(t('oncall.page_incident'))}</label><input id="pg-ref" placeholder="INC-2026-0001"></div>
            <div class="field"><label>${esc(t('oncall.page_message'))}</label><textarea id="pg-msg" minlength="5"></textarea></div>`,
          footer: `<button class="btn" type="button" data-close>${esc(t('common.cancel'))}</button><button class="btn primary" type="button" id="pg-send">${esc(t('oncall.page_send'))}</button>`
        });
        modal.root.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', modal.close));
        modal.root.querySelector('#pg-send').addEventListener('click', async () => {
          const ref = modal.root.querySelector('#pg-ref').value.trim();
          const message = modal.root.querySelector('#pg-msg').value.trim();
          if (!ref || message.length < 5) return;
          try {
            const result = await api('/api/oncall/page', { method: 'POST', body: { incident_ref: ref, message } });
            modal.close();
            toast(t('oncall.paged', { name: result.alert.message.split(' ').slice(2, 4).join(' ') }));
          } catch (error) {
            toast(errorText(error), true);
          }
        });
      });
    }
  }

  // ---------- audit ----------
  async function viewAudit() {
    if (!can('audit.read')) {
      shell('/audit', `<div class="card"><div class="card-body"><h1>${esc(t('audit.title'))}</h1><p class="muted">${esc(t('audit.admin_only'))}</p></div></div>`);
      return;
    }
    const params = new URLSearchParams(location.search);
    const actor = params.get('actor') || '';
    const action = params.get('action') || '';
    const search = new URLSearchParams({ limit: '50' });
    if (actor) search.set('actor', actor);
    if (action) search.set('action', action);
    const [data, actions] = await Promise.all([
      api(`/api/audit?${search.toString()}`),
      api('/api/audit/actions').catch(() => ({ actions: [] }))
    ]);

    shell('/audit', `
      <div class="page-head">
        <div><h1>${esc(t('audit.title'))}</h1><p>${esc(t('audit.subtitle'))}</p></div>
        <span class="small muted">${esc(t('common.showing', { shown: num(data.entries.length), total: num(data.total) }))}</span>
      </div>
      <div class="banner good" style="margin-bottom:14px">${esc(t('audit.immutable'))}</div>
      <div class="card" style="margin-bottom:14px">
        <div class="card-body">
          <form id="audit-filters" class="row" style="align-items:flex-end">
            <div class="field" style="margin:0;flex:1;min-width:180px">
              <label for="actor">${esc(t('audit.filter_actor'))}</label>
              <input id="actor" name="actor" value="${attr(actor)}" placeholder="layla@hares.app">
            </div>
            <div class="field" style="margin:0;min-width:200px">
              <label for="action">${esc(t('audit.filter_action'))}</label>
              <select id="action" name="action">
                <option value="">${esc(t('common.all'))}</option>
                ${actions.actions.map((row) => `<option value="${attr(row.action)}" ${action === row.action ? 'selected' : ''}>${esc(row.action)} (${esc(num(row.count))})</option>`).join('')}
              </select>
            </div>
            <button class="btn" type="submit">${esc(t('common.search'))}</button>
          </form>
        </div>
      </div>
      <div class="card"><div class="card-body flush">
        <div class="table-wrap"><table class="data">
          <thead><tr>
            <th>${esc(t('audit.col_at'))}</th>
            <th>${esc(t('audit.col_actor'))}</th>
            <th>${esc(t('audit.col_action'))}</th>
            <th>${esc(t('audit.col_entity'))}</th>
            <th>${esc(t('audit.col_ip'))}</th>
            <th>${esc(t('audit.col_request'))}</th>
          </tr></thead>
          <tbody>
            ${data.entries.map((entry) => `
              <tr>
                <td class="small">${esc(dateTime(entry.at))}</td>
                <td>${esc(entry.actor_email)}<div class="sub">${esc(t(`role.${entry.actor_role}`) === `role.${entry.actor_role}` ? entry.actor_role : t(`role.${entry.actor_role}`))}</div></td>
                <td><span class="pill role">${esc(entry.action)}</span></td>
                <td class="small">${esc(entry.entity_type)}${entry.entity_id ? ` · ${esc(entry.entity_id)}` : ''}</td>
                <td class="mono small">${esc(entry.ip || '—')}</td>
                <td class="mono small">${esc((entry.request_id || '').slice(0, 12) || '—')}</td>
              </tr>`).join('')}
          </tbody>
        </table></div>
      </div></div>
    `);

    root.querySelector('#audit-filters').addEventListener('submit', (event) => {
      event.preventDefault();
      const form = new FormData(event.target);
      const next = new URLSearchParams();
      if (String(form.get('actor') || '').trim()) next.set('actor', String(form.get('actor')).trim());
      if (form.get('action')) next.set('action', String(form.get('action')));
      navigate(`/audit${next.toString() ? `?${next.toString()}` : ''}`);
    });
  }

  // ---------- status ----------
  async function viewStatus() {
    const data = await api('/api/status');
    const label = { operational: 'status.operational', degraded: 'status.degraded', major_outage: 'status.major_outage' }[data.status];
    const checks = [...data.recent_checks].reverse();
    const maxMs = Math.max(30, ...checks.map((check) => check.db_ms || 0));
    shell('/status', `
      <div class="page-head">
        <div><h1>${esc(t('status.title'))}</h1><p>${esc(t('status.subtitle'))}</p></div>
        <span class="pill ${data.status === 'operational' ? 'sla ok' : 'sla late'}">${esc(t(label))}</span>
      </div>
      <div class="grid cols-3" style="margin-bottom:16px">
        <div class="card kpi"><div class="label">${esc(t('status.uptime'))}</div><div class="value">${esc(pct(data.uptime_24h))}</div><div class="hint">${esc(num(data.checks_24h))} ${esc(t('status.checks'))}</div></div>
        <div class="card kpi"><div class="label">${esc(t('status.last'))}</div><div class="value" style="font-size:1.2rem">${esc(dateTime(data.last_check_at))}</div></div>
        <div class="card kpi"><div class="label">${esc(t('status.open', { count: num(Object.values(data.open_by_severity).reduce((sum, value) => sum + Number(value), 0)) }))}</div><div class="value">${esc(num(data.open_by_severity.SEV1 || 0))}</div><div class="hint">SEV1</div></div>
      </div>
      <div class="card" style="margin-bottom:16px">
        <div class="card-head"><h2>${esc(t('status.recent'))}</h2></div>
        <div class="card-body">
          <div class="checks">
            ${checks.map((check) => `<span class="bar ${check.ok ? '' : 'bad'}" title="${attr(dateTime(check.checked_at))} · ${attr(check.db_ms ? check.db_ms + ' ms' : '')}" style="height:${Math.max(10, Math.round(((check.db_ms || 0) / maxMs) * 100))}%"></span>`).join('')}
          </div>
          <div class="small muted" style="margin-top:8px">${esc(t('status.ms', { value: num(checks[checks.length - 1]?.db_ms ?? 0) }))}</div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h2>${esc(t('status.services'))}</h2></div>
        <div class="card-body flush">
          <div class="table-wrap"><table class="data">
            <thead><tr><th>${esc(t('inc.col_service'))}</th><th>${esc(t('inc.col_status'))}</th><th class="num">${esc(t('status.open', { count: '' }))}</th></tr></thead>
            <tbody>
              ${data.services.map((service) => `
                <tr>
                  <td>${esc(service.name)}<div class="sub">${esc(service.tier)}</div></td>
                  <td><span class="pill ${service.status === 'operational' ? 'sla ok' : service.status === 'watching' ? 'sla met' : 'sla late'}">${esc(service.status === 'operational' ? t('status.ok') : service.status === 'watching' ? t('status.watching') : t('status.degraded'))}</span></td>
                  <td class="num">${esc(num(service.open))}</td>
                </tr>`).join('')}
            </tbody>
          </table></div>
        </div>
      </div>
    `);
  }

  // ---------- public report ----------
  async function viewReport() {
    if (!state.services.length) {
      state.services = (await api('/api/services').catch(() => ({ services: [] }))).services;
    }
    const services = state.services.length ? state.services : [
      { slug: 'customer-api', name: 'Customer API' }, { slug: 'web-app', name: 'Web App' },
      { slug: 'auth-service', name: 'Auth Service' }, { slug: 'internal-wiki', name: 'Internal Wiki' }
    ];
    const lang = getLang();

    function form() {
      root.innerHTML = `
        <header class="app-header"><div class="inner">
          <a class="brand" href="/report" data-link><span class="mark">ح</span><span><span class="name">${esc(t('app.name'))}</span><span class="sub">${esc(t('app.subtitle'))}</span></span></a>
          <div class="nav"></div>
          <div class="header-right">
            <div class="lang-switch" role="group" aria-label="Language">
              <button type="button" data-lang="en" aria-pressed="${lang === 'en'}">EN</button>
              <button type="button" data-lang="ar" aria-pressed="${lang === 'ar'}">ع</button>
            </div>
            <a class="btn small" href="/login" data-link>${esc(t('nav.signin'))}</a>
          </div>
        </div></header>
        <main>
          <div class="page-head"><div><h1>${esc(t('report.title'))}</h1><p>${esc(t('report.intro'))}</p></div></div>
          <div class="grid sidebar">
            <div class="card"><div class="card-body">
              <form id="report-form">
                <div class="field"><label for="r-title">${esc(t('report.title_field'))}</label><input id="r-title" name="title" required minlength="6" maxlength="200"></div>
                <div class="field"><label for="r-desc">${esc(t('report.description'))}</label><textarea id="r-desc" name="description" required minlength="10" maxlength="5000"></textarea></div>
                <div class="form-row">
                  <div class="field"><label for="r-service">${esc(t('report.service'))}</label>
                    <select id="r-service" name="service">${services.map((service) => `<option value="${attr(service.slug)}">${esc(service.name)}</option>`).join('')}</select>
                  </div>
                  <div class="field"><label for="r-category">${esc(t('report.category'))}</label>
                    <select id="r-category" name="category">
                      ${['phishing', 'credential_compromise', 'data_exposure', 'malware', 'unauthorized_access', 'denial_of_service', 'misconfiguration', 'lost_device', 'insider_threat', 'other'].map((category) => `<option value="${category}">${esc(t(`category.${category}`))}</option>`).join('')}
                    </select>
                  </div>
                </div>
                <div class="field"><label>${esc(t('report.impact'))}</label>
                  <div class="choice-grid">
                    ${['all_customers', 'many_customers', 'some_customers', 'internal_only'].map((impact) => `<label class="choice"><input type="radio" name="impact" value="${impact}" ${impact === 'some_customers' ? 'checked' : ''}> ${esc(t(`impact.${impact}`))}</label>`).join('')}
                  </div>
                </div>
                <div class="field"><label>${esc(t('report.data_risk'))}</label>
                  <div class="choice-grid">
                    ${['no_data_risk', 'suspected_exposure', 'confirmed_exposure'].map((risk) => `<label class="choice"><input type="radio" name="data_risk" value="${risk}" ${risk === 'no_data_risk' ? 'checked' : ''}> ${esc(t(`data_risk.${risk}`))}</label>`).join('')}
                  </div>
                </div>
                <div class="form-row">
                  <div class="field"><label for="r-name">${esc(t('report.reporter'))}</label><input id="r-name" name="reporter_name" required></div>
                  <div class="field"><label for="r-email">${esc(t('report.email'))}</label><input id="r-email" name="reporter_email" type="email"></div>
                </div>
                <button class="btn primary block" type="submit">${esc(t('report.submit'))}</button>
                <p class="small muted" style="margin-top:10px">${esc(t('report.triage_note'))}</p>
              </form>
            </div></div>
            <div class="stack">
              <div class="card"><div class="card-body">
                <h2 style="font-size:1rem">${esc(t('detail.sla'))}</h2>
                <div class="sev-bars" style="margin-top:10px">
                  ${['SEV1', 'SEV2', 'SEV3', 'SEV4'].map((severity) => `<div class="row-item"><span>${sevPill(severity)}</span><span class="small muted">${esc(duration({ SEV1: 15, SEV2: 30, SEV3: 240, SEV4: 1440 }[severity]))}</span><span></span></div>`).join('')}
                </div>
                <p class="small muted" style="margin-top:12px">${esc(t('detail.sla_ack'))}</p>
              </div></div>
              <div class="card"><div class="card-body">
                <h2 style="font-size:1rem">${esc(t('app.name'))}</h2>
                <p class="small muted">${esc(t('login.report_link'))}</p>
                <a class="btn small" href="/login" data-link>${esc(t('nav.signin'))}</a>
              </div></div>
            </div>
          </div>
        </main>`;
      root.querySelectorAll('[data-lang]').forEach((button) => {
        button.addEventListener('click', () => { setLang(button.dataset.lang); render('/report'); });
      });
      root.querySelector('#report-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = new FormData(event.target);
        const payload = Object.fromEntries(form.entries());
        const submit = event.target.querySelector('button[type="submit"]');
        submit.disabled = true;
        try {
          const result = await api('/api/public/incidents', { method: 'POST', body: payload });
          success(result.incident);
        } catch (error) {
          toast(errorText(error), true);
          submit.disabled = false;
        }
      });
    }

    function success(incident) {
      root.innerHTML = `
        <header class="app-header"><div class="inner">
          <a class="brand" href="/report" data-link><span class="mark">ح</span><span><span class="name">${esc(t('app.name'))}</span><span class="sub">${esc(t('app.subtitle'))}</span></span></a>
        </div></header>
        <main><div style="max-width:560px;margin:40px auto">
          <div class="card"><div class="card-body">
            <h1 style="font-size:1.3rem">${esc(t('report.success_title'))}</h1>
            <p class="muted">${esc(t('report.success_body'))}</p>
            <div class="mono" style="font-size:1.3rem;margin:14px 0">${esc(incident.ref)}</div>
            <div class="row">${sevPill(incident.severity)}${statusPill(incident.status)}</div>
            <p class="small muted" style="margin-top:14px">${esc(t('report.assigned_severity'))} · ${esc(t('report.sla'))}: ${esc(dateTime(incident.ack_due_at))}</p>
            <a class="btn" href="/report" data-link>${esc(t('report.another'))}</a>
          </div></div>
        </div></main>`;
    }

    form();
  }

  // ---------- docs ----------
  function viewDocs() {
    const endpoints = [
      ['POST', '/api/auth/login', 'Sign in and receive the session cookie', 'public'],
      ['GET', '/api/auth/me', 'Current user', 'any'],
      ['GET', '/api/incidents', 'List with status, severity, service, search, overdue filters', 'all roles'],
      ['POST', '/api/incidents', 'File an incident', 'admin, responder'],
      ['POST', '/api/public/incidents', 'Public intake, severity from the rules only', 'public'],
      ['GET', '/api/incidents/:ref', 'One incident with timeline, postmortem, actions, alerts', 'all roles'],
      ['POST', '/api/incidents/:ref/ack', 'Acknowledge against the SLA clock', 'admin, responder'],
      ['POST', '/api/incidents/:ref/status', 'Move status through the transition table', 'admin, responder'],
      ['POST', '/api/incidents/:ref/severity', 'Override severity with a reason', 'admin'],
      ['POST', '/api/incidents/:ref/assign', 'Assign inside the team', 'admin, responder'],
      ['POST', '/api/incidents/:ref/escalate', 'Page the on-call rotation', 'admin, responder'],
      ['PUT', '/api/incidents/:ref/postmortem', 'Save the postmortem draft', 'admin, responder'],
      ['POST', '/api/incidents/:ref/postmortem/publish', 'Publish, which unlocks closing', 'admin'],
      ['GET', '/api/oncall', 'Who is on call now and the next shifts', 'all roles'],
      ['POST', '/api/oncall/page', 'Page the on-call engineer', 'admin, responder'],
      ['GET', '/api/dashboard', 'Counts, SLA metrics, trend, alerts', 'all roles'],
      ['GET', '/api/audit', 'Append-only audit trail', 'admin'],
      ['GET', '/api/status', 'Uptime and service state', 'public'],
      ['POST', '/api/internal/sweep', 'Scheduled SLA and health sweep', 'sweep token']
    ];
    shell('/docs', `
      <div class="page-head"><div><h1>${esc(t('docs.title'))}</h1><p>${esc(t('docs.intro'))}</p></div></div>
      <div class="grid sidebar">
        <div class="card">
          <div class="card-head"><h2>${esc(t('docs.endpoints'))}</h2></div>
          <div class="card-body">
            ${endpoints.map(([method, path, what, roles]) => `
              <div class="endpoint">
                <span class="method ${method}">${esc(method)}</span>
                <div><code>${esc(path)}</code><div class="small muted">${esc(what)} · ${esc(roles)}</div></div>
              </div>`).join('')}
          </div>
        </div>
        <div class="stack">
          <div class="card"><div class="card-body">
            <h2 style="font-size:1rem">${esc(t('docs.auth'))}</h2>
            <p class="small">POST /api/auth/login sets an httpOnly cookie signed with HS256. Every route checks the role on the server; the interface only hides what the API would refuse.</p>
            <p class="small muted">Passwords are stored as scrypt hashes with a per-user salt.</p>
          </div></div>
          <div class="card"><div class="card-body">
            <h2 style="font-size:1rem">SLA rules</h2>
            <div class="sev-bars">
              ${['SEV1', 'SEV2', 'SEV3', 'SEV4'].map((severity) => `<div class="row-item"><span>${sevPill(severity)}</span><span class="small muted">ack ${esc(duration({ SEV1: 15, SEV2: 30, SEV3: 240, SEV4: 1440 }[severity]))} · resolve ${esc(duration({ SEV1: 240, SEV2: 480, SEV3: 2880, SEV4: 10080 }[severity]))}</span><span></span></div>`).join('')}
            </div>
          </div></div>
        </div>
      </div>`);
  }

  // ---------- boot ----------
  async function boot() {
    const me = await api('/api/auth/me').catch(() => ({ user: null }));
    state.user = me.user;
    if (state.user) {
      state.services = (await api('/api/services').catch(() => ({ services: [] }))).services;
    }
  }

  async function init() {
    setLang(getLang());
    await boot();
    render(location.pathname);
  }

  init();
})();
