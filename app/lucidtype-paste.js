'use strict';
// The Mac "Pasting" setup window's page. It only draws what main sends (lucidtypePasteSetup.js view())
// and reports clicks. Redrawn only when something changed, so a poll never disturbs a click.
(function () {
  const $ = id => document.getElementById(id);
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
  let last = '';

  window.pasteSetup.onState(s => {
    const key = JSON.stringify(s);
    if (key === last) return;
    last = key;
    document.body.classList.toggle('dark', !!s.dark);

    $('choices').replaceChildren(...s.choices.map(c => {
      const label = el('label', '', 'choice'), input = el('input'), text = el('div');
      input.type = 'radio'; input.name = 'method'; input.checked = c.value === s.method;
      input.onchange = () => { last = ''; window.pasteSetup.method(c.value); };   // redraw even if nothing changed: a failed save puts the dot back
      text.append(el('div', c.label), el('div', c.note, 'note'));
      label.append(input, text);
      return label;
    }));

    $('error').textContent = s.error;
    $('error').style.display = s.error ? '' : 'none';
    $('scope').textContent = s.scope;
    $('need').style.display = s.status ? '' : 'none';
    $('status').textContent = s.status;
    $('status').className = s.ok ? 'ok' : '';
    $('busy').style.display = s.busy && s.buttons.length ? '' : 'none';
    $('steps').className = s.steps.length === 1 ? 'one' : '';
    $('steps').replaceChildren(...s.steps.map(t => el('li', t)));
    $('buttons').replaceChildren(...s.buttons.map(b => {
      const btn = el('button', b.label, b.primary ? 'primary' : '');
      btn.disabled = s.busy;
      btn.onclick = () => window.pasteSetup.button(b.id);
      return btn;
    }));
  });
  $('done').onclick = () => window.pasteSetup.close();
  window.pasteSetup.ready();
})();
