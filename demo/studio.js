const $ = (selector) => document.querySelector(selector);
const svg = (tag, props) => {
  const shape = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(props)) shape.setAttribute(name, String(value));
  return shape;
};

const names = ['sky', 'sun', 'ridge', 'middle', 'ink'];
let data,
  active = 'dusk',
  selected,
  draft,
  busy = false;
const tip = (name) => data.branches.find((b) => b.name === name).oid;
const revision = (oid) => data.revisions.find((r) => r.oid === oid);
const changed = () => draft.some((hex, i) => hex !== revision(selected).colors[i]);
const status = (message) => {
  $('#notice').textContent = message;
};
const controls = names.map((name, i) => {
  const label = document.createElement('label');
  label.className = 'swatch';
  const swatch = document.createElement('div');
  const input = document.createElement('input');
  input.type = 'color';
  input.setAttribute('aria-label', `Edit ${name} color`);
  input.addEventListener('input', () => {
    draft[i] = input.value;
    paint();
  });
  const value = document.createElement('span');
  swatch.append(input);
  label.append(swatch, value);
  $('#colors').append(label);
  return { value, swatch, input };
});

// Deterministic silhouettes, so every revision shares the same print.
for (let i = 0; i < 120; i++) {
  const x = i < 62 ? i * 6 : 900 - (i - 62) * 3.1;
  const depth = Math.abs(x - 490) / 490;
  const rise =
    i < 62 ? 155 + Math.min(x, 180) * 0.64 + Math.max(x - 180, 0) * 0.24 : 205 + (900 - x) * 0.67;
  const s = 0.13 + (((i * 37) % 43) / 18) * depth ** 3;
  $('#trees').append(
    svg('path', {
      d: 'M0 0l-6 24 3-2-8 19 5-2-10 21 6-4-11 20 5-2-9 16H25l-9-16 5 2-11-20 6 4-10-21 5 2-8-19 3 2Z',
      transform: `translate(${x} ${Math.max(28, rise - 65 * s)}) scale(${s * 0.6} ${s})`,
    }),
  );
}

