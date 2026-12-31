// Script de la vue « Traductions Symfony » (webview). Données : messages `data` de l'extension
// (tableaux de symfony.translationTable) ; actions renvoyées par postMessage (ouvrir, usages,
// modifier une cellule).
// @ts-check
(function () {
  // @ts-ignore acquireVsCodeApi est fourni par la webview
  const vscode = acquireVsCodeApi();
  const MAX_ROWS = 1500;

  /** Traductions des textes de la vue (texte anglais → texte), fournies par l'extension. */
  const l10n = JSON.parse(document.body.dataset.l10n || '{}');

  /** @param {string} message @param {...(string | number)} args */
  function t(message, ...args) {
    return String(l10n[message] || message).replace(/\{(\d+)\}/g, (m, i) => String(args[Number(i)] ?? m));
  }

  /** @type {any[]} */
  let tables = [];
  const saved = vscode.getState() || {};
  const state = {
    project: saved.project || '',
    domain: saved.domain || '',
    search: saved.search || '',
    missing: !!saved.missing,
  };
  /** Modifications envoyées : id → cellule et valeur précédente. */
  const pending = new Map();
  let nextId = 1;
  /** Une cellule est en cours d'édition : le rendu attend la fin. */
  let editing = null;
  let renderDeferred = false;

  const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
  const projectSelect = /** @type {HTMLSelectElement} */ ($('project'));
  const domainSelect = /** @type {HTMLSelectElement} */ ($('domain'));
  const searchInput = /** @type {HTMLInputElement} */ ($('search'));
  const missingInput = /** @type {HTMLInputElement} */ ($('missing'));
  const content = $('content');
  const summary = $('summary');

  searchInput.value = state.search;
  missingInput.checked = state.missing;

  function persist() {
    vscode.setState(state);
  }

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  function currentTable() {
    return tables.find((t) => t.root === state.project) || tables[0];
  }

  /** Valeur provisoire (`__clé`, convention de translation:extract) : à traduire. */
  function isPlaceholder(value) {
    return value.startsWith('__');
  }

  function isMissing(row, locale) {
    const cell = row.cells[locale];
    return !cell || isPlaceholder(cell.value);
  }

  function rowMissing(row, locales) {
    return locales.some((l) => isMissing(row, l));
  }

  function matches(row, search) {
    if (!search) return true;
    if (row.key.toLowerCase().includes(search)) return true;
    return Object.values(row.cells).some((c) => c.value.toLowerCase().includes(search));
  }

  function fillSelects(table) {
    projectSelect.hidden = tables.length < 2;
    projectSelect.innerHTML = tables
      .map((t) => `<option value="${escapeHtml(t.root)}"${t === table ? ' selected' : ''}>${escapeHtml(t.root.split(/[\\/]/).pop() || t.root)}</option>`)
      .join('');
    if (state.domain && !table.domains.some((d) => d.domain === state.domain)) state.domain = '';
    const options = [`<option value="">${escapeHtml(t('All domains'))}</option>`];
    for (const d of table.domains) {
      const missing = d.rows.filter((r) => rowMissing(r, table.locales)).length;
      const label = `${d.domain} (${d.rows.length}${missing ? ` · ${missing === 1 ? t('1 missing') : t('{0} missing', missing)}` : ''})`;
      options.push(`<option value="${escapeHtml(d.domain)}"${d.domain === state.domain ? ' selected' : ''}>${escapeHtml(label)}</option>`);
    }
    domainSelect.innerHTML = options.join('');
  }

  function render() {
    if (editing) {
      renderDeferred = true;
      return;
    }
    renderDeferred = false;
    const table = currentTable();
    if (!table) {
      projectSelect.hidden = true;
      domainSelect.innerHTML = '';
      summary.textContent = '';
      content.innerHTML = `<p class="empty">${escapeHtml(t('No indexed Symfony project (or the translation index is still being built).'))}</p>`;
      return;
    }
    state.project = table.root;
    fillSelects(table);
    const locales = table.locales;
    const search = state.search.trim().toLowerCase();
    const domains = table.domains.map((d, di) => ({ d, di })).filter(({ d }) => !state.domain || d.domain === state.domain);

    let total = 0;
    let missingCount = 0;
    let shown = 0;
    const body = [];
    for (const { d, di } of domains) {
      const rows = [];
      d.rows.forEach((row, ri) => {
        if (!matches(row, search)) return;
        total++;
        const missing = rowMissing(row, locales);
        if (missing) missingCount++;
        if (state.missing && !missing) return;
        if (shown >= MAX_ROWS) return;
        shown++;
        rows.push(rowHtml(table, row, di, ri));
      });
      if (rows.length === 0) continue;
      if (!state.domain) {
        const files = Object.values(d.catalogues).flat();
        body.push(
          `<tr class="domain"><td colspan="${locales.length + 2}">${escapeHtml(d.domain)}` +
            `<span class="files">${files.length ? escapeHtml(files.join(' · ')) : escapeHtml(t('no catalogue in the project'))}</span></td></tr>`,
        );
      }
      body.push(...rows);
    }

    summary.textContent = `${total === 1 ? t('1 key') : t('{0} keys', total)} · ${missingCount === 1 ? t('1 incomplete') : t('{0} incomplete', missingCount)}`;
    if (body.length === 0) {
      content.innerHTML = `<p class="empty">${escapeHtml(t('No translation matches the filters.'))}</p>`;
      return;
    }
    const head =
      `<tr><th class="key">${escapeHtml(t('Key'))}</th><th class="usages" title="${escapeHtml(t('Usages in PHP, Twig and YAML code'))}">${escapeHtml(t('Usages'))}</th>` +
      locales.map((l) => `<th>${escapeHtml(l)}${l === table.defaultLocale ? ` <span class="default">${escapeHtml(t('default'))}</span>` : ''}</th>`).join('') +
      '</tr>';
    const more = shown >= MAX_ROWS ? `<p class="empty">${escapeHtml(t('Only the first {0} keys are shown: refine the search.', MAX_ROWS))}</p>` : '';
    content.innerHTML = `<table><thead>${head}</thead><tbody>${body.join('')}</tbody></table>${more}`;
  }

  function rowHtml(table, row, di, ri) {
    const badge = row.declared ? '' : ` <span class="badge" title="${escapeHtml(t('Used in the code, missing from every catalogue'))}">${escapeHtml(t('undeclared'))}</span>`;
    const usages = row.usages.length
      ? `<a href="#" class="open-usages" title="${escapeHtml(t('Show usages'))}">${row.usages.length}</a>`
      : `<span class="zero" title="${escapeHtml(t('No static usage found (the key may be built dynamically)'))}">0</span>`;
    const cells = table.locales
      .map((locale) => {
        const cell = row.cells[locale];
        const key = `${di}:${ri}:${locale}`;
        const classes = ['cell'];
        if (!cell) classes.push('missing');
        else if (isPlaceholder(cell.value)) classes.push('todo');
        for (const p of pending.values()) if (p.cellKey === key) classes.push('saving');
        const title = cell
          ? t('{0} — double-click to edit, Ctrl+click to open', cell.file || t('saving'))
          : t('Missing — double-click to add');
        return `<td class="${classes.join(' ')}"${cell ? '' : ` data-placeholder="${escapeHtml(t('missing'))}"`} data-locale="${escapeHtml(locale)}" tabindex="0" title="${escapeHtml(title)}">${cell ? escapeHtml(cell.value) : ''}</td>`;
      })
      .join('');
    return (
      `<tr data-d="${di}" data-r="${ri}"><td class="key"><a href="#" class="open-key" title="${escapeHtml(t('Go to declaration'))}">${escapeHtml(row.key)}</a>${badge}</td>` +
      `<td class="usages">${usages}</td>${cells}</tr>`
    );
  }

  function rowOf(element) {
    const tr = element.closest('tr[data-d]');
    if (!tr) return undefined;
    const table = currentTable();
    const domain = table.domains[Number(tr.dataset.d)];
    const row = domain && domain.rows[Number(tr.dataset.r)];
    return row ? { table, domain, row, di: tr.dataset.d, ri: tr.dataset.r } : undefined;
  }

  // -------------------------------------------------------------------------------------------
  // Édition d'une cellule

  function startEdit(td) {
    const found = rowOf(td);
    if (!found || editing) return;
    const locale = td.dataset.locale;
    const cell = found.row.cells[locale];
    const input = document.createElement('textarea');
    input.value = cell ? cell.value : '';
    input.rows = Math.max(1, input.value.split('\n').length);
    td.textContent = '';
    td.classList.add('editing');
    td.appendChild(input);
    input.focus();
    input.select();
    editing = { td, input, found, locale, done: false };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finishEdit(false);
      } else if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        finishEdit(true);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const next = e.shiftKey ? td.previousElementSibling : td.nextElementSibling;
        finishEdit(true);
        if (next && next.classList.contains('cell')) focusCell(next);
      }
    });
    input.addEventListener('blur', () => finishEdit(true));
  }

  /** Après un rendu, retrouve la cellule (même ligne, même locale) et l'édite. */
  function focusCell(td) {
    const tr = td.closest('tr');
    const selector = `tr[data-d="${tr.dataset.d}"][data-r="${tr.dataset.r}"] td.cell[data-locale="${CSS.escape(td.dataset.locale)}"]`;
    const again = content.querySelector(selector);
    if (again) startEdit(again);
  }

  function finishEdit(commit) {
    if (!editing || editing.done) return;
    const { input, found, locale } = editing;
    editing.done = true;
    editing = null;
    const value = input.value;
    const previous = found.row.cells[locale];
    if (commit && (!previous || previous.value !== value)) {
      const id = nextId++;
      pending.set(id, { cellKey: `${found.di}:${found.ri}:${locale}`, row: found.row, locale, previous });
      found.row.cells[locale] = previous ? { ...previous, value } : { value, file: '', uri: '', range: undefined };
      vscode.postMessage({ type: 'set', id, project: found.table.root, domain: found.domain.domain, locale, key: found.row.key, value });
    }
    render();
  }

  // -------------------------------------------------------------------------------------------
  // Événements

  content.addEventListener('click', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const found = rowOf(target);
    if (!found) return;
    if (target.closest('.open-key')) {
      e.preventDefault();
      const cells = found.table.locales.map((l) => found.row.cells[l]).filter((c) => c && c.uri);
      const location = cells[0] || found.row.usages[0];
      if (location) vscode.postMessage({ type: 'open', uri: location.uri, range: location.range });
    } else if (target.closest('.open-usages')) {
      e.preventDefault();
      vscode.postMessage({ type: 'usages', key: found.row.key, locations: found.row.usages });
    } else {
      const td = target.closest('td.cell');
      const cell = td && found.row.cells[td.dataset.locale];
      if (td && (e.ctrlKey || e.metaKey) && cell && cell.uri) vscode.postMessage({ type: 'open', uri: cell.uri, range: cell.range });
    }
  });

  content.addEventListener('dblclick', (e) => {
    const td = /** @type {HTMLElement} */ (e.target).closest('td.cell');
    if (td && !td.classList.contains('editing')) startEdit(td);
  });

  content.addEventListener('keydown', (e) => {
    const td = /** @type {HTMLElement} */ (e.target);
    if (td.matches && td.matches('td.cell') && (e.key === 'Enter' || e.key === 'F2')) {
      e.preventDefault();
      startEdit(td);
    }
  });

  projectSelect.addEventListener('change', () => {
    state.project = projectSelect.value;
    state.domain = '';
    persist();
    render();
  });
  domainSelect.addEventListener('change', () => {
    state.domain = domainSelect.value;
    persist();
    render();
  });
  searchInput.addEventListener('input', () => {
    state.search = searchInput.value;
    persist();
    render();
  });
  missingInput.addEventListener('change', () => {
    state.missing = missingInput.checked;
    persist();
    render();
  });
  $('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (message.type === 'data') {
      tables = message.tables;
      render();
    } else if (message.type === 'saved') {
      const p = pending.get(message.id);
      pending.delete(message.id);
      if (p && p.row.cells[p.locale] && !p.row.cells[p.locale].file) p.row.cells[p.locale].file = message.file;
      render();
    } else if (message.type === 'failed') {
      const p = pending.get(message.id);
      pending.delete(message.id);
      if (p) {
        if (p.previous) p.row.cells[p.locale] = p.previous;
        else delete p.row.cells[p.locale];
      }
      render();
    } else if (message.type === 'error') {
      content.innerHTML = `<p class="empty">${escapeHtml(t('Error: {0}', message.message))}</p>`;
    }
  });

  document.addEventListener('focusout', () => {
    if (renderDeferred && !editing) render();
  });

  vscode.postMessage({ type: 'ready' });
})();