async function api(url, body) {
  const response = await fetch(
    url,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {},
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function paint() {
  draft.forEach((hex, i) => {
    const { value, swatch, input } = controls[i];
    $('#print').style.setProperty(`--${names[i]}`, hex);
    swatch.style.backgroundColor = hex;
    value.textContent = hex.toUpperCase();
    input.value = hex;
    input.disabled = busy;
  });
  const dirty = changed();
  const head = selected === tip(active);
  $('#state').textContent = dirty ? 'Unsaved edits' : head ? 'Branch tip' : 'Past revision';
  $('#state').classList.toggle('changed', dirty);
  $('#reset').disabled = busy || !dirty;
  $('#save button').disabled = busy || (!dirty && head);
  $('#save button').textContent = head ? 'Commit changes' : 'Commit as latest';
  $('#message').disabled = busy;
  $('#restore').hidden = head;
  $('#new').disabled = busy || dirty;
  $('#branch').disabled = busy;
  $('#make button[type=submit]').disabled = busy;
  $('#selected').textContent = selected.slice(0, 7);
}

function lineage(branch) {
  const ids = new Set();
  for (let id = tip(branch); revision(id) && !ids.has(id); id = revision(id).parents[0])
    ids.add(id);
  return ids;
}

function renderLog() {
  const main = lineage('main'),
    side = lineage(active);
  const rows = data.revisions.filter((r) => main.has(r.oid) || side.has(r.oid));
  const graph = svg('svg', { width: 56, height: rows.length * 86, 'aria-hidden': true });
  const lane = (id) => (main.has(id) ? 13 : 43);
  const color = (id) => (main.has(id) ? '#3e3649' : '#e55e3d');
  const cy = (i) => 43 + i * 86;

  $('#log').replaceChildren(graph);
  $('#count').textContent = `${rows.length} commits`;
  $('#alt').textContent = active;
  $('#alt').hidden = active === 'main';
  for (const [i, r] of rows.entries()) {
    const parent = rows.findIndex((row) => row.oid === r.parents[0]);
    if (parent < 0) continue;
    const x = lane(r.oid),
      endX = lane(r.parents[0]);
    const d = `M${x} ${cy(i)}V${cy(parent) - 48}Q${x} ${cy(parent) - 23} ${(x + endX) / 2} ${cy(parent) - 20}T${endX} ${cy(parent)}`;
    graph.append(svg('path', { d, fill: 'none', stroke: color(r.oid), 'stroke-width': 2.2 }));
  }

  for (const [i, r] of rows.entries()) {
    const current = r.oid === selected;
    graph.append(
      svg('circle', {
        cx: lane(r.oid),
        cy: cy(i),
        r: current ? 7 : 5,
        fill: current ? color(r.oid) : '#f9f8f4',
        stroke: color(r.oid),
        'stroke-width': 2.5,
      }),
    );
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(current));
    const subject = document.createElement('span');
    subject.className = 'subject';
    subject.textContent = r.subject;
    button.title = r.subject;
    const meta = document.createElement('span');
    meta.className = 'meta';
    const id = document.createElement('code');
    id.textContent = r.oid.slice(0, 7);
    const strip = document.createElement('span');
    strip.className = 'strip';
    for (const color of r.colors) {
      const chip = document.createElement('span');
      chip.style.background = color;
      strip.append(chip);
    }
    meta.append(id, strip);
    button.append(subject, meta);
    button.onclick = () => {
      if (busy || current || !canLeave()) return;
      select(r.oid);
      $('#log [aria-pressed=true]').focus({ preventScroll: true });
    };
    $('#log').append(button);
  }
}

function canLeave() {
  return (!changed() && !$('#message').value.trim()) || confirm('Discard the uncommitted changes?');
}
function select(oid) {
  selected = oid;
  draft = revision(oid).colors.slice();
  $('#message').value = '';
  status(
    oid === tip(active)
      ? ''
      : `Viewing ${oid.slice(0, 7)}. A new commit will keep the history of ${active}.`,
  );
  renderLog();
  paint();
}

function load(snapshot, branch) {
  data = snapshot;
  active = branch;
  $('#branch').replaceChildren(...data.branches.map((b) => new Option(b.name, b.name)));
  $('#branch').value = active;
  select(tip(active));
  $('#log').scrollTop = 0;
}

$('#branch').onchange = (event) => {
  if (canLeave()) load(data, event.target.value);
  else event.target.value = active;
};
$('#reset').onclick = () => {
  draft = revision(selected).colors.slice();
  paint();
};
$('#restore').onclick = () => {
  const past = selected;
  selected = tip(active);
  $('#message').value = `Restore colors from ${past.slice(0, 7)}`;
  status(`Review the palette, then commit it to ${active}.`);
  renderLog();
  paint();
  $('#message').focus();
};

$('#save').onsubmit = async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  paint();
  try {
    const snapshot = await api('/api/save', {
      branch: active,
      base: tip(active),
      colors: draft,
      message: $('#message').value,
    });
    load(snapshot, active);
    status(`Saved ${selected.slice(0, 7)} on ${active}.`);
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
    paint();
  }
};

$('#new').onclick = () => {
  $('#problem').textContent = '';
  $('#branch-name').value = '';
  $('#from').textContent = `Start from ${selected.slice(0, 7)} · ${revision(selected).subject}`;
  $('#prompt').showModal();
};
$('#cancel').onclick = () => $('#prompt').close();
$('#make').onsubmit = async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  paint();
  try {
    const branch = $('#branch-name').value;
    load(await api('/api/branch', { branch, base: selected }), branch);
    $('#prompt').close();
    status(`Created ${active} at ${selected.slice(0, 7)}.`);
  } catch (error) {
    $('#problem').textContent = error.message;
  } finally {
    busy = false;
    paint();
  }
};

for (const button of document.querySelectorAll('#files button')) {
  button.onclick = async () => {
    const file = button.textContent;
    const id = selected;
    try {
      const { content } = await api(`/api/files/${id}/${file}`);
      $('#source h2').textContent = `${file} · ${id.slice(0, 7)}`;
      $('#source pre').textContent = content;
      $('#source').showModal();
    } catch (error) {
      status(error.message);
    }
  };
}
try {
  load(await api('/api/history'), 'dusk');
} catch (error) {
  status(error.message);
}
